// Pan, zoom, animate, fit. Emits 'view' on every change (cheap listeners only) and
// 'view:settled' once motion stops, which is when heavy work (LOD, still sizes) runs.
import { canvas, world } from './dom.js';
import { state, emit } from './state.js';

let lastZ = null;
let settleTimer;
let lastInteract = 0;

export const interacting = () => state.animating || performance.now() - lastInteract < 160;

export function applyView({ interactive = true } = {}) {
  const { x, y, z } = state.view;
  world.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  const zChanged = z !== lastZ;
  if (zChanged) {
    world.style.setProperty('--z', z);
    const far = String(z < 0.3);
    if (world.dataset.far !== far) world.dataset.far = far;
    lastZ = z;
  }
  let g = 24 * z;
  if (!(g > 0) || !Number.isFinite(g)) g = 24; // never spin on a degenerate zoom
  while (g < 12) g *= 2;
  while (g > 48) g /= 2;
  canvas.style.setProperty('--grid', `${g}px`);
  canvas.style.setProperty('--gx', `${x % g}px`);
  canvas.style.setProperty('--gy', `${y % g}px`);
  if (interactive) lastInteract = performance.now();
  emit('view', { zChanged });
  saveView();
  clearTimeout(settleTimer);
  settleTimer = setTimeout(settle, 170);
}

function settle() {
  if (interacting()) { settleTimer = setTimeout(settle, 80); return; }
  emit('view:settled');
}

let saveTimer;
function saveView() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(`loupe:view:${state.project}`, JSON.stringify(state.view)); } catch { /* private mode */ }
  }, 200);
}

export const toWorld = (sx, sy) => ({ x: (sx - state.view.x) / state.view.z, y: (sy - state.view.y) / state.view.z });
export const toScreen = (wx, wy) => ({ x: wx * state.view.z + state.view.x, y: wy * state.view.z + state.view.y });

export function zoomAt(sx, sy, factor) {
  const z = Math.min(4, Math.max(0.02, state.view.z * factor));
  const w = toWorld(sx, sy);
  state.view = { x: sx - w.x * z, y: sy - w.y * z, z };
  applyView();
}

export function panBy(dx, dy) {
  state.view.x += dx;
  state.view.y += dy;
  applyView();
}

let anim;
export function animateTo(target, ms = 240) {
  cancelAnimationFrame(anim);
  const from = { ...state.view };
  const t0 = performance.now();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  state.animating = true;
  const step = (t) => {
    const k = reduce ? 1 : Math.min(1, (t - t0) / ms);
    const e = 1 - (1 - k) ** 3;
    state.view = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, z: from.z + (target.z - from.z) * e };
    if (k >= 1) state.animating = false;
    applyView();
    if (k < 1) anim = requestAnimationFrame(step);
  };
  anim = requestAnimationFrame(step);
}

export function fitTo(items, pad = 80, maxZ = 1) {
  if (!items.length) return null;
  const minX = Math.min(...items.map((i) => i.x));
  const minY = Math.min(...items.map((i) => i.y)) - 40;
  const maxX = Math.max(...items.map((i) => i.x + i.width));
  const maxY = Math.max(...items.map((i) => i.y + i.height));
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight - 64;
  const z = Math.min(maxZ, (cw - pad * 2) / (maxX - minX), (ch - pad * 2) / (maxY - minY));
  return { z, x: (cw - (maxX - minX) * z) / 2 - minX * z, y: (ch - (maxY - minY) * z) / 2 - minY * z };
}

export function fitAll() {
  const v = fitTo([...state.board.frames, ...state.board.refs, ...(state.board.shapes ?? [])]);
  if (v) animateTo(v);
}

export function zoomToItems(items, pad = 64) {
  const v = fitTo(items.filter(Boolean), pad, 1);
  if (v) animateTo(v);
}
