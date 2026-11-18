// Flow edges: keyed SVG paths in world space plus clickable labels. Paths only change when
// their frames move or the zoom changes (arrowheads keep a constant screen size).
import { h, world, $ } from './dom.js';
import { state, on, frameById } from './state.js';

const svg = $('#edges');
const NS = 'http://www.w3.org/2000/svg';
const recs = new Map(); // edgeId -> { g, path, head, label, d, hd }

export function edgeGeometry(e, pos = (f) => f) {
  const fa = frameById(e.from);
  const fb = frameById(e.to);
  if (!fa || !fb) return null;
  const a = pos(fa);
  const b = pos(fb);
  const s = 6 / state.view.z;
  if (b.x >= a.x + a.width - 1) {
    const x1 = a.x + a.width;
    const y1 = a.y + Math.min(a.height / 2, 240);
    const x2 = b.x;
    const y2 = b.y + Math.min(b.height / 2, 240);
    const c = Math.max(40, (x2 - x1) / 2);
    const end = x2 - s * 1.4;
    return {
      d: `M${x1} ${y1} C${x1 + c} ${y1} ${end - c} ${y2} ${end} ${y2}`,
      head: `M${x2} ${y2} L${x2 - s * 1.6} ${y2 - s} L${x2 - s * 1.6} ${y2 + s} Z`,
      mid: { x: (x1 + 3 * (x1 + c) + 3 * (end - c) + end) / 8, y: (y1 + 3 * y1 + 3 * y2 + y2) / 8 },
    };
  }
  // Going back or down: leave from the bottom, enter from the top.
  const x1 = a.x + a.width / 2;
  const y1 = a.y + a.height;
  const x2 = b.x + b.width / 2;
  const y2 = b.y;
  const c = Math.max(80, Math.abs(y2 - y1) / 2);
  const end = y2 - s * 1.4;
  return {
    d: `M${x1} ${y1} C${x1} ${y1 + c} ${x2} ${end - c} ${x2} ${end}`,
    head: `M${x2} ${y2} L${x2 - s} ${y2 - s * 1.6} L${x2 + s} ${y2 - s * 1.6} Z`,
    mid: { x: (x1 + x2) / 2, y: (y1 + c + end - c) / 2 },
  };
}

function drop(id) {
  const r = recs.get(id);
  if (!r) return;
  r.g.remove();
  r.label?.remove();
  recs.delete(id);
}

function renderEdge(e, pos) {
  const g = edgeGeometry(e, pos);
  if (!g) return drop(e.id);
  let r = recs.get(e.id);
  if (!r) {
    const grp = document.createElementNS(NS, 'g');
    const path = document.createElementNS(NS, 'path');
    const head = document.createElementNS(NS, 'path');
    head.setAttribute('class', 'head');
    grp.append(path, head);
    svg.append(grp);
    r = { g: grp, path, head, label: null };
    recs.set(e.id, r);
  }
  if (r.d !== g.d) { r.path.setAttribute('d', g.d); r.d = g.d; }
  if (r.hd !== g.head) { r.head.setAttribute('d', g.head); r.hd = g.head; }
  const sel = state.selection.has(e.id);
  r.g.classList.toggle('sel', sel);
  if (e.label) {
    if (!r.label) {
      r.label = h('button', { class: 'edge-label', 'data-id': e.id });
      world.append(r.label);
    }
    if (r.label.textContent !== e.label) { r.label.textContent = e.label; r.label.title = e.label; }
    r.label.style.left = `${g.mid.x}px`;
    r.label.style.top = `${g.mid.y}px`;
    r.label.classList.toggle('sel', sel);
  } else if (r.label) { r.label.remove(); r.label = null; }
}

// All edges, or only those touching `frameIds`. `pos` overrides frame boxes (during a drag).
export function renderEdges(frameIds = null, pos) {
  const alive = new Set();
  for (const e of state.board.edges) {
    alive.add(e.id);
    if (frameIds && !frameIds.has(e.from) && !frameIds.has(e.to) && recs.has(e.id)) continue;
    renderEdge(e, pos);
  }
  for (const id of [...recs.keys()]) if (!alive.has(id)) drop(id);
}

on('snapshot', () => renderEdges());
on('ops', (ch) => {
  if (ch.has('edges')) return renderEdges();
  const f = ch.kind('frames');
  if (f) renderEdges(ch.ids('frames'));
});
on('view', ({ zChanged }) => { if (zChanged) renderEdges(); });
on('select', ({ prev, next }) => {
  for (const id of new Set([...prev, ...next])) {
    const r = recs.get(id);
    if (!r) continue;
    const sel = state.selection.has(id);
    r.g.classList.toggle('sel', sel);
    r.label?.classList.toggle('sel', sel);
  }
});
