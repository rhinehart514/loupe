// The right panel. Built from registered sections (registerInspectorSection), so features
// add to it without touching this file. Re-renders only when the selection changes or the
// selected item does.
import { h, icon, nameFromPath, snap, VIEWPORTS, $ } from './dom.js';
import { state, on, frameById, refById, kindOf, lookup } from './state.js';
import { registry, registerInspectorSection } from './registry.js';
import { select, selectedBoxes } from './selection.js';
import { patch, removeItem, removeItems, runJob, addVariant } from './actions.js';
import { zoomToItems } from './view.js';
import { reloadFrame } from './frames.js';
import { startRecording, stopRecording, captureState } from './recording.js';
import { playFlow } from './player.js';
import { toast } from './toast.js';

const host = $('#inspector');

export function field(label, control) {
  return h('label', { class: 'field' }, h('span', {}, label), control);
}

export function input(value, onCommit, { mono = false, type = 'text', prefix } = {}) {
  const el = h('input', { class: `input${mono ? ' mono' : ''}`, value: value ?? '', type, spellcheck: 'false' });
  const commit = () => { if (el.value !== String(value ?? '')) onCommit(el.value); };
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { commit(); el.blur(); }
    if (e.key === 'Escape') { el.value = value ?? ''; el.blur(); }
    e.stopPropagation();
  });
  el.addEventListener('blur', commit);
  return prefix ? h('div', { class: 'unit' }, h('i', {}, prefix), el) : el;
}

export const section = (title, ...kids) => h('div', { class: 'section' }, title ? h('h3', {}, ...[title].flat()) : null, ...kids);

function currentKind() {
  if (state.selection.size > 1) return 'multi';
  if (!state.sel) return 'board';
  return kindOf(state.sel);
}

export function renderInspector(force = false) {
  const key = `${currentKind()}:${state.sel ?? ''}:${state.selection.size}`;
  if (!force && host.contains(document.activeElement) && document.activeElement.matches('input,textarea,select') && host.dataset.for === key) return;
  host.dataset.for = key;
  const kind = currentKind();
  const item = kind === 'board' ? state.board : kind === 'multi' ? [...state.selection] : lookup(state.sel)?.item;
  if (!item) return host.replaceChildren();
  const out = [];
  for (const s of registry.inspector) {
    if (!s.kinds.includes(kind)) continue;
    try {
      const node = s.render(item, { kind });
      if (node) out.push(...[node].flat().filter(Boolean));
    } catch (e) { console.error(`[loupe] inspector section ${s.id}`, e); }
  }
  host.replaceChildren(...out);
}

// What the inspector depends on beyond the item itself.
function relevant(ch) {
  const kind = currentKind();
  if (kind === 'board') return ch.structural('frames', ['group']) || ch.structural('comments', ['status']);
  if (kind === 'multi') return ch.touches(state.selection);
  if (ch.touches(state.sel)) return true;
  if (kind === 'frame') {
    const edges = ch.kind('edges');
    if (edges && [...edges.added, ...edges.removed.keys(), ...edges.updated.keys()].length) return true;
    if (ch.has('board')) return true; // targets list
  }
  return false;
}

on('snapshot', () => renderInspector());
on('select', () => renderInspector(true));
on('ops', (ch) => { if (relevant(ch)) renderInspector(); });
on('rec', () => { if (currentKind() === 'frame') renderInspector(); });
on('locations', (id) => { if (id === state.sel) renderInspector(); });
on('targets', () => { if (currentKind() === 'frame') renderInspector(); });

// ---------- core sections ----------
registerInspectorSection({
  id: 'board.stats', kinds: ['board'], order: 100,
  render: (b) => section('Board', h('div', { class: 'stats' },
    h('div', { class: 'stat' }, h('b', {}, String(b.frames.length)), h('span', {}, 'Frames')),
    h('div', { class: 'stat' }, h('b', {}, String(new Set(b.frames.map((f) => f.group)).size)), h('span', {}, 'Flows')),
    h('div', { class: 'stat' }, h('b', {}, String(b.comments.filter((c) => c.status === 'open').length)), h('span', {}, 'Notes')))),
});

const SHORTCUTS = [
  ['Move', 'V'], ['Hand', 'H or Space'], ['Use frames live', 'I'], ['Comment', 'C'], ['Edit an element in its source', 'E'], ['Record a flow', 'R'], ['New frame', 'F'],
  ['Capture state while recording', '⌘S'], ['Play flow', 'P'], ['Variant of selection', '⌘D'], ['Undo / redo', '⌘Z / ⇧⌘Z'],
  ['Add to selection', 'Shift-click'], ['Select an area', 'Drag on canvas'], ['Select all', '⌘A'],
  ['Zoom to fit', '⇧1'], ['Zoom to selection', '⇧2'], ['Live in one frame', 'Double-click'],
];
registerInspectorSection({
  id: 'board.shortcuts', kinds: ['board'], order: 200,
  render: () => section('Shortcuts', h('div', { class: 'keys' },
    [...SHORTCUTS, ...registry.keys.filter((k) => k.label).map((k) => [k.label, k.hint ?? k.key.toUpperCase()])]
      .map(([k, v]) => h('div', {}, h('span', {}, k), h('kbd', {}, v))))),
});

registerInspectorSection({
  id: 'board.agents', kinds: ['board'], order: 300,
  render: () => section('Agents', h('p', { class: 'hint' }, 'Agents use the loupe MCP to lay out flows, add Mobbin and 21st.dev references next to them, read your notes and screenshot frames. The board is .loupe/board.json in your repo.')),
});

registerInspectorSection({
  id: 'multi.summary', kinds: ['multi'], order: 100,
  render: (ids) => {
    const boxes = selectedBoxes();
    const kinds = ids.map(kindOf);
    const count = (k, word) => { const n = kinds.filter((x) => x === k).length; return n ? `${n} ${word}${n === 1 ? '' : 's'}` : null; };
    return [
      section(['Selection', h('span', { class: 'aside' }, `${ids.length} items`)],
        h('p', { class: 'hint' }, [count('frame', 'frame'), count('ref', 'reference'), count('edge', 'connection'), count('comment', 'note')].filter(Boolean).join(' · ')),
        h('div', { class: 'btns' },
          h('button', { class: 'btn', onclick: () => zoomToItems(boxes.map((id) => frameById(id) ?? refById(id))) }, 'Zoom to selection'),
          h('button', { class: 'btn', onclick: () => select(null) }, 'Deselect')),
        h('p', { class: 'hint' }, 'Drag any of them to move all. Arrow keys nudge; Delete removes.')),
      section(null, h('button', { class: 'btn danger full', onclick: () => removeItems(ids) }, `Delete ${ids.length} items`)),
    ];
  },
});

registerInspectorSection({
  id: 'frame.identity', kinds: ['frame'], order: 100,
  render: (f) => {
    const groupsList = [...new Set(state.board.frames.map((x) => x.group))];
    const dl = h('datalist', { id: 'groups' }, groupsList.map((g) => h('option', { value: g })));
    const groupInput = input(f.group, (v) => patch(f.id, { group: v || 'Unsorted' }));
    groupInput.setAttribute('list', 'groups');
    return section(['Frame', h('span', { class: 'aside' }, f.id)],
      field('Name', input(f.name, (v) => patch(f.id, { name: v || nameFromPath(f.path) }))),
      field('Flow', h('div', {}, groupInput, dl)));
  },
});

registerInspectorSection({
  id: 'frame.source', kinds: ['frame'], order: 200,
  render: (f) => {
    const loc = state.locations.get(f.id);
    const drift = loc && loc !== f.path && state.rec?.frameId !== f.id;
    return section('Source',
      field('Target', h('select', { class: 'input', onchange: (e) => patch(f.id, { target: e.target.value }) },
        Object.keys(state.targets).map((t) => h('option', { value: t, selected: t === f.target }, t)))),
      field('Path', input(f.path, (v) => patch(f.id, { path: v.startsWith('/') ? v : `/${v}` }), { mono: true })),
      drift ? h('div', { class: 'drift' }, h('code', {}, loc),
        h('button', { class: 'link', onclick: () => patch(f.id, { path: loc, name: f.name === nameFromPath(f.path) ? nameFromPath(loc) : f.name }) }, 'Keep'),
        h('button', { class: 'link', onclick: () => reloadFrame(f.id) }, 'Reset')) : null,
      h('div', { class: 'btns' },
        h('button', { class: 'btn', onclick: () => reloadFrame(f.id) }, icon('reload'), 'Reload'),
        h('button', { class: 'btn', onclick: () => window.open(state.targets[f.target]?.url.replace(/\/$/, '') + f.path, '_blank') }, icon('open'), 'Open'),
        h('button', { class: 'btn', onclick: () => window.open(`/api/shot/${f.id}`, '_blank') }, icon('camera'), 'Shot')));
  },
});

registerInspectorSection({
  id: 'frame.size', kinds: ['frame'], order: 300,
  render: (f) => {
    const preset = Object.entries(VIEWPORTS).find(([, [w, hh]]) => w === f.width && hh === f.height)?.[0];
    return section('Size',
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Viewport' }, Object.entries(VIEWPORTS).map(([name, [w, hh]]) =>
        h('button', { 'aria-pressed': String(preset === name), onclick: () => patch(f.id, { width: w, height: hh }) }, name))),
      h('div', { class: 'pair' },
        input(f.width, (v) => patch(f.id, { width: Math.max(240, Number(v) || f.width) }), { type: 'number', prefix: 'W' }),
        input(f.height, (v) => patch(f.id, { height: Math.max(240, Number(v) || f.height) }), { type: 'number', prefix: 'H' })),
      h('div', { class: 'pair' },
        input(Math.round(f.x), (v) => patch(f.id, { x: snap(Number(v) || 0) }), { type: 'number', prefix: 'X' }),
        input(Math.round(f.y), (v) => patch(f.id, { y: snap(Number(v) || 0) }), { type: 'number', prefix: 'Y' })));
  },
});

registerInspectorSection({
  id: 'frame.flow', kinds: ['frame'], order: 400,
  render: (f) => {
    const outs = state.board.edges.filter((e) => e.from === f.id);
    const ins = state.board.edges.filter((e) => e.to === f.id);
    const recording = state.rec?.frameId === f.id;
    const edgeRow = (e, dir) => {
      const other = frameById(dir === 'out' ? e.to : e.from);
      return h('div', { class: 'edgerow' },
        dir === 'in' ? h('b', {}, other?.name ?? '?') : null,
        icon('arrow', 12),
        dir === 'out' ? h('b', {}, other?.name ?? '?') : null,
        h('span', { class: 'via' }, e.label ? `· ${e.label}` : ''),
        h('button', { class: 'link', onclick: () => select(e.id) }, 'Edit'));
    };
    return section(['Flow', h('span', { class: 'aside' }, `${ins.length} in · ${outs.length} out`)],
      ins.length || outs.length ? h('div', { class: 'edgelist' }, ins.map((e) => edgeRow(e, 'in')), outs.map((e) => edgeRow(e, 'out'))) : h('p', { class: 'hint' }, 'Record from here: click through the live app and each new screen lands to the right, linked by what you clicked.'),
      h('div', { class: 'btns' },
        h('button', { class: `btn ${recording ? 'primary' : 'rec'}`, style: recording ? 'background:var(--record)' : '', onclick: () => (recording ? stopRecording() : startRecording(f.id)) }, icon('record', 14, 22), recording ? 'Stop' : 'Record flow'),
        recording ? h('button', { class: 'btn', onclick: captureState, title: '⌘S' }, icon('camera'), 'Capture state') : null,
        ins.length || outs.length ? h('button', { class: 'btn', onclick: () => playFlow(f.id), title: 'P' }, icon('play'), 'Play flow') : null,
        h('button', { class: 'btn', onclick: () => addVariant(f.id) }, icon('plus'), 'Variant')),
      f.steps?.length ? h('div', { class: 'steps' }, h('span', { class: 'hint' }, 'Reached by'), h('ol', {}, f.steps.map((st) => h('li', {}, st.label ?? `${st.do}${st.selector ? ` ${st.selector}` : ''}${st.text ? ` “${st.text}”` : ''}`)))) : null);
  },
});

registerInspectorSection({
  id: 'frame.references', kinds: ['frame'], order: 500,
  render: (f) => section(['References', h('span', { class: 'aside' }, 'agent')],
    h('div', { class: 'refbtns' },
      h('button', { class: 'btn', onclick: () => runJob({ kind: 'mobbin-flows', frameId: f.id }) }, icon('mobbin'), 'Mobbin flows'),
      h('button', { class: 'btn', onclick: () => runJob({ kind: 'mobbin-screens', frameId: f.id }) }, icon('mobbin'), 'Mobbin screens'),
      h('button', { class: 'btn', onclick: () => runJob({ kind: '21st', frameId: f.id }) }, icon('blocks'), '21st.dev components')),
    h('p', { class: 'hint' }, 'Flows land as one row per app under this flow, in step order.')),
});

registerInspectorSection({
  id: 'frame.ask', kinds: ['frame'], order: 600,
  render: (f) => {
    const ta = h('textarea', { class: 'input', placeholder: 'e.g. Make the empty state lead with one clear first action', rows: '3' });
    const go = async () => { if (ta.value.trim() && (await runJob({ kind: 'ask', frameId: f.id, text: ta.value }))) ta.value = ''; };
    ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(); });
    return section('Ask an agent', h('div', { class: 'ask' }, ta, h('div', { class: 'row2' }, h('span', { class: 'hint' }, '⌘↩ to run. It can change code.'), h('button', { class: 'btn primary', onclick: go }, icon('spark'), 'Run'))));
  },
});

registerInspectorSection({
  id: 'frame.note', kinds: ['frame'], order: 700,
  render: (f) => {
    const ta = h('textarea', { class: 'input', placeholder: 'What this state is for, when it triggers…' });
    ta.value = f.note ?? '';
    ta.addEventListener('keydown', (e) => e.stopPropagation());
    ta.addEventListener('blur', () => { if (ta.value !== (f.note ?? '')) patch(f.id, { note: ta.value }); });
    return section('Note', ta);
  },
});

registerInspectorSection({
  id: 'frame.delete', kinds: ['frame'], order: 1000,
  render: (f) => section(null, h('button', { class: 'btn danger full', onclick: () => removeItem(f.id) }, 'Delete frame')),
});

const anchorOf = (r) => (r.lane ?? '').split(':')[1] ?? null;
registerInspectorSection({
  id: 'ref.identity', kinds: ['ref'], order: 100,
  render: (r) => section(['Reference', h('span', { class: 'aside' }, r.source || '')],
    field('Caption', input(r.caption, (v) => patch(r.id, { caption: v }))),
    field('Flow', input(r.group, (v) => patch(r.id, { group: v || 'References' }))),
    h('div', { class: 'pair' },
      input(r.width, (v) => {
        const w = Math.max(80, Number(v) || r.width);
        patch(r.id, { width: w, height: Math.round((r.height * w) / r.width) });
      }, { type: 'number', prefix: 'W' }),
      input(r.height, (v) => patch(r.id, { height: Math.max(80, Number(v) || r.height) }), { type: 'number', prefix: 'H' })),
    r.sourceUrl ? h('button', { class: 'btn', onclick: () => window.open(r.sourceUrl, '_blank') }, icon('open'), r.source === 'Mobbin' ? 'Open on Mobbin' : 'Open source') : null),
});

registerInspectorSection({
  id: 'ref.component', kinds: ['ref'], order: 200,
  render: (r) => (r.component?.id ? section(['Component', h('span', { class: 'aside' }, r.component.name ?? '')],
    r.component.install ? h('code', { class: 'install' }, r.component.install.replace(/\?api_key=[^"]*/, '')) : null,
    h('button', { class: 'btn primary full', onclick: () => {
      const frameId = anchorOf(r);
      if (!frameId) return toast('This reference isn’t attached to a frame');
      runJob({ kind: 'use-21st', frameId, refId: r.id });
    } }, icon('spark'), 'Use this in the frame'),
    h('p', { class: 'hint' }, 'An agent fetches the code, rebuilds it in your system and wires it in. The frame updates live.')) : null),
});

registerInspectorSection({
  id: 'ref.delete', kinds: ['ref'], order: 1000,
  render: (r) => section(null, h('button', { class: 'btn danger full', onclick: () => removeItem(r.id) }, 'Delete reference')),
});

registerInspectorSection({
  id: 'edge.connection', kinds: ['edge'], order: 100,
  render: (e) => {
    const a = frameById(e.from);
    const b = frameById(e.to);
    return section('Connection',
      h('div', { class: 'edgerow' }, h('b', {}, a?.name ?? '?'), icon('arrow', 12), h('b', {}, b?.name ?? '?')),
      field('Action', input(e.label, (v) => patch(e.id, { label: v }))),
      h('p', { class: 'hint' }, 'The action that takes someone from one screen to the next.'));
  },
});

registerInspectorSection({
  id: 'edge.delete', kinds: ['edge'], order: 1000,
  render: (e) => section(null, h('button', { class: 'btn danger full', onclick: () => removeItem(e.id) }, 'Delete connection')),
});

