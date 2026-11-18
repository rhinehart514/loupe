// The Layers tab: flows (groups) and their frames and references. Keyed rows; selection
// changes only toggle attributes; the list is rebuilt only when names, groups, order or
// note counts change.
import { h, icon, ICON } from './dom.js';
import { state, on } from './state.js';
import { registerLeftTab } from './registry.js';
import { select } from './selection.js';
import { zoomToItems } from './view.js';
import { setHover } from './frames.js';
import { itemById } from './state.js';

let host;
const rows = new Map(); // id -> { el, sig }
const groupsEl = new Map(); // name -> { el, head, rows, sig }

function groups() {
  const map = new Map();
  const add = (g, item) => { if (!map.has(g)) map.set(g, []); map.get(g).push(item); };
  for (const f of state.board.frames) add(f.group ?? 'Unsorted', f);
  for (const r of state.board.refs) add(r.group ?? 'References', r);
  for (const list of map.values()) list.sort((a, b) => a.y - b.y || a.x - b.x);
  return map;
}

function rowFor(it, notes) {
  const isFrame = 'path' in it;
  const name = isFrame ? it.name : it.caption || 'Reference';
  const ic = isFrame ? (it.width < 600 ? 'mobile' : 'desktop') : 'image';
  const sig = `${name}|${ic}|${notes}`;
  let r = rows.get(it.id);
  if (r && r.sig === sig) return r.el;
  const el = h('button', {
    class: 'row',
    'data-row': it.id,
    'aria-selected': String(state.selection.has(it.id)),
    onclick: (e) => {
      if (e.shiftKey) return select(it.id, { toggle: true });
      select(it.id);
      zoomToItems([itemById(it.id)]);
    },
    onmouseenter: () => setHover(it.id),
    onmouseleave: () => setHover(null),
  }, icon(ic), h('span', { class: 'name' }, name), notes ? h('span', { class: 'badge' }, String(notes)) : null);
  if (r) r.el.replaceWith(el);
  rows.set(it.id, { el, sig });
  return el;
}

export function renderLayers() {
  if (!host) return;
  const top = host.scrollTop;
  const notes = new Map();
  for (const c of state.board.comments) if (c.status === 'open') notes.set(c.frameId, (notes.get(c.frameId) ?? 0) + 1);
  const all = groups();
  const alive = new Set();
  const order = [];
  for (const [name, items] of all) {
    let g = groupsEl.get(name);
    if (!g) {
      const head = h('button', { class: 'group-head', onclick: () => { state.collapsed.has(name) ? state.collapsed.delete(name) : state.collapsed.add(name); renderLayers(); } },
        h('span', { class: 'caret', html: `<svg viewBox="0 0 16 16" width="16" height="16">${ICON.caret}</svg>` }), h('span', {}, name), h('span', { class: 'n' }));
      const list = h('div', { class: 'rows' });
      g = { el: h('div', { class: 'group' }, head, list), head, rows: list };
      groupsEl.set(name, g);
    }
    const collapsed = state.collapsed.has(name);
    g.el.dataset.collapsed = String(collapsed);
    g.head.setAttribute('aria-expanded', String(!collapsed));
    g.head.querySelector('.n').textContent = String(items.length);
    const kids = items.map((it) => { alive.add(it.id); return rowFor(it, notes.get(it.id) ?? 0); });
    if (kids.length !== g.rows.children.length || kids.some((k, i) => g.rows.children[i] !== k)) g.rows.replaceChildren(...kids);
    order.push(g.el);
  }
  for (const name of [...groupsEl.keys()]) if (!all.has(name)) groupsEl.delete(name);
  for (const id of [...rows.keys()]) if (!alive.has(id)) rows.delete(id);
  if (order.length !== host.children.length || order.some((k, i) => host.children[i] !== k)) host.replaceChildren(...order);
  host.scrollTop = top;
}

registerLeftTab({ id: 'layers', label: 'Layers', order: 100, mount: (el) => { host = el; renderLayers(); } });

on('snapshot', renderLayers);
on('ops', (ch) => {
  if (ch.structural('frames', ['name', 'group', 'x', 'y', 'width']) || ch.structural('refs', ['caption', 'group', 'x', 'y']) || ch.structural('comments', ['status'])) renderLayers();
});
on('select', ({ prev, next }) => {
  for (const id of new Set([...prev, ...next])) rows.get(id)?.el.setAttribute('aria-selected', String(next.has(id)));
});
