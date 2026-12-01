// Frames and references on the canvas: keyed DOM records, live iframes, stills, lanes.
import { h, fill, world, $, dropIframe } from './dom.js';
import { state, on, emit, api, frameById, refById, runningJobs, srcFor, originFor } from './state.js';
import { registry } from './registry.js';

export const els = new Map(); // id -> element record { kind, root, ... }

// ---------- stills: pick a size by on-screen width ----------
const STILL_SIZES = [320, 960];
const hashKey = (f) => {
  const str = JSON.stringify([f.target, f.path, f.width, f.height, f.steps ?? [], f.scheme ?? null]);
  let x = 5381;
  for (let i = 0; i < str.length; i += 1) x = ((x << 5) + x + str.charCodeAt(i)) | 0;
  return (x >>> 0).toString(36);
};
export function stillWidth(f) {
  const px = f.width * state.view.z * (window.devicePixelRatio || 1);
  return STILL_SIZES.find((w) => w < f.width && w >= px * 0.9) ?? 'full';
}
// async=1: a still that isn't rendered yet answers 204 at once; the 'snap' event brings it.
const stillUrl = (f, w) => `/api/snap/${f.id}?async=1&v=${state.snaps[f.id] ?? 0}&k=${hashKey(f)}${w === 'full' ? '' : `&w=${w}`}`;

// Point the still at the right size. Only called when the view settles, so zooming never
// swaps dozens of images mid-gesture.
export function updateStill(f, rec = els.get(f.id)) {
  if (!rec?.still) return;
  const w = rec.stillW && rec.stillW !== 'full' && state.animating ? rec.stillW : stillWidth(f);
  const url = stillUrl(f, w);
  if (rec.stillUrl === url) return;
  rec.stillUrl = url;
  rec.stillW = w;
  // Swap only once the new size is decoded, so a frame never flashes empty.
  if (!rec.still.getAttribute('src')) { rec.still.src = url; return; }
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  // decode() can reject under load; swap anyway (worst case, a brief flash).
  img.decode().catch(() => {}).then(() => { if (rec.stillUrl === url) rec.still.src = url; });
}

// ---------- live iframes ----------
// The one selected frame, with the Move tool, is where you point at elements: hover outlines
// them, a click opens the element panel next to it. Double-click uses the app instead.
export const pointing = (id) => state.tool === 'move' && state.sel === id && state.selection.size === 1 && state.live !== id && state.rec?.frameId !== id;

// Using a frame live records what you do there (recording.js).
export function frameMode(id) {
  if (state.rec?.frameId === id || state.live === id || state.tool === 'interact') return 'record';
  if (pointing(id)) return 'inspect';
  return 'idle';
}

export function postTo(id, msg) {
  const rec = els.get(id);
  const f = frameById(id);
  const origin = f && originFor(f);
  if (!rec?.iframe?.contentWindow || !origin) return;
  rec.iframe.contentWindow.postMessage({ loupe: true, ...msg }, origin);
}
export const postMode = (id) => postTo(id, { type: 'mode', mode: frameMode(id) });
export const postModes = () => { for (const [id, rec] of els) if (rec.iframe) postMode(id); };

export function frameClasses(f, rec) {
  const interactive = state.tool === 'interact' || pointing(f.id) || state.live === f.id || state.rec?.frameId === f.id;
  const live = rec?.iframe && rec.ready && interactive;
  return ['frame', live && 'live', rec?.ready && 'ready', rec?.iframe && !rec.ready && 'loading', state.selection.has(f.id) && 'sel', state.hover === f.id && 'hover', f.pending && state.rec?.frameId !== f.id && 'pending'].filter(Boolean).join(' ');
}
export function refreshClasses(id) {
  const rec = els.get(id);
  if (!rec) return;
  if (rec.kind === 'frame') { const f = frameById(id); if (f) rec.root.className = frameClasses(f, rec); }
  else if (rec.kind === 'ref') rec.root.className = ['ref', state.selection.has(id) && 'sel', state.hover === id && 'hover'].filter(Boolean).join(' ');
}

export function markReady(id) {
  const rec = els.get(id);
  const f = frameById(id);
  if (!rec || !f || rec.ready) return;
  rec.ready = true;
  clearTimeout(rec.readyTimer);
  rec.root.className = frameClasses(f, rec);
}

function loadFrame(f, rec) {
  rec.ready = false;
  rec.replayed = false;
  rec.src = srcFor(f);
  rec.stepsKey = JSON.stringify(f.steps ?? []);
  state.locations.delete(f.id);
  rec.iframe.src = rec.src;
  clearTimeout(rec.readyTimer);
  rec.readyTimer = setTimeout(() => markReady(f.id), 8000); // no script (error page): show it anyway
}

export const isMounted = (id) => !!els.get(id)?.iframe;
export const mountedCount = () => { let n = 0; for (const r of els.values()) if (r.iframe) n += 1; return n; };

export function setLive(f, on) {
  const rec = els.get(f.id);
  if (!rec) return;
  if (on && !rec.iframe) {
    rec.iframe = h('iframe', { name: f.id, title: f.name });
    rec.body.insertBefore(rec.iframe, rec.shield);
    loadFrame(f, rec);
  } else if (!on && rec.iframe) {
    dropIframe(rec.iframe);
    rec.iframe = null;
    rec.ready = false;
    clearTimeout(rec.readyTimer);
    state.locations.delete(f.id);
  } else return;
  rec.root.className = frameClasses(f, rec);
}

export function reloadFrame(id) {
  const rec = els.get(id);
  const f = frameById(id);
  if (!rec?.iframe || !f) return;
  loadFrame(f, rec);
  rec.root.className = frameClasses(f, rec);
}

// ---------- rendering ----------
function place(rec, it) {
  if (!state.dragging?.has(it.id)) {
    rec.root.style.left = `${it.x}px`;
    rec.root.style.top = `${it.y}px`;
  }
  rec.root.style.width = `${it.width}px`;
  rec.root.style.height = `${it.height}px`;
  rec.root.style.setProperty('--w', it.width);
}

export function renderFrameLabel(f, rec = els.get(f.id)) {
  if (!rec) return;
  const loc = state.locations.get(f.id);
  const drift = loc && loc !== f.path && state.rec?.frameId !== f.id;
  fill(rec.label,
    state.live === f.id || state.rec?.frameId === f.id ? h('span', { class: 'tag live' }, 'Live') : null,
    // Made while using a frame live: Keep (or a click on the frame) makes it stay.
    f.pending ? h('button', { class: 'keep', onpointerdown: (e) => e.stopPropagation(), onclick: () => emit('keep', f.id) }, 'Keep') : null,
    runningJobs().some((j) => j.frameId === f.id) ? h('span', { class: 'tag agent' }, 'Agent') : null,
    registry.frameBadges.map((b) => b.render(f)),
    h('span', { class: 't' }, f.name),
    drift ? h('span', { class: 'moved' }, `→ ${loc}`) : h('span', { class: 'p' }, f.path),
    f.steps?.length ? h('span', { class: 'tgt', title: f.steps.map((x) => x.label ?? x.do).join(' → ') }, `${f.steps.length} step${f.steps.length === 1 ? '' : 's'}`) : null,
    f.target !== 'main' ? h('span', { class: 'tgt' }, f.target) : null,
  );
}

export function renderFrame(f) {
  let rec = els.get(f.id);
  if (!rec) {
    const still = h('img', { class: 'still', alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
    const shield = h('div', { class: 'shield' });
    const body = h('div', { class: 'body' }, still, shield);
    const label = h('div', { class: 'label' });
    const root = h('div', { 'data-id': f.id }, label, body, h('div', { class: 'outline' }));
    world.append(root);
    rec = { kind: 'frame', root, body, still, shield, iframe: null, label, src: null, ready: false };
    els.set(f.id, rec);
  }
  place(rec, f);
  updateStill(f, rec);
  if (rec.iframe && (rec.src !== srcFor(f) || rec.stepsKey !== JSON.stringify(f.steps ?? []))) loadFrame(f, rec);
  rec.root.className = frameClasses(f, rec);
  if (rec.iframe && rec.iframe.title !== f.name) rec.iframe.title = f.name;
  renderFrameLabel(f, rec);
  for (const d of registry.frameDecorators) d.update(f, rec);
}

export function renderRef(r) {
  let rec = els.get(r.id);
  if (!rec) {
    const img = h('img', { alt: r.caption || 'Reference', draggable: 'false', decoding: 'async' });
    img.addEventListener('load', () => {
      // First load: give the ref its natural aspect ratio. Bookkeeping, not an undo step.
      const cur = refById(r.id);
      if (cur && !cur.sized && img.naturalWidth) {
        const height = Math.round((cur.width * img.naturalHeight) / img.naturalWidth);
        api('PATCH', `/api/items/${r.id}`, { height, sized: true }, { human: false }).catch(() => {});
      }
    });
    const label = h('div', { class: 'label' });
    const root = h('div', { 'data-id': r.id, class: 'ref' }, label, img, h('div', { class: 'outline' }));
    world.append(root);
    rec = { kind: 'ref', root, img, label, src: null };
    els.set(r.id, rec);
  }
  const src = `/refs/${encodeURIComponent(r.file)}`;
  if (rec.src !== src) { rec.src = src; rec.img.src = src; }
  place(rec, r);
  refreshClasses(r.id);
  fill(rec.label, r.source ? h('span', { class: 'src' }, r.source) : null, h('span', { class: 't' }, r.caption || 'Reference'));
}

// Move an element during a drag without touching the board.
export function placeAt(id, x, y) {
  const rec = els.get(id);
  if (!rec) return;
  rec.root.style.left = `${x}px`;
  rec.root.style.top = `${y}px`;
}

function removeEl(id) {
  const rec = els.get(id);
  if (!rec) return;
  clearTimeout(rec.readyTimer);
  if (rec.iframe) { dropIframe(rec.iframe); rec.iframe = null; }
  rec.root.remove();
  els.delete(id);
}

// One label per lane (a row of references or variants), left of the row, always readable.
export function renderLanes() {
  const lanes = new Map();
  for (const it of [...state.board.refs, ...state.board.frames]) {
    if (!it.lane) continue;
    if (!lanes.has(it.lane)) lanes.set(it.lane, []);
    lanes.get(it.lane).push(it);
  }
  for (const [id, rec] of els) if (rec.kind === 'lane' && !lanes.has(id.slice(5))) removeEl(id);
  for (const [key, items] of lanes) {
    const id = `lane:${key}`;
    let rec = els.get(id);
    if (!rec) {
      rec = { kind: 'lane', root: h('div', { class: 'lane-label' }) };
      world.append(rec.root);
      els.set(id, rec);
    }
    const first = items.reduce((a, b) => (b.x < a.x ? b : a));
    const row = key.split(':').slice(2).join(':');
    const source = items.find((i) => i.source)?.source;
    rec.root.style.left = `${first.x}px`;
    rec.root.style.top = `${first.y}px`;
    fill(rec.root,
      source && source !== row ? h('span', { class: 'src' }, source) : null,
      h('b', {}, row || (items.every((i) => 'path' in i) ? 'Variants' : 'References')),
      h('span', {}, `${items.length}`));
  }
}

function renderAll() {
  const alive = new Set();
  for (const f of state.board.frames) { renderFrame(f); alive.add(f.id); }
  for (const r of state.board.refs) { renderRef(r); alive.add(r.id); }
  for (const [id, rec] of els) if ((rec.kind === 'frame' || rec.kind === 'ref') && !alive.has(id)) removeEl(id);
  renderLanes();
  $('#empty').hidden = state.board.frames.length + state.board.refs.length > 0;
}

on('snapshot', renderAll);
on('ops', (ch) => {
  let lanes = false;
  for (const kind of ['frames', 'refs']) {
    const b = ch.kind(kind);
    if (!b) continue;
    for (const id of b.removed.keys()) removeEl(id);
    for (const id of [...b.added, ...b.updated.keys()]) {
      const it = kind === 'frames' ? frameById(id) : refById(id);
      if (it) (kind === 'frames' ? renderFrame : renderRef)(it);
    }
    if (b.added.size || b.removed.size || [...b.updated.values()].some((f) => f.has('x') || f.has('y') || f.has('lane'))) lanes = true;
  }
  if (lanes) renderLanes();
  if (ch.structural('frames') || ch.structural('refs')) $('#empty').hidden = state.board.frames.length + state.board.refs.length > 0;
  // Agent tag: only frames whose job started or stopped.
  const jobs = ch.kind('jobs');
  if (jobs) {
    const ids = new Set();
    for (const id of jobs.added) ids.add(state.board.jobs.find((j) => j.id === id)?.frameId);
    for (const [id, fields] of jobs.updated) if (fields.has('status')) ids.add(state.board.jobs.find((j) => j.id === id)?.frameId);
    for (const j of jobs.removed.values()) ids.add(j.frameId);
    for (const id of ids) { const f = id && frameById(id); if (f) renderFrameLabel(f); }
  }
});
on('snap', (id) => { const f = frameById(id); if (f) updateStill(f); });
on('select', ({ prev, next }) => { for (const id of new Set([...prev, ...next])) { refreshClasses(id); postMode(id); } });
on('locations', (id) => { const f = frameById(id); if (f) renderFrameLabel(f); });
const relabel = (ids) => { for (const id of ids) { const f = id && frameById(id); if (f) { refreshClasses(id); renderFrameLabel(f); postMode(id); } } };
on('live', ({ prev, next }) => relabel([prev, next]));
on('rec', ({ prev, next }) => relabel([prev, next]));
on('tool', () => { for (const [id, rec] of els) if (rec.kind === 'frame') refreshClasses(id); postModes(); });
on('targets', ({ prev }) => {
  // A target that just came up: reload its frames.
  for (const [k, t] of Object.entries(state.targets)) {
    if (t.up && prev[k]?.up === false) for (const f of state.board.frames) if (f.target === k) reloadFrame(f.id);
  }
});

export function setHover(id) {
  if (state.hover === id) return;
  const prev = state.hover;
  state.hover = id;
  for (const x of [prev, id]) {
    const rec = x && els.get(x);
    if (rec?.root) rec.root.classList.toggle('hover', x === id);
  }
}

export function frameIdForSource(source) {
  for (const [id, rec] of els) if (rec.kind === 'frame' && rec.iframe?.contentWindow === source) return id;
  return null;
}
