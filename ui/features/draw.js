// Drawing tools: rectangle (B), ellipse (O), line (L), arrow (A), text (T), sticky note (N),
// pen (D). Shapes sit above frames as annotations; they move, nudge, delete and undo with
// everything else. Drag to draw (Shift keeps it square or at 45°); click for a default size.
import { h, world, snap } from '../dom.js';
import { state, on, api, kindOf } from '../state.js';
import { registerCanvasTool, registerInspectorSection, registerKey, registerToolbarItem } from '../registry.js';
import { section, field, input } from '../inspector.js';
import { toolButton } from '../toolbar.js';
import { setTool } from '../tools.js';
import { select } from '../selection.js';
import { patch, whenPresent, removeItems } from '../actions.js';
import { els } from '../frames.js';
import { toast } from '../toast.js';

const SVG = 'http://www.w3.org/2000/svg';
const TOOLS = [
  ['rect', 'Rectangle', 'B', '<rect x="4" y="5" width="14" height="12" rx="2"/>'],
  ['ellipse', 'Ellipse', 'O', '<ellipse cx="11" cy="11" rx="7.5" ry="6.5"/>'],
  ['line', 'Line', 'L', '<path d="M4.5 17.5 17.5 4.5"/>'],
  ['arrow', 'Arrow', 'A', '<path d="M4.5 17.5 17.5 4.5M10 4.5h7.5V12"/>'],
  ['text', 'Text', 'T', '<path d="M5 5.5h12M11 5.5v12"/>'],
  ['note', 'Sticky note', 'N', '<path d="M4.5 4.5h13v8l-5 5h-8z"/><path d="M17.5 12.5h-5v5"/>'],
  ['path', 'Pen', 'D', '<path d="M4 17c3-1 4-6 7-6s2 4 4 4 2-6 3-9"/>'],
];
const NOTE_COLORS = ['#fde68a', '#fbcfe8', '#bbf7d0', '#bfdbfe', '#ddd6fe', '#fed7aa', '#e5e7eb', '#ffffff'];
const shapes = () => state.board.shapes ?? [];
const shapeById = (id) => shapes().find((s) => s.id === id);

// ---------- tools ----------
TOOLS.forEach(([id, label, key, ic], i) => {
  registerToolbarItem({ id: `draw.${id}`, order: 310 + i, render: () => toolButton(label, key, ic, state.tool === id, () => setTool(state.tool === id ? 'move' : id)) });
  registerKey({ key: key.toLowerCase(), label, hint: key, run: () => setTool(state.tool === id ? 'move' : id) });
  registerCanvasTool({ id, down: (e, ctx) => draw(id, e, ctx) });
});

async function create(input) {
  setTool('move'); // right away, so a quick second click doesn't draw again
  try {
    const { shapes: [s] } = await api('POST', '/api/shapes', input);
    await whenPresent(s.id);
    select(s.id);
    if (s.type === 'text' || s.type === 'note') startEditing(s.id);
    return s;
  } catch (e) { toast(e.message); return null; }
}

function draw(type, e, { rect, drag, world: p0 }) {
  const at = (ev) => {
    const r = rect;
    return { x: (ev.clientX - r.left - state.view.x) / state.view.z, y: (ev.clientY - r.top - state.view.y) / state.view.z };
  };
  if (type === 'text' || type === 'note') {
    drag(e, { move() {}, up: () => create({ type, x: snap(p0.x), y: snap(p0.y) }) });
    return;
  }
  const ghost = document.createElementNS(SVG, 'svg');
  ghost.setAttribute('class', 'shape-ghost');
  layer.append(ghost);
  const pts = [[p0.x, p0.y]];
  let box = null;
  drag(e, {
    move: (ev) => {
      let p = at(ev);
      if (type === 'path') { pts.push([p.x, p.y]); } else {
        if (ev.shiftKey) {
          const dx = p.x - p0.x;
          const dy = p.y - p0.y;
          if (type === 'line' || type === 'arrow') {
            const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
            const len = Math.hypot(dx, dy);
            p = { x: p0.x + Math.cos(a) * len, y: p0.y + Math.sin(a) * len };
          } else {
            const m = Math.max(Math.abs(dx), Math.abs(dy));
            p = { x: p0.x + Math.sign(dx || 1) * m, y: p0.y + Math.sign(dy || 1) * m };
          }
        }
        pts[1] = [p.x, p.y];
      }
      const xs = pts.map((q) => q[0]);
      const ys = pts.map((q) => q[1]);
      box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
      Object.assign(ghost.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${Math.max(1, box.width)}px`, height: `${Math.max(1, box.height)}px` });
      const rel = pts.map(([x, y]) => `${x - box.x},${y - box.y}`).join(' ');
      ghost.innerHTML = type === 'ellipse' ? `<ellipse cx="50%" cy="50%" rx="${box.width / 2}" ry="${box.height / 2}"/>`
        : type === 'rect' ? '<rect width="100%" height="100%" rx="8"/>' : `<polyline points="${rel}"/>`;
    },
    up: () => {
      ghost.remove();
      const tiny = !box || Math.hypot(box.width, box.height) * state.view.z < 6;
      if (tiny) {
        if (type === 'path') { setTool('move'); return; }
        create({ type, x: snap(p0.x), y: snap(p0.y) });
        return;
      }
      const input = { type, x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
      if (type === 'line' || type === 'arrow' || type === 'path') input.points = pts.map(([x, y]) => [Math.round(x - box.x), Math.round(y - box.y)]);
      create(input);
    },
  });
}

// ---------- rendering ----------
const layer = h('div', { id: 'shapes' });
world.append(layer);

function paintBody(s, body) {
  body.replaceChildren();
  if (s.type === 'text' || s.type === 'note') {
    const t = h('div', { class: 'shape-text' });
    t.textContent = s.text ?? '';
    Object.assign(t.style, { fontSize: `${s.fontSize}px`, fontWeight: String(s.fontWeight), color: s.color, textAlign: s.align ?? 'left' });
    if (s.type === 'note') body.style.background = s.fill; else body.style.background = '';
    body.append(t);
    return;
  }
  body.style.background = '';
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', String(Math.max(1, s.width)));
  svg.setAttribute('height', String(Math.max(1, s.height)));
  const el = (tag, attrs) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); svg.append(n); return n; };
  const paint = { fill: s.fill ?? 'none', stroke: s.stroke ?? 'none', 'stroke-width': s.strokeWidth ?? 0 };
  if (s.type === 'rect') el('rect', { x: (s.strokeWidth ?? 0) / 2, y: (s.strokeWidth ?? 0) / 2, width: Math.max(0, s.width - (s.strokeWidth ?? 0)), height: Math.max(0, s.height - (s.strokeWidth ?? 0)), rx: s.radius ?? 0, ...paint });
  else if (s.type === 'ellipse') el('ellipse', { cx: s.width / 2, cy: s.height / 2, rx: Math.max(0, s.width / 2 - (s.strokeWidth ?? 0) / 2), ry: Math.max(0, s.height / 2 - (s.strokeWidth ?? 0) / 2), ...paint });
  else {
    const pts = (s.points ?? []).map(([x, y]) => `${x},${y}`).join(' ');
    el('polyline', { points: pts, fill: 'none', stroke: 'transparent', 'stroke-width': Math.max(12, s.strokeWidth + 10), class: 'hit' });
    el('polyline', { points: pts, fill: 'none', stroke: s.stroke, 'stroke-width': s.strokeWidth, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    if (s.type === 'arrow' && s.points?.length >= 2) {
      const [ax, ay] = s.points.at(-2);
      const [bx, by] = s.points.at(-1);
      const a = Math.atan2(by - ay, bx - ax);
      const L = 6 + s.strokeWidth * 3;
      const head = [a + 2.6, a - 2.6].map((t) => `${bx + L * Math.cos(t)},${by + L * Math.sin(t)}`);
      el('polyline', { points: `${head[0]} ${bx},${by} ${head[1]}`, fill: 'none', stroke: s.stroke, 'stroke-width': s.strokeWidth, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    }
  }
  body.append(svg);
}

function handlesFor(s) {
  if (s.type === 'line' || s.type === 'arrow') return [['p0', ...s.points[0]], ['p1', ...s.points.at(-1)]];
  return [['nw', 0, 0], ['ne', s.width, 0], ['sw', 0, s.height], ['se', s.width, s.height]];
}

function render(s) {
  let rec = els.get(s.id);
  if (!rec) {
    const body = h('div', { class: 'shape-body' });
    const root = h('div', { class: 'shape', 'data-id': s.id }, body);
    root.addEventListener('dblclick', (e) => { if (s.type === 'text' || s.type === 'note') { e.stopPropagation(); startEditing(s.id); } });
    layer.append(root);
    rec = { kind: 'shape', root, body };
    els.set(s.id, rec);
  }
  const { root, body } = rec;
  if (rec.editing) return;
  Object.assign(root.style, {
    left: `${s.x}px`, top: `${s.y}px`, width: `${Math.max(1, s.width)}px`, height: `${Math.max(1, s.height)}px`,
    opacity: s.opacity != null ? String(s.opacity) : '', transform: s.rotation ? `rotate(${s.rotation}deg)` : '',
  });
  root.dataset.type = s.type;
  root.classList.toggle('sel', state.selection.has(s.id));
  paintBody(s, body);
  // Handles are updated in place: the one you're dragging holds the pointer capture.
  const want = state.selection.size === 1 && state.sel === s.id && s.type !== 'path' ? handlesFor(s) : [];
  const names = new Set(want.map(([name]) => name));
  root.querySelectorAll('.handle').forEach((x) => { if (!names.has(x.dataset.handle)) x.remove(); });
  for (const [name, hx, hy] of want) {
    let hd = root.querySelector(`.handle[data-handle="${name}"]`);
    if (!hd) {
      hd = h('div', { class: 'handle', 'data-handle': name });
      hd.addEventListener('pointerdown', (e) => resize(e, s.id, name));
      root.append(hd);
    }
    hd.style.left = `${hx}px`;
    hd.style.top = `${hy}px`;
  }
}

function renderAll() {
  const alive = new Set(shapes().map((s) => s.id));
  for (const [id, rec] of els) if (rec.kind === 'shape' && !alive.has(id)) { rec.root.remove(); els.delete(id); }
  for (const s of shapes()) render(s);
}

// ---------- resize and endpoints ----------
function resize(e, id, name) {
  e.stopPropagation();
  e.preventDefault();
  const s = shapeById(id);
  if (!s) return;
  const start = { x: e.clientX, y: e.clientY, s: JSON.parse(JSON.stringify(s)) };
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  let next = null;
  const move = (ev) => {
    const dx = (ev.clientX - start.x) / state.view.z;
    const dy = (ev.clientY - start.y) / state.view.z;
    const o = start.s;
    if (name === 'p0' || name === 'p1') {
      // Move one endpoint in board space, then re-box the line.
      const abs = o.points.map(([px, py]) => [o.x + px, o.y + py]);
      const i = name === 'p0' ? 0 : abs.length - 1;
      abs[i] = [snap(abs[i][0] + dx), snap(abs[i][1] + dy)];
      const x = Math.min(...abs.map((q) => q[0]));
      const y = Math.min(...abs.map((q) => q[1]));
      next = { x, y, width: Math.max(...abs.map((q) => q[0])) - x, height: Math.max(...abs.map((q) => q[1])) - y, points: abs.map(([px, py]) => [px - x, py - y]) };
    } else {
      let { x, y, width, height } = o;
      if (name.includes('e')) width = Math.max(4, snap(o.x + o.width + dx) - o.x);
      if (name.includes('s')) height = Math.max(4, snap(o.y + o.height + dy) - o.y);
      if (name.includes('w')) { x = Math.min(snap(o.x + dx), o.x + o.width - 4); width = o.x + o.width - x; }
      if (name.includes('n')) { y = Math.min(snap(o.y + dy), o.y + o.height - 4); height = o.y + o.height - y; }
      if (ev.shiftKey && o.width && o.height) { const k = Math.max(width / o.width, height / o.height); width = Math.round(o.width * k); height = Math.round(o.height * k); }
      next = { x, y, width, height };
      if (o.type === 'path') next.points = o.points.map(([px, py]) => [Math.round((px * width) / (o.width || 1)), Math.round((py * height) / (o.height || 1))]);
    }
    Object.assign(s, next);
    render(s);
  };
  const up = () => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', up);
    if (next) patch(id, next);
  };
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', up);
}

// ---------- text ----------
function startEditing(id) {
  const rec = els.get(id);
  const s = shapeById(id);
  if (!rec || !s) return;
  const t = rec.body.querySelector('.shape-text');
  if (!t) return;
  rec.editing = true;
  rec.root.classList.add('editing');
  t.contentEditable = 'plaintext-only';
  t.focus();
  const range = document.createRange();
  range.selectNodeContents(t);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  const done = (save) => {
    t.removeEventListener('blur', onBlur);
    t.removeEventListener('keydown', onKey);
    t.contentEditable = 'false';
    rec.editing = false;
    rec.root.classList.remove('editing');
    const text = t.innerText.replace(/\n$/, '');
    if (save && text !== (s.text ?? '')) { s.text = text; patch(id, { text }); }
    render(s);
  };
  const onBlur = () => done(true);
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); t.innerText = s.text ?? ''; t.blur(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); t.blur(); }
  };
  t.addEventListener('blur', onBlur);
  t.addEventListener('keydown', onKey);
}

on('snapshot', renderAll);
on('ops', (ch) => {
  const b = ch.kind('shapes');
  if (!b) return;
  for (const id of b.removed.keys()) { const rec = els.get(id); if (rec) { rec.root.remove(); els.delete(id); } }
  for (const id of [...b.added, ...b.updated.keys()]) { const s = shapeById(id); if (s) render(s); }
});
on('select', ({ prev, next }) => {
  for (const id of new Set([...prev, ...next])) { const s = kindOf(id) === 'shape' && shapeById(id); if (s) render(s); }
});
// Handle and outline sizes stay constant on screen; scoped to this layer so a zoom doesn't
// restyle the whole canvas.
on('view', () => layer.style.setProperty('--z', String(state.view.z)));

// ---------- inspector ----------
const colorField = (label, value, onCommit) => {
  const sw = h('input', { type: 'color', class: 'swatch', value: /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000', 'aria-label': `${label} color` });
  sw.addEventListener('change', () => onCommit(sw.value));
  return field(label, h('div', { class: 'colorrow' }, sw, input(value, onCommit, { mono: true })));
};

async function exportSvg(ids, copy) {
  const res = await fetch(`/api/shapes/svg?ids=${ids.join(',')}`);
  if (!res.ok) return toast((await res.json()).error);
  const svg = await res.text();
  if (copy) { await navigator.clipboard.writeText(svg); return toast('SVG copied'); }
  const a = h('a', { href: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })), download: 'loupe-shapes.svg' });
  a.click();
  URL.revokeObjectURL(a.href);
}

registerInspectorSection({
  id: 'shape.style', kinds: ['shape'], order: 100,
  render: (s) => {
    const P = (k) => (v) => patch(s.id, { [k]: v });
    const N = (k) => (v) => patch(s.id, { [k]: Number(v) });
    const out = [];
    const title = TOOLS.find(([t]) => t === s.type)?.[1] ?? s.type;
    if (s.type === 'note') {
      out.push(h('div', { class: 'notecolors', role: 'group', 'aria-label': 'Note color' }, NOTE_COLORS.map((c) => h('button', { style: `background:${c}`, 'aria-pressed': String(s.fill === c), 'aria-label': c, onclick: () => patch(s.id, { fill: c }) }))));
    } else if (s.type !== 'text') {
      if (s.type === 'rect' || s.type === 'ellipse') out.push(colorField('Fill', s.fill, P('fill')));
      out.push(colorField('Stroke', s.stroke, P('stroke')));
      out.push(h('div', { class: 'pair' }, input(s.strokeWidth ?? 0, N('strokeWidth'), { type: 'number', prefix: 'S' }), s.type === 'rect' ? input(s.radius ?? 0, N('radius'), { type: 'number', prefix: 'R' }) : h('span')));
    }
    if (s.type === 'text' || s.type === 'note') {
      out.push(colorField('Text', s.color, P('color')));
      out.push(h('div', { class: 'pair' }, input(s.fontSize, N('fontSize'), { type: 'number', prefix: 'Aa' }), input(s.fontWeight, N('fontWeight'), { type: 'number', prefix: 'W' })));
      out.push(h('div', { class: 'seg seg3', role: 'group', 'aria-label': 'Align' }, ['left', 'center', 'right'].map((a) => h('button', { 'aria-pressed': String((s.align ?? 'left') === a), onclick: () => patch(s.id, { align: a }) }, a[0].toUpperCase() + a.slice(1)))));
    }
    out.push(h('div', { class: 'pair' }, input(Math.round((s.opacity ?? 1) * 100), (v) => patch(s.id, { opacity: Math.min(100, Math.max(0, Number(v))) / 100 }), { type: 'number', prefix: '%' }), input(s.rotation ?? 0, N('rotation'), { type: 'number', prefix: '°' })));
    return section([title, h('span', { class: 'aside' }, s.id)], ...out);
  },
});

registerInspectorSection({
  id: 'shape.box', kinds: ['shape'], order: 200,
  render: (s) => section('Position',
    h('div', { class: 'pair' }, input(Math.round(s.x), (v) => patch(s.id, { x: snap(Number(v) || 0) }), { type: 'number', prefix: 'X' }), input(Math.round(s.y), (v) => patch(s.id, { y: snap(Number(v) || 0) }), { type: 'number', prefix: 'Y' })),
    s.type === 'line' || s.type === 'arrow' ? null : h('div', { class: 'pair' }, input(Math.round(s.width), (v) => patch(s.id, { width: Math.max(1, Number(v) || s.width) }), { type: 'number', prefix: 'W' }), input(Math.round(s.height), (v) => patch(s.id, { height: Math.max(1, Number(v) || s.height) }), { type: 'number', prefix: 'H' }))),
});

registerInspectorSection({
  id: 'shape.actions', kinds: ['shape'], order: 900,
  render: (s) => section(null,
    s.type === 'note' ? h('button', { class: 'btn primary full', onclick: () => api('POST', `/api/shapes/${s.id}/send`).then(() => toast('Sent to an agent: see the Agents tab'), (e) => toast(e.message)) }, 'Send to agent') : null,
    h('div', { class: 'btns' },
      h('button', { class: 'btn', onclick: () => exportSvg([s.id], true) }, 'Copy SVG'),
      h('button', { class: 'btn', onclick: () => exportSvg([s.id], false) }, 'Download SVG'),
      h('button', { class: 'btn danger', onclick: () => removeItems([s.id]) }, 'Delete'))),
});

registerInspectorSection({
  id: 'multi.shapes', kinds: ['multi'], order: 150,
  render: (ids) => {
    const sh = ids.filter((id) => kindOf(id) === 'shape');
    return sh.length ? section(`${sh.length} shape${sh.length === 1 ? '' : 's'}`, h('div', { class: 'btns' },
      h('button', { class: 'btn', onclick: () => exportSvg(sh, true) }, 'Copy SVG'),
      h('button', { class: 'btn', onclick: () => exportSvg(sh, false) }, 'Download SVG'))) : null;
  },
});
