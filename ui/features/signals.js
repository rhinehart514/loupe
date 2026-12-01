// Frame signals. A broken frame gets a red outline and an Error tag; the tag opens what broke,
// where it points in the repo, and the Ask box ready to fix it. A frame a code change visibly
// changed flashes green; hold \ over it to see it as it was before. Tab goes to the next
// thing that needs you: broken frames, then unread answers, then frames waiting for Keep.
// Agents read the same with loupe_signals, loupe_compare and loupe_board.
import { h, overlay } from '../dom.js';
import { state, on, api, frameById, runningJobs } from '../state.js';
import { registerFrameBadge, registerFrameDecorator, registerFrameMessage, registerSSE, registerKey } from '../registry.js';
import { els, renderFrameLabel } from '../frames.js';
import { select } from '../selection.js';
import { zoomToItems } from '../view.js';
import { closePop, placePop, openThread } from '../comments.js';
import { toast } from '../toast.js';
import { askBox } from './ask.js';

let root = '';
let errors = {}; // frameId -> { source, message, stack?, where? }
let changed = {}; // frameId -> ms of the last visible change

const working = (id) => runningJobs().some((j) => j.frameId === id);
function errorOf(f) {
  if (errors[f.id]) return errors[f.id];
  const t = state.targets[f.target];
  return t && t.up === false ? { source: 'target', message: `The ${f.target} dev server isn't answering` } : null;
}
// While an agent works on a frame, its Agent tag says so instead.
const broken = (f) => !!errorOf(f) && !working(f.id);

function paint(f, rec = els.get(f.id)) {
  if (rec) rec.body.classList.toggle('broken', broken(f));
}
function repaint(ids) {
  for (const id of ids) {
    const f = frameById(id);
    if (!f) continue;
    renderFrameLabel(f);
    paint(f);
  }
}

// ---------- broken ----------
registerFrameBadge({
  id: 'signals', order: 0,
  render(f) {
    if (comparing?.id === f.id) return h('span', { class: 'tag before' }, 'Before');
    const e = errorOf(f);
    if (!e || working(f.id)) return null;
    return h('button', {
      class: 'tag err', title: e.message,
      onpointerdown: (ev) => ev.stopPropagation(),
      onclick: (ev) => { ev.stopPropagation(); openError(f.id); },
    }, 'Error');
  },
});
registerFrameDecorator({ id: 'signals', update: (f, rec) => paint(f, rec) });

function apply(d) {
  const prev = errors;
  root = d.root ?? root;
  errors = d.errors ?? {};
  changed = d.changed ?? {};
  const ids = new Set([...Object.keys(prev), ...Object.keys(errors)].filter((id) => JSON.stringify(prev[id]) !== JSON.stringify(errors[id])));
  repaint(ids);
  if (openFor && ids.has(openFor)) {
    const f = frameById(openFor);
    if (f && !errorOf(f)) { closePop(); toast(`${f.name} works again`, 'ok'); } else renderError();
  }
}
registerSSE('signals', apply);
on('snapshot', () => api('GET', '/api/signals', null, { human: false }).then(apply).catch(() => {}));
// A dev server going down or coming back breaks or fixes every frame on it.
on('targets', ({ prev }) => {
  const moved = new Set(Object.keys(state.targets).filter((k) => prev?.[k]?.up !== state.targets[k]?.up));
  if (moved.size) repaint(state.board.frames.filter((f) => moved.has(f.target)).map((f) => f.id));
});
// An agent starting or finishing on a frame swaps its Error tag and Agent tag.
on('ops', (ch) => { if (ch.has('jobs')) repaint(state.board.frames.filter((f) => errorOf(f)).map((f) => f.id)); });

// What the live iframe says, sent once per burst: a page that loads (hello) and then throws
// ends up broken; one that loads clean clears what it said before.
const said = new Map();
const timers = new Map();
function report(id, error) {
  said.set(id, error);
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => {
    timers.delete(id);
    api('POST', `/api/frames/${id}/error`, { error: said.get(id) }, { human: false }).catch(() => {});
  }, 250));
}
registerFrameMessage('hello', (_m, f) => { if (said.get(f.id) || errors[f.id]) report(f.id, null); });
registerFrameMessage('frame-error', (m, f) => {
  if (m.error) report(f.id, m.error);
  else if (said.get(f.id)?.source === m.source) report(f.id, null);
  return true;
});

// ---------- the error panel ----------
let openFor = null;
const SOURCE = { page: 'Thrown', status: 'HTTP', overlay: 'Error overlay', target: 'Dev server' };

function openError(id) {
  const f = frameById(id);
  if (!f || !errorOf(f)) return;
  if (state.sel !== id) select(id);
  closePop();
  const el = h('div', { class: 'pop elpanel errpanel', role: 'dialog', 'aria-label': 'Error' });
  overlay.append(el);
  state.pop = { el, wx: f.x, wy: f.y + 24, onClose: () => { openFor = null; } };
  openFor = id;
  renderError();
}

function renderError() {
  const f = frameById(openFor);
  const e = f && errorOf(f);
  if (!e || !state.pop) return;
  const el = state.pop.el;
  if (el.contains(document.activeElement) && document.activeElement.matches('textarea')) return;
  const others = state.board.frames.filter((x) => x.id !== f.id && errorOf(x)?.message === e.message).length;
  const fix = `Fix this error on ${f.name} (${f.path}): ${e.message}${e.where ? `\nThe stack points at ${e.where.file}:${e.where.line}.` : ''}${others ? `\nThe same error breaks ${others} other frame${others === 1 ? '' : 's'}.` : ''}`;
  el.replaceChildren(...[
    h('div', { class: 'elhead errhead' },
      h('b', {}, 'Error'),
      h('span', { class: 'el' }, SOURCE[e.source] ?? e.source),
      h('button', { class: 'link', 'aria-label': 'Close', onclick: closePop }, '✕')),
    h('p', { class: 'errmsg' }, e.message),
    e.where ? h('div', { class: 'drift' },
      h('code', { title: `${e.where.file}:${e.where.line}` }, `${e.where.file.split('/').pop()}:${e.where.line}`),
      h('a', { class: 'link', href: `vscode://file/${root}/${e.where.file}:${e.where.line}`, title: 'Open in your editor' }, 'Open')) : null,
    e.stack ? h('details', { class: 'styles' }, h('summary', {}, 'Stack'), h('pre', { class: 'cdiff' }, e.stack)) : null,
    others ? h('p', { class: 'hint' }, `Also breaks ${others} other frame${others === 1 ? '' : 's'}.`) : null,
    e.source === 'target'
      ? h('div', { class: 'btns' }, h('button', { class: 'btn', onclick: () => api('POST', `/api/targets/${encodeURIComponent(f.target)}/restart`, {}).then(() => toast('Restarting the dev server'), (err) => toast(err.message, 'err')) }, 'Restart dev server'))
      : askBox({ frame: f }, { onDone: closePop, text: fix }),
  ].filter(Boolean));
  placePop();
}

// ---------- changed: a green flash, and hold \ for before ----------
function flash(id) {
  const rec = els.get(id);
  if (!rec) return;
  const b = rec.body;
  b.classList.remove('changed');
  void b.offsetWidth; // restart the animation
  b.classList.add('changed');
  clearTimeout(b.changedTimer);
  b.changedTimer = setTimeout(() => b.classList.remove('changed'), 1000);
}
registerSSE('changed', ({ id }) => { changed[id] = Date.now(); flash(id); });

let comparing = null; // { id, img }
function startCompare() {
  if (comparing) return;
  const id = frameById(state.hover) ? state.hover : state.sel;
  const f = id && frameById(id);
  if (!f) return;
  if (!changed[id]) { toast('No earlier version of this frame yet: one appears when a code change changes it'); return; }
  const rec = els.get(id);
  if (!rec) return;
  const w = Math.min(1920, Math.round(f.width * state.view.z * devicePixelRatio));
  const img = h('img', { class: 'before', alt: '', draggable: 'false', src: `/api/snap/${id}/previous?w=${w}&t=${changed[id]}` });
  rec.body.append(img);
  comparing = { id, img };
  renderFrameLabel(f);
}
function endCompare() {
  if (!comparing) return;
  const { id, img } = comparing;
  comparing = null;
  img.remove();
  const f = frameById(id);
  if (f) renderFrameLabel(f);
}
registerKey({ key: '\\', run: (e) => { if (!e.repeat) startCompare(); } });
document.addEventListener('keyup', (e) => { if (e.key === '\\') endCompare(); });
window.addEventListener('blur', endCompare);

// ---------- Tab: the next thing that needs you ----------
const byPos = (a, b) => a.y - b.y || a.x - b.x;
function needsYou() {
  const frames = state.board.frames;
  const go = (f, then) => { select(f.id); zoomToItems([f]); if (then) setTimeout(then, 260); };
  return [
    ...frames.filter(broken).sort(byPos).map((f) => ({ id: f.id, go: () => go(f, () => openError(f.id)) })),
    ...state.board.comments.filter((c) => c.seen === false).map((c) => ({ c, f: frameById(c.frameId) })).filter((x) => x.f)
      .sort((a, b) => byPos(a.f, b.f)).map(({ c, f }) => ({ id: c.id, go: () => { zoomToItems([f]); setTimeout(() => openThread(c.id), 260); } })),
    // Only zoom: selecting another frame would end live use and drop these.
    ...frames.filter((f) => f.pending === true).sort(byPos).map((f) => ({ id: f.id, go: () => zoomToItems([f]) })),
  ];
}
let last = { id: null, at: -1 };
function next(dir) {
  const list = needsYou();
  if (!list.length) { last = { id: null, at: -1 }; toast('Nothing needs you'); return; }
  const i = list.findIndex((x) => x.id === last.id);
  // The last stop can drop off the list (an answer you read): carry on from where it was.
  const n = i >= 0 ? (i + dir + list.length) % list.length
    : last.at < 0 ? (dir > 0 ? 0 : list.length - 1)
    : (dir > 0 ? last.at : last.at - 1 + list.length) % list.length;
  last = { id: list[n].id, at: n };
  list[n].go();
}
// Tab keeps moving focus when a control has it.
const focusFree = (e) => !e.key || !document.activeElement || document.activeElement === document.body || document.activeElement.id === 'canvas';
registerKey({ key: 'Tab', shift: false, when: focusFree, run: () => next(1), label: 'Next thing that needs me', hint: 'Tab' });
registerKey({ key: 'Tab', shift: true, when: focusFree, run: () => next(-1) });
