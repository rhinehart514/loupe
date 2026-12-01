// Pointer input on the canvas: wheel pans (⌘/ctrl-wheel and pinch zoom), Space / Hand /
// middle button drag pans, Move-tool drag on empty canvas draws a selection marquee,
// drag on items moves everything selected, shift-click adds to the selection.
import { h, canvas, overlay, snap } from './dom.js';
import { state, emit, kindOf, itemById, frameById } from './state.js';
import { applyView, zoomAt, panBy, toWorld } from './view.js';
import { select, setSelection, selectedBoxes } from './selection.js';
import { els, placeAt, setHover } from './frames.js';
import { renderEdges } from './edges.js';
import { renderPins, openThread, closePop } from './comments.js';
import { moveItems } from './actions.js';
import { setLiveFrame } from './tools.js';
import { registry } from './registry.js';

export let spaceDown = false;
export const setSpace = (v) => { spaceDown = v; document.body.classList.toggle('space', v); };

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.01));
  else panBy(-e.deltaX, -e.deltaY);
}, { passive: false });

function drag(e, { move, up }) {
  canvas.setPointerCapture(e.pointerId);
  const mv = (ev) => move(ev);
  const done = (ev) => {
    canvas.removeEventListener('pointermove', mv);
    canvas.removeEventListener('pointerup', done);
    canvas.removeEventListener('pointercancel', done);
    up(ev);
  };
  canvas.addEventListener('pointermove', mv);
  canvas.addEventListener('pointerup', done);
  canvas.addEventListener('pointercancel', done);
}

function pan(e, r) {
  const start = { x: e.clientX, y: e.clientY, vx: state.view.x, vy: state.view.y };
  canvas.classList.add('panning');
  drag(e, {
    move: (ev) => {
      state.view.x = start.vx + (ev.clientX - start.x);
      state.view.y = start.vy + (ev.clientY - start.y);
      applyView();
    },
    up: () => canvas.classList.remove('panning'),
  });
}

const intersects = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

function marquee(e, r) {
  const sx = e.clientX - r.left;
  const sy = e.clientY - r.top;
  const base = e.shiftKey ? new Set(state.selection) : new Set();
  let box = null;
  drag(e, {
    move: (ev) => {
      const x = ev.clientX - r.left;
      const y = ev.clientY - r.top;
      if (!box && Math.hypot(x - sx, y - sy) < 4) return;
      box ??= overlay.appendChild(h('div', { class: 'marquee' }));
      const left = Math.min(sx, x);
      const top = Math.min(sy, y);
      Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${Math.abs(x - sx)}px`, height: `${Math.abs(y - sy)}px` });
      const a = toWorld(left, top);
      const b = toWorld(left + Math.abs(x - sx), top + Math.abs(y - sy));
      const area = { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y };
      const hit = [...state.board.frames, ...state.board.refs, ...(state.board.shapes ?? [])].filter((it) => intersects(area, it)).map((it) => it.id);
      setSelection([...base, ...hit]);
    },
    up: () => {
      if (box) box.remove();
      else if (!e.shiftKey) select(null); // a click on empty canvas
    },
  });
}

function moveSelection(e, r, id) {
  const ids = selectedBoxes();
  if (!ids.includes(id)) ids.push(id);
  const items = ids.map(itemById).filter(Boolean);
  const start = { x: e.clientX, y: e.clientY, pos: new Map(items.map((it) => [it.id, { x: it.x, y: it.y }])) };
  let moved = false;
  const moving = new Set(items.map((it) => it.id));
  let dx = 0;
  let dy = 0;
  let sdx = 0;
  let sdy = 0;
  const grab = start.pos.get(id);
  const dragState = {
    ids: moving,
    has: (x) => moving.has(x),
    // The grabbed item snaps to the grid; everything else keeps its offset from it.
    pos: (it) => {
      if (!moving.has(it.id)) return it;
      const p = start.pos.get(it.id);
      return { ...it, x: p.x + sdx, y: p.y + sdy };
    },
  };
  let raf = 0;
  const paint = () => {
    raf = 0;
    for (const it of items) { const p = dragState.pos(it); placeAt(it.id, p.x, p.y); }
    renderEdges(moving, dragState.pos);
    renderPins();
  };
  drag(e, {
    move: (ev) => {
      dx = (ev.clientX - start.x) / state.view.z;
      dy = (ev.clientY - start.y) / state.view.z;
      if (!moved && Math.hypot(dx * state.view.z, dy * state.view.z) < 3) return;
      if (!moved) { moved = true; state.dragging = dragState; }
      sdx = snap(grab.x + dx) - grab.x;
      sdy = snap(grab.y + dy) - grab.y;
      raf ||= requestAnimationFrame(paint);
    },
    up: () => {
      cancelAnimationFrame(raf);
      if (!moved) return;
      const moves = items.map((it) => { const p = dragState.pos(it); return { id: it.id, x: p.x, y: p.y }; });
      // Keep the new positions locally until the server's ops arrive.
      for (const m of moves) Object.assign(itemById(m.id), { x: m.x, y: m.y });
      state.dragging = null;
      paint();
      moveItems(moves, moves.length > 1 ? `Move ${moves.length}` : 'Move');
    },
  });
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#toolbar, #overlay, #player')) return;
  const r = canvas.getBoundingClientRect();
  // Working on the canvas takes keyboard focus back from a frame or a panel field.
  if (document.activeElement !== canvas && !e.target.closest('input, textarea, select')) canvas.focus({ preventScroll: true });
  const pin = e.target.closest('.pin');
  if (pin) { e.stopPropagation(); openThread(pin.dataset.comment); return; }
  closePop();

  if (e.button === 1 || spaceDown || state.tool === 'hand') { e.preventDefault(); return pan(e, r); }
  if (e.button !== 0) return;
  // A feature's tool (drawing a shape, say) owns the press.
  const tool = registry.canvasTools.get(state.tool);
  if (tool) { e.preventDefault(); return tool.down(e, { rect: r, drag, world: toWorld(e.clientX - r.left, e.clientY - r.top) }); }
  const id = e.target.closest('[data-id]')?.dataset.id;
  if (!id) {
    if (state.tool === 'move') return marquee(e, r);
    return pan(e, r);
  }
  if (frameById(id)?.pending === true) emit('keep', id); // clicking a pending frame keeps it
  if (e.shiftKey) { select(id, { toggle: true }); return; }
  if (kindOf(id) === 'edge') { select(id); return; }
  if (!state.selection.has(id)) select(id);
  else if (state.sel !== id) select(id, { add: true });
  if (state.tool !== 'move') return;
  moveSelection(e, r, id);
});

canvas.addEventListener('dblclick', (e) => {
  // The press captured the pointer (drag-move), so the event targets the canvas: hit-test.
  const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('.frame');
  if (!el || state.tool !== 'move') return;
  select(el.dataset.id);
  setLiveFrame(el.dataset.id);
});

canvas.addEventListener('pointerover', (e) => {
  const el = e.target.closest('[data-id]');
  setHover(el && kindOf(el.dataset.id) !== 'edge' ? el.dataset.id : null);
});

