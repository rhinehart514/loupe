// The bottom toolbar, built from registered items (registerToolbarItem).
import { h, ICON, $ } from './dom.js';
import { state, on } from './state.js';
import { registry, registerToolbarItem } from './registry.js';
import { setTool } from './tools.js';
import { fitAll } from './view.js';
import { addFrame, undo, redo } from './actions.js';
import { startRecording, stopRecording } from './recording.js';
import { updatePerf } from './lod.js';

const bar = $('#toolbar');

export function toolButton(label, key, ic, pressed, onclick, cls = '') {
  return h('button', { class: `tool ${cls}`, 'aria-pressed': String(pressed), 'aria-label': label, onclick },
    h('span', { html: `<svg viewBox="0 0 22 22">${ICON[ic] ?? ic}</svg>` }).firstChild,
    h('span', { class: 'tip' }, label, key ? h('kbd', {}, key) : null));
}

export function renderToolbar() {
  const out = [];
  for (const t of registry.toolbar) {
    const node = t.render();
    if (node) out.push(...[node].flat());
  }
  bar.replaceChildren(...out);
  updateZoom();
  updatePerf();
}

function updateZoom() {
  const zl = bar.querySelector('.zoom');
  const txt = `${Math.round(state.view.z * 100)}%`;
  if (zl && zl.textContent !== txt) zl.textContent = txt;
}

const TOOLS = [
  ['move', 'Move', 'V', 'move'],
  ['hand', 'Hand', 'H', 'hand'],
  ['interact', 'Use frames live', 'I', 'interact'],
  ['comment', 'Comment', 'C', 'comment'],
  ['edit', 'Edit an element in its source', 'E', 'edit'],
];
TOOLS.forEach(([id, label, key, ic], i) => registerToolbarItem({ id: `tool.${id}`, order: 100 + i, render: () => toolButton(label, key, ic, state.tool === id, () => setTool(id)) }));
registerToolbarItem({ id: 'record', order: 200, render: () => toolButton(state.rec ? 'Stop recording' : 'Record a flow from the selected frame', 'R', 'record', !!state.rec, () => (state.rec ? stopRecording() : startRecording(state.sel)), 'rec') });
registerToolbarItem({ id: 'sep.1', order: 290, render: () => h('span', { class: 'sep' }) });
registerToolbarItem({ id: 'frame', order: 300, render: () => toolButton('New frame', 'F', 'frame', false, () => addFrame()) });
registerToolbarItem({
  id: 'undo', order: 400,
  render: () => {
    const u = toolButton(state.history.undo ? `Undo ${state.history.undo}` : 'Undo', '⌘Z', '<path d="M8 6 4 10l4 4"/><path d="M4.5 10H13a4.5 4.5 0 0 1 0 9h-2"/>', false, undo);
    const r = toolButton(state.history.redo ? `Redo ${state.history.redo}` : 'Redo', '⇧⌘Z', '<path d="m14 6 4 4-4 4"/><path d="M17.5 10H9a4.5 4.5 0 0 0 0 9h2"/>', false, redo);
    u.disabled = !state.history.canUndo;
    r.disabled = !state.history.canRedo;
    return [h('span', { class: 'sep' }), u, r];
  },
});
registerToolbarItem({ id: 'sep.2', order: 800, render: () => h('span', { class: 'sep' }) });
registerToolbarItem({ id: 'zoom', order: 900, render: () => h('button', { class: 'zoom', title: 'Zoom to fit (⇧1)', onclick: fitAll }, `${Math.round(state.view.z * 100)}%`) });
registerToolbarItem({ id: 'perf', order: 1000, render: () => h('span', { id: 'perf', class: 'perf', title: 'Frames running live vs shown as cached stills' }) });

for (const ev of ['tool', 'rec', 'history', 'snapshot']) on(ev, renderToolbar);
on('view', updateZoom);
