// ⌘P: every action and every frame, by typing. ⌘F: just frames and notes.
// Picking a frame or note selects it and zooms there.
import { h } from '../dom.js';
import { state, kindOf } from '../state.js';
import { registry, registerKey } from '../registry.js';
import { select } from '../selection.js';
import { setTool } from '../tools.js';
import { fitAll, zoomToItems } from '../view.js';
import { addFrame, addVariant, undo, redo } from '../actions.js';
import { captureState } from '../recording.js';
import { playFlow } from '../player.js';
import { openThread } from '../comments.js';

const frameSel = () => (state.sel && kindOf(state.sel) === 'frame' ? state.sel : null);

const ACTIONS = () => [
  ['Move', 'V', () => setTool('move')],
  ['Hand', 'H', () => setTool('hand')],
  ['Use frames live', 'I', () => setTool('interact')],
  ['Capture state', '⌘S', captureState, () => state.rec],
  ['Play flow', 'P', () => playFlow(state.sel), frameSel],
  ['New frame', 'F', () => addFrame()],
  ['Variant of selected frame', '⌘D', () => addVariant(state.sel), frameSel],
  ['Undo', '⌘Z', undo, () => state.history.canUndo],
  ['Redo', '⇧⌘Z', redo, () => state.history.canRedo],
  ['Zoom to fit', '⇧1', fitAll],
  ...registry.keys.filter((k) => k.label && !OWN.has(k)).map((k) => [k.label, k.hint ?? k.key.toUpperCase(), (e) => k.run(e), k.when ? () => k.when({}) : null]),
].filter(([, , , when]) => !when || when()).map(([label, hint, run]) => ({ kind: 'action', label, hint, run }));

const FRAMES = () => state.board.frames.map((f) => ({
  kind: 'frame', label: f.name, hint: f.path, sub: f.group,
  run: () => { select(f.id); zoomToItems([f]); },
}));

const NOTES = () => state.board.comments.filter((c) => c.status === 'open').map((c) => ({
  kind: 'note', label: c.text, hint: state.board.frames.find((f) => f.id === c.frameId)?.name ?? '', sub: 'Note',
  run: () => {
    const f = state.board.frames.find((x) => x.id === c.frameId);
    if (f) zoomToItems([f]);
    openThread(c.id);
  },
}));

// Subsequence match, scored so word starts and runs win.
function score(q, text) {
  if (!q) return 1;
  const t = text.toLowerCase();
  let s = 0;
  let at = -1;
  let run = 0;
  for (const ch of q) {
    const i = t.indexOf(ch, at + 1);
    if (i < 0) return 0;
    run = i === at + 1 ? run + 1 : 0;
    s += 1 + run * 2 + (i === 0 || /[\s/·-]/.test(t[i - 1]) ? 3 : 0);
    at = i;
  }
  return s - t.length * 0.01;
}

let open = null;

function close() {
  open?.root.remove();
  open = null;
}

function show(mode) {
  close();
  const source = mode === 'find' ? () => [...FRAMES(), ...NOTES()] : () => [...ACTIONS(), ...FRAMES(), ...NOTES()];
  const items = source();
  const inputEl = h('input', { class: 'input', placeholder: mode === 'find' ? 'Find frames and notes' : 'Actions, frames and notes', spellcheck: 'false', 'aria-label': 'Search' });
  const list = h('div', { class: 'palette-list', role: 'listbox' });
  const root = h('div', { class: 'palette-scrim', onmousedown: (e) => { if (e.target === root) close(); } },
    h('div', { class: 'palette', role: 'dialog', 'aria-label': mode === 'find' ? 'Find' : 'Command palette' }, inputEl, list));
  open = { root, at: 0, shown: [] };

  const render = () => {
    const q = inputEl.value.trim().toLowerCase();
    open.shown = items.map((it) => ({ it, s: score(q, `${it.label} ${it.hint ?? ''} ${it.sub ?? ''}`) }))
      .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 50).map((x) => x.it);
    // A path ("/settings", or "settings" when nothing matches) can be a new frame.
    const p = inputEl.value.trim();
    const pathLike = mode !== 'find' && (p.startsWith('/') || (!open.shown.length && /^[\w-]+(\/[\w-]*)*$/.test(p)));
    if (pathLike && !/\s/.test(p)) {
      const path = p.startsWith('/') ? p : `/${p}`;
      open.shown.unshift({ kind: 'action', label: `New frame at ${path}`, hint: 'F', run: () => addFrame({ path }) });
    }
    open.at = Math.min(open.at, Math.max(0, open.shown.length - 1));
    list.replaceChildren(...(open.shown.length ? open.shown.map((it, i) => h('div', {
      class: 'palette-row', role: 'option', 'aria-selected': String(i === open.at),
      onmousemove: () => { if (open.at !== i) { open.at = i; render(); } },
      onclick: () => choose(i),
    }, h('span', { class: 'palette-kind' }, it.kind === 'action' ? 'Action' : it.kind === 'frame' ? 'Frame' : 'Note'),
      h('span', { class: 'palette-label' }, it.label),
      it.hint ? h(it.kind === 'action' ? 'kbd' : 'code', {}, it.hint) : null)) : [h('p', { class: 'hint palette-empty' }, 'Nothing matches.')]));
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  };
  const choose = (i) => {
    const it = open?.shown[i];
    close();
    it?.run({});
  };
  inputEl.addEventListener('input', () => { open.at = 0; render(); });
  inputEl.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'ArrowDown') { e.preventDefault(); open.at = Math.min(open.at + 1, open.shown.length - 1); render(); } else if (e.key === 'ArrowUp') { e.preventDefault(); open.at = Math.max(open.at - 1, 0); render(); } else if (e.key === 'Enter') { e.preventDefault(); choose(open.at); }
  });
  document.body.append(root);
  render();
  inputEl.focus();
}

const OWN = new Set([
  registerKey({ key: 'p', mod: true, label: 'Command palette', hint: '⌘P', run: () => show('all') }),
  registerKey({ key: 'f', mod: true, label: 'Find frames and notes', hint: '⌘F', run: () => show('find') }),
]);
