// Comments: pins on the canvas, the Comments tab, the composer and thread popovers.
import { h, icon, ago, world, overlay, canvas, $ } from './dom.js';
import { state, on, api, frameById, commentById } from './state.js';
import { registerLeftTab } from './registry.js';
import { toScreen, zoomToItems } from './view.js';
import { patch, runJob } from './actions.js';
import { toast } from './toast.js';

const pins = new Map(); // commentId -> button

const visibleComments = () => state.board.comments.filter((c) => state.showResolved || c.status === 'open');

export function renderPins() {
  const open = state.board.comments.filter((c) => c.status === 'open');
  const alive = new Set();
  for (const c of visibleComments()) {
    const f = frameById(c.frameId);
    if (!f) continue;
    alive.add(c.id);
    const n = open.indexOf(c) + 1;
    let pin = pins.get(c.id);
    if (!pin) {
      pin = h('button', { 'data-comment': c.id });
      world.append(pin);
      pins.set(c.id, pin);
    }
    const pos = state.dragging?.has(f.id) ? state.dragging.pos(f) : f;
    const cls = `pin${c.author === 'agent' ? ' agent' : ''}${c.status === 'resolved' ? ' resolved' : ''}`;
    if (pin.className !== cls) pin.className = cls;
    pin.title = c.text;
    const label = n > 0 ? String(n) : '✓';
    if (pin.textContent !== label) pin.textContent = label;
    pin.style.left = `${pos.x + c.dx}px`;
    pin.style.top = `${pos.y + c.dy}px`;
  }
  for (const [id, pin] of pins) if (!alive.has(id)) { pin.remove(); pins.delete(id); }
}

// ---------- the Comments tab ----------
let panel;
function renderPanel() {
  if (!panel) return;
  const open = state.board.comments.filter((c) => c.status === 'open');
  $('#comments-count').textContent = open.length ? String(open.length) : '';
  const list = visibleComments().slice().reverse();
  panel.replaceChildren(
    h('div', { class: 'filter' },
      h('span', {}, `${open.length} open`),
      h('button', { class: 'link', onclick: () => { state.showResolved = !state.showResolved; renderPanel(); renderPins(); } }, state.showResolved ? 'Hide resolved' : 'Show resolved')),
    h('div', { class: 'clist' }, list.length ? list.map((c) => {
      const f = frameById(c.frameId);
      return h('button', { class: `citem ${c.status}`, onclick: () => { zoomToItems([f]); setTimeout(() => openThread(c.id), 260); } },
        h('div', { class: 'meta' }, h('b', {}, c.author === 'agent' ? 'Agent' : 'You'), h('span', {}, f?.name ?? 'Deleted frame'), h('span', {}, ago(c.createdAt)), c.replies.length ? h('span', {}, `${c.replies.length} repl${c.replies.length === 1 ? 'y' : 'ies'}`) : null),
        h('p', {}, c.text));
    }) : h('p', { class: 'hint', style: 'padding:8px' }, 'Press C, then click anything inside a frame to leave a note on that exact element. Agents read them over MCP.')),
  );
}

registerLeftTab({ id: 'comments', label: 'Comments', order: 200, mount: (el) => { panel = el; renderPanel(); } });

// ---------- popovers ----------
export function placePop() {
  if (!state.pop) return;
  const s = toScreen(state.pop.wx, state.pop.wy);
  const el = state.pop.el;
  const w = 288;
  const left = Math.min(Math.max(8, s.x + 16), canvas.clientWidth - w - 8);
  const top = Math.min(Math.max(8, s.y - 12), canvas.clientHeight - el.offsetHeight - 72);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

export function closePop() {
  state.pop?.el.remove();
  state.pop = null;
}

export function openComposer(f, m) {
  closePop();
  const ta = h('textarea', { class: 'input', placeholder: 'What should change here?', rows: '3' });
  const save = async () => {
    const text = ta.value.trim();
    if (!text) return;
    try {
      await api('POST', '/api/comments', { frameId: f.id, path: m.path, selector: m.selector, element: m.element, dx: Math.round(m.point.x), dy: Math.round(m.point.y), text });
      closePop();
    } catch (e) { toast(e.message); }
  };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
    if (e.key === 'Escape') closePop();
  });
  const el = h('div', { class: 'pop', role: 'dialog', 'aria-label': 'New comment' },
    h('div', { class: 'el', title: m.selector }, `${m.element.tag}${m.element.text ? ` · “${m.element.text.slice(0, 48)}”` : ''}`),
    ta,
    h('div', { class: 'row2' }, h('span', { class: 'hint' }, 'Enter to post'), h('button', { class: 'btn primary', onclick: save }, 'Comment')));
  overlay.append(el);
  state.pop = { el, wx: f.x + m.point.x, wy: f.y + m.point.y };
  placePop();
  ta.focus();
}

export function openThread(commentId, refresh = false) {
  const c = commentById(commentId);
  const f = c && frameById(c.frameId);
  if (!c || !f) return;
  if (refresh && state.pop?.el.contains(document.activeElement)) return;
  closePop();
  const ta = h('textarea', { class: 'input', placeholder: 'Reply', rows: '2' });
  const reply = async () => {
    const text = ta.value.trim();
    if (!text) return;
    await api('POST', `/api/comments/${c.id}/reply`, { text, author: 'you' }).catch((e) => toast(e.message));
  };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); reply(); }
    if (e.key === 'Escape') closePop();
  });
  const msg = (who, text, at) => h('div', { class: 'msg' }, h('div', { class: 'who' }, h('b', {}, who === 'agent' ? 'Agent' : 'You'), ` · ${ago(at)}`), h('p', {}, text));
  const el = h('div', { class: 'pop', role: 'dialog', 'aria-label': 'Comment' },
    c.element ? h('div', { class: 'el', title: c.selector ?? '' }, `${c.element.tag}${c.element.text ? ` · “${c.element.text.slice(0, 48)}”` : ''}`) : null,
    h('div', { class: 'thread' }, msg(c.author, c.text, c.createdAt), c.replies.map((r) => msg(r.author, r.text, r.at))),
    ta,
    c.status === 'open' ? h('div', { class: 'btns' },
      h('button', { class: 'btn', onclick: () => { runJob({ kind: 'fix', frameId: c.frameId, commentId: c.id }); closePop(); } }, icon('spark'), 'Fix with agent'),
      h('button', { class: 'btn', onclick: () => { runJob({ kind: '21st', frameId: c.frameId, commentId: c.id }); closePop(); } }, icon('blocks'), '21st.dev options')) : null,
    h('div', { class: 'row2' },
      h('button', { class: 'link', onclick: () => api('DELETE', `/api/items/${c.id}`).then(closePop) }, 'Delete'),
      h('div', { class: 'btns' },
        h('button', { class: 'btn', onclick: () => patch(c.id, { status: c.status === 'open' ? 'resolved' : 'open' }).then(closePop) }, c.status === 'open' ? 'Resolve' : 'Reopen'),
        h('button', { class: 'btn primary', onclick: reply }, 'Reply'))));
  overlay.append(el);
  state.pop = { el, wx: f.x + c.dx, wy: f.y + c.dy, commentId: c.id };
  placePop();
}

on('snapshot', () => { renderPins(); renderPanel(); });
on('ops', (ch) => {
  const comments = ch.has('comments');
  const frames = ch.structural('frames', ['x', 'y', 'name']);
  if (comments || frames) renderPins();
  if (comments || ch.structural('frames', ['name'])) renderPanel();
  if (state.pop?.commentId && ch.touches(state.pop.commentId)) {
    if (!commentById(state.pop.commentId)) closePop();
    else openThread(state.pop.commentId, true);
  }
});
on('view', () => placePop());
on('pop:close', closePop);
