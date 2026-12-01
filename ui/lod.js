// Level of detail. A frame runs live (an iframe of the real app) only when it's on screen,
// big enough to read and within the live budget. Everything else is a cached still the
// server refreshes when code changes, at the size it's shown. Cost stays flat however big
// the board gets.
//
// Mounting is the expensive part: an iframe boots a whole app. So LOD never runs while the
// view is moving, unmounts immediately, and mounts at most one frame every MOUNT_GAP ms,
// nearest the center first, never past LIVE_MAX.
import { canvas, $ } from './dom.js';
import { state, on, api } from './state.js';
import { toScreen, interacting } from './view.js';
import { els, setLive, isMounted, mountedCount, updateStill } from './frames.js';
import { registry } from './registry.js';

export const LIVE_MAX = 6;
const LIVE_MIN_PX = 300;
const MOUNT_GAP = 130;

let lodTimer;
let mountTimer = null;
let queue = [];
let wanted = new Set();
let lastInterest = '';

export function scheduleLOD(ms = 120) {
  clearTimeout(lodTimer);
  lodTimer = setTimeout(updateLOD, ms);
}

const isPinned = (id) => state.sel === id || state.live === id || state.rec?.frameId === id;

export function updateLOD() {
  if (interacting()) return scheduleLOD(120);
  const z = state.view.z;
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const minPx = state.tool === 'comment' || state.tool === 'edit' || state.tool === 'interact' ? 200 : LIVE_MIN_PX;
  const want = [];
  const visible = [];
  for (const f of state.board.frames) {
    const a = toScreen(f.x, f.y);
    const w = f.width * z;
    const hh = f.height * z;
    const vis = a.x < W + 80 && a.x + w > -80 && a.y < H + 80 && a.y + hh > -80;
    if (vis) visible.push(f);
    const pinned = isPinned(f.id);
    if (!pinned && registry.liveFilters.some((fn) => fn(f) === false)) continue;
    if (pinned || (vis && w >= minPx)) want.push({ f, d: pinned ? -1 : Math.hypot(a.x + w / 2 - W / 2, a.y + hh / 2 - H / 2) });
  }
  want.sort((p, q) => p.d - q.d);
  const live = want.slice(0, LIVE_MAX);
  wanted = new Set(live.map((x) => x.f.id));
  // Unmount first, so the budget is never exceeded.
  for (const f of state.board.frames) if (!wanted.has(f.id) && isMounted(f.id)) setLive(f, false);
  queue = live.filter((x) => !isMounted(x.f.id)).map((x) => x.f);
  pump();
  for (const f of visible) if (!wanted.has(f.id)) updateStill(f);
  const interest = visible.filter((f) => !wanted.has(f.id)).map((f) => f.id).sort().join(',');
  if (interest !== lastInterest) {
    lastInterest = interest;
    api('POST', '/api/interest', { ids: interest ? interest.split(',') : [] }, { human: false }).catch(() => {});
  }
  updatePerf();
}

function pump() {
  if (mountTimer) return;
  if (interacting()) { mountTimer = setTimeout(() => { mountTimer = null; pump(); }, MOUNT_GAP); return; }
  let f = queue.shift();
  while (f && (!wanted.has(f.id) || isMounted(f.id) || !els.has(f.id))) f = queue.shift();
  if (!f || mountedCount() >= LIVE_MAX) return;
  setLive(f, true);
  updatePerf();
  mountTimer = setTimeout(() => { mountTimer = null; pump(); }, MOUNT_GAP);
}

export function updatePerf() {
  const el = $('#perf');
  if (!el) return;
  const n = mountedCount();
  const txt = `${n} live · ${state.board.frames.length - n} still`;
  if (el.textContent !== txt) el.textContent = txt;
}

on('view:settled', () => scheduleLOD(0));
on('snapshot', () => scheduleLOD(30));
on('ops', (ch) => { if (ch.has('frames')) scheduleLOD(60); });
for (const ev of ['select', 'live', 'rec', 'tool']) on(ev, () => scheduleLOD(30));
window.addEventListener('resize', () => scheduleLOD(120));
