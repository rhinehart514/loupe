// Loupe canvas. Vanilla, no build. The board comes from the server over SSE; every
// mutation goes through the JSON API, so agents (MCP) and you edit the same board live.

const $ = (s, el = document) => el.querySelector(s);
const SNAP = 8;
const VIEWPORTS = {
  Desktop: [1440, 900],
  Laptop: [1280, 800],
  Tablet: [834, 1112],
  Mobile: [390, 844],
};

// ---------- tiny DOM helper ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));

const ICON = {
  move: '<path d="M5 3.5 18.5 9.6l-5.9 1.7-2 5.7z"/>',
  hand: '<path d="M8 11V5.5a1.5 1.5 0 0 1 3 0V10m0-.5V4a1.5 1.5 0 0 1 3 0v6m0-4.5a1.5 1.5 0 0 1 3 0V13a6 6 0 0 1-6 6h-.6a6 6 0 0 1-4.6-2.2L3.6 14a1.5 1.5 0 0 1 2.3-1.9L8 14"/>',
  interact: '<path d="M9 9l10.5 3.8-4.6 1.7-1.7 4.6z"/><path d="M5 5.5 3.5 4M9 3V1.2M5 9H3"/>',
  comment: '<path d="M4 18.5V7.5a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H8z"/>',
  record: '<circle cx="11" cy="11" r="7.5"/><circle cx="11" cy="11" r="3" fill="currentColor" stroke="none"/>',
  frame: '<path d="M6 2.5v17M16 2.5v17M2.5 6h17M2.5 16h17"/>',
  desktop: '<rect x="1.5" y="2.5" width="11" height="7.5" rx="1"/><path d="M5 12.5h4"/>',
  mobile: '<rect x="4" y="1.5" width="6" height="11" rx="1.2"/>',
  image: '<rect x="1.5" y="2" width="11" height="10" rx="1.2"/><circle cx="5" cy="5.5" r="1"/><path d="m2 11 3.5-3.5 2.5 2.5 1.5-1.5 3 3"/>',
  caret: '<path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  open: '<path d="M6 3H3v8h8V8M8 2.5h3.5V6M11.5 2.5 6.5 7.5"/>',
  reload: '<path d="M11.5 7A4.5 4.5 0 1 1 10 3.6M11.5 1.5v3h-3"/>',
  camera: '<path d="M2 4.5h2.5l1-1.5h3l1 1.5H12v7H2z"/><circle cx="7" cy="7.8" r="2"/>',
  plus: '<path d="M7 2.5v9M2.5 7h9"/>',
  arrow: '<path d="M2 7h10M8.5 3.5 12 7l-3.5 3.5"/>',
  play: '<path d="M4 2.5v9l7.5-4.5z" fill="currentColor" stroke="none"/>',
  spark: '<path d="M7 1.5v3M7 9.5v3M1.5 7h3M9.5 7h3M3.2 3.2l1.6 1.6M9.2 9.2l1.6 1.6M3.2 10.8l1.6-1.6M9.2 4.8l1.6-1.6"/>',
  mobbin: '<rect x="2" y="1.5" width="10" height="11" rx="2"/><path d="M4.5 4.5h5M4.5 7h5M4.5 9.5h3"/>',
  blocks: '<rect x="1.5" y="1.5" width="4.5" height="4.5" rx="1"/><rect x="8" y="1.5" width="4.5" height="4.5" rx="1"/><rect x="1.5" y="8" width="4.5" height="4.5" rx="1"/><rect x="8" y="8" width="4.5" height="4.5" rx="1"/>',
};
const icon = (name, size = 14, vb = 14) => h('span', { html: `<svg viewBox="0 0 ${vb} ${vb}" width="${size}" height="${size}" aria-hidden="true">${ICON[name]}</svg>` }).firstChild;

// ---------- API ----------
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? `${method} ${path} failed`);
  return out;
}

// ---------- state ----------
const state = {
  project: 'Loupe',
  board: { frames: [], edges: [], comments: [], refs: [], targets: {} },
  targets: {},
  view: { x: 120, y: 120, z: 0.25 },
  tool: 'move',
  sel: null,
  hover: null,
  live: null,
  rec: null, // { frameId, lastAction, steps }
  locations: new Map(),
  tab: 'layers',
  showResolved: false,
  collapsed: new Set(),
  pop: null, // { el, wx, wy }
  dragging: null,
  loaded: false,
  snaps: {},
};

const canvas = $('#canvas');
const world = $('#world');
const edgesSvg = $('#edges');
const overlay = $('#overlay');
const els = new Map(); // id -> element record

const frameById = (id) => state.board.frames.find((f) => f.id === id);
const refById = (id) => state.board.refs.find((r) => r.id === id);
const edgeById = (id) => state.board.edges.find((e) => e.id === id);
const kindOf = (id) => (frameById(id) ? 'frame' : refById(id) ? 'ref' : edgeById(id) ? 'edge' : null);
const itemById = (id) => frameById(id) ?? refById(id);
const srcFor = (f) => {
  const t = state.targets[f.target];
  return t ? t.proxy + (f.path.startsWith('/') ? f.path : `/${f.path}`) : 'about:blank';
};
const snap = (n) => Math.round(n / SNAP) * SNAP;

function nameFromPath(p) {
  const clean = p.split(/[?#]/)[0].replace(/^\/|\/$/g, '');
  if (!clean) return 'Home';
  const s = clean.split('/').join(' / ').replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------- view ----------
function applyView() {
  const { x, y, z } = state.view;
  world.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  world.style.setProperty('--z', z);
  world.dataset.far = String(z < 0.3);
  let g = 24 * z;
  while (g < 12) g *= 2;
  while (g > 48) g /= 2;
  canvas.style.setProperty('--grid', `${g}px`);
  canvas.style.setProperty('--gx', `${x % g}px`);
  canvas.style.setProperty('--gy', `${y % g}px`);
  renderEdges();
  placePop();
  scheduleLOD();
  const zl = $('.zoom');
  if (zl) zl.textContent = `${Math.round(z * 100)}%`;
  saveView();
}

let saveTimer;
function saveView() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(`loupe:view:${state.project}`, JSON.stringify(state.view)); } catch { /* private mode */ }
  }, 200);
}

const toWorld = (sx, sy) => ({ x: (sx - state.view.x) / state.view.z, y: (sy - state.view.y) / state.view.z });
const toScreen = (wx, wy) => ({ x: wx * state.view.z + state.view.x, y: wy * state.view.z + state.view.y });

function zoomAt(sx, sy, factor) {
  const z = Math.min(4, Math.max(0.02, state.view.z * factor));
  const w = toWorld(sx, sy);
  state.view = { x: sx - w.x * z, y: sy - w.y * z, z };
  applyView();
}

let anim;
function animateTo(target, ms = 240) {
  cancelAnimationFrame(anim);
  const from = { ...state.view };
  const t0 = performance.now();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const step = (t) => {
    const k = reduce ? 1 : Math.min(1, (t - t0) / ms);
    const e = 1 - (1 - k) ** 3;
    state.view = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, z: from.z + (target.z - from.z) * e };
    applyView();
    if (k < 1) anim = requestAnimationFrame(step);
  };
  anim = requestAnimationFrame(step);
}

function fitTo(items, pad = 80, maxZ = 1) {
  if (!items.length) return;
  const minX = Math.min(...items.map((i) => i.x));
  const minY = Math.min(...items.map((i) => i.y)) - 40;
  const maxX = Math.max(...items.map((i) => i.x + i.width));
  const maxY = Math.max(...items.map((i) => i.y + i.height));
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight - 64;
  const z = Math.min(maxZ, (cw - pad * 2) / (maxX - minX), (ch - pad * 2) / (maxY - minY));
  return { z, x: (cw - (maxX - minX) * z) / 2 - minX * z, y: (ch - (maxY - minY) * z) / 2 - minY * z };
}
const fitAll = () => {
  const v = fitTo([...state.board.frames, ...state.board.refs]);
  if (v) animateTo(v);
};
const zoomToItem = (id) => {
  const it = itemById(id);
  if (it) animateTo(fitTo([it], 64, 1));
};

// ---------- SSE ----------
function connect() {
  const es = new EventSource('/events');
  es.addEventListener('snap', (e) => {
    const { id, v } = JSON.parse(e.data);
    state.snaps[id] = v;
    const f = frameById(id);
    if (f) renderFrame(f);
  });
  es.onmessage = (e) => {
    const data = JSON.parse(e.data);
    const wasUp = Object.fromEntries(Object.entries(state.targets).map(([k, t]) => [k, t.up]));
    state.project = data.project;
    state.board = data.board;
    state.targets = data.targets;
    state.snaps = { ...state.snaps, ...(data.snaps ?? {}) };
    if (state.sel && !kindOf(state.sel) && !state.board.comments.some((c) => c.id === state.sel)) state.sel = null;
    if (state.live && !frameById(state.live)) state.live = null;
    if (!state.loaded) {
      state.loaded = true;
      document.title = `${data.project} — Loupe`;
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(`loupe:view:${data.project}`)); } catch { /* none */ }
      if (saved?.z) { state.view = saved; applyView(); } else requestAnimationFrame(fitAll);
    }
    render();
    // A target that just came up: reload its frames.
    for (const [k, t] of Object.entries(state.targets)) {
      if (t.up && wasUp[k] === false) for (const f of state.board.frames) if (f.target === k) reloadFrame(f.id);
    }
  };
}

// ---------- world rendering ----------
// Level of detail: a frame runs live (an iframe of the real app) only when it's on screen,
// big enough to read and within the live budget. Everything else is a cached still that
// the server refreshes when code changes. Cost stays flat however big the board gets.
const LIVE_MAX = 6;
const LIVE_MIN_PX = 300;

const hashKey = (f) => {
  const str = JSON.stringify([f.target, f.path, f.width, f.height, f.steps ?? []]);
  let x = 5381;
  for (let i = 0; i < str.length; i += 1) x = ((x << 5) + x + str.charCodeAt(i)) | 0;
  return (x >>> 0).toString(36);
};
const stillUrl = (f) => `/api/snap/${f.id}?v=${state.snaps[f.id] ?? 0}&k=${hashKey(f)}`;
const isPinned = (id) => state.sel === id || state.live === id || state.rec?.frameId === id;

function frameClasses(f, rec) {
  const interactive = state.tool === 'interact' || state.tool === 'comment' || state.live === f.id || state.rec?.frameId === f.id;
  const live = rec?.iframe && rec.ready && interactive;
  return ['frame', live && 'live', rec?.ready && 'ready', rec?.iframe && !rec.ready && 'loading', state.sel === f.id && 'sel', state.hover === f.id && 'hover', state.rec?.frameId === f.id && 'recording'].filter(Boolean).join(' ');
}

function frameMode(id) {
  if (state.rec?.frameId === id) return 'record';
  if (state.tool === 'comment') return 'pick';
  return 'idle';
}

function postTo(id, msg) {
  const rec = els.get(id);
  const f = frameById(id);
  const t = f && state.targets[f.target];
  if (!rec?.iframe?.contentWindow || !t) return;
  rec.iframe.contentWindow.postMessage({ loupe: true, ...msg }, t.proxy);
}
const postMode = (id) => postTo(id, { type: 'mode', mode: frameMode(id) });
const postModes = () => state.board.frames.forEach((f) => postMode(f.id));

function markReady(id) {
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

function setLive(f, on) {
  const rec = els.get(f.id);
  if (!rec) return;
  if (on && !rec.iframe) {
    rec.iframe = h('iframe', { name: f.id, title: f.name });
    rec.body.insertBefore(rec.iframe, rec.shield);
    loadFrame(f, rec);
  } else if (!on && rec.iframe) {
    rec.iframe.remove();
    rec.iframe = null;
    rec.ready = false;
    clearTimeout(rec.readyTimer);
    state.locations.delete(f.id);
  } else return;
  rec.root.className = frameClasses(f, rec);
}

function reloadFrame(id) {
  const rec = els.get(id);
  const f = frameById(id);
  if (!rec?.iframe || !f) return;
  loadFrame(f, rec);
  rec.root.className = frameClasses(f, rec);
}

let lodTimer;
let lastInterest = '';
function scheduleLOD(ms = 120) {
  clearTimeout(lodTimer);
  lodTimer = setTimeout(updateLOD, ms);
}
function updateLOD() {
  const z = state.view.z;
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const minPx = state.tool === 'comment' || state.tool === 'interact' ? 200 : LIVE_MIN_PX;
  const want = [];
  const visible = [];
  for (const f of state.board.frames) {
    const a = toScreen(f.x, f.y);
    const w = f.width * z;
    const hh = f.height * z;
    const vis = a.x < W + 80 && a.x + w > -80 && a.y < H + 80 && a.y + hh > -80;
    if (vis) visible.push(f.id);
    if (isPinned(f.id) || (vis && w >= minPx)) want.push({ f, d: isPinned(f.id) ? -1 : Math.hypot(a.x + w / 2 - W / 2, a.y + hh / 2 - H / 2) });
  }
  want.sort((p, q) => p.d - q.d);
  const live = new Set(want.slice(0, LIVE_MAX).map((x) => x.f.id));
  for (const f of state.board.frames) setLive(f, live.has(f.id));
  const interest = visible.filter((id) => !live.has(id)).sort().join(',');
  if (interest !== lastInterest) {
    lastInterest = interest;
    api('POST', '/api/interest', { ids: interest ? interest.split(',') : [] }).catch(() => {});
  }
  const n = live.size;
  const el = $('#perf');
  if (el) el.textContent = `${n} live · ${state.board.frames.length - n} still`;
}

function renderFrame(f) {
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
  const { root, label } = rec;
  if (state.dragging?.id !== f.id) {
    root.style.left = `${f.x}px`;
    root.style.top = `${f.y}px`;
  }
  root.style.width = `${f.width}px`;
  root.style.height = `${f.height}px`;
  root.style.setProperty('--w', f.width);
  const su = stillUrl(f);
  if (rec.stillUrl !== su) { rec.stillUrl = su; rec.still.src = su; }
  if (rec.iframe && (rec.src !== srcFor(f) || rec.stepsKey !== JSON.stringify(f.steps ?? []))) loadFrame(f, rec);
  root.className = frameClasses(f, rec);

  const loc = state.locations.get(f.id);
  const drift = loc && loc !== f.path && state.rec?.frameId !== f.id;
  fill(label,
    state.rec?.frameId === f.id ? h('span', { class: 'tag' }, 'REC') : state.live === f.id ? h('span', { class: 'tag live' }, 'Live') : null,
    runningJobs().some((j) => j.frameId === f.id) ? h('span', { class: 'tag agent' }, 'Agent') : null,
    h('span', { class: 't' }, f.name),
    drift ? h('span', { class: 'moved' }, `→ ${loc}`) : h('span', { class: 'p' }, f.path),
    f.steps?.length ? h('span', { class: 'tgt', title: f.steps.map((x) => x.label ?? x.do).join(' → ') }, `${f.steps.length} step${f.steps.length === 1 ? '' : 's'}`) : null,
    f.target !== 'main' ? h('span', { class: 'tgt' }, f.target) : null,
  );
}

function renderRef(r) {
  let rec = els.get(r.id);
  if (!rec) {
    const img = h('img', { alt: r.caption || 'Reference', draggable: 'false' });
    img.addEventListener('load', () => {
      // First load: give the ref its natural aspect ratio.
      const cur = refById(r.id);
      if (cur && !cur.sized && img.naturalWidth) {
        const height = Math.round((cur.width * img.naturalHeight) / img.naturalWidth);
        api('PATCH', `/api/items/${r.id}`, { height, sized: true }).catch(() => {});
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
  if (state.dragging?.id !== r.id) {
    rec.root.style.left = `${r.x}px`;
    rec.root.style.top = `${r.y}px`;
  }
  rec.root.style.width = `${r.width}px`;
  rec.root.style.height = `${r.height}px`;
  rec.root.style.setProperty('--w', r.width);
  rec.root.className = ['ref', state.sel === r.id && 'sel', state.hover === r.id && 'hover'].filter(Boolean).join(' ');
  fill(rec.label, r.source ? h('span', { class: 'src' }, r.source) : null, h('span', { class: 't' }, r.caption || 'Reference'));
}

function edgeGeometry(e) {
  const a = frameById(e.from);
  const b = frameById(e.to);
  if (!a || !b) return null;
  const z = state.view.z;
  const s = 6 / z;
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
  const down = y2 > y1;
  const end = down ? y2 - s * 1.4 : y2 - s * 1.4;
  return {
    d: `M${x1} ${y1} C${x1} ${y1 + c} ${x2} ${end - c} ${x2} ${end}`,
    head: `M${x2} ${y2} L${x2 - s} ${y2 - s * 1.6} L${x2 + s} ${y2 - s * 1.6} Z`,
    mid: { x: (x1 + x2) / 2, y: (y1 + c + end - c) / 2 },
  };
}

function renderEdges() {
  const ns = 'http://www.w3.org/2000/svg';
  edgesSvg.replaceChildren();
  for (const e of state.board.edges) {
    const g = edgeGeometry(e);
    const labelRec = els.get(e.id);
    if (!g) { labelRec?.root.remove(); continue; }
    const grp = document.createElementNS(ns, 'g');
    if (state.sel === e.id) grp.setAttribute('class', 'sel');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', g.d);
    const head = document.createElementNS(ns, 'path');
    head.setAttribute('d', g.head);
    head.setAttribute('class', 'head');
    grp.append(p, head);
    edgesSvg.append(grp);
    if (e.label) {
      let rec = labelRec;
      if (!rec) {
        const root = h('button', { class: 'edge-label', 'data-id': e.id });
        world.append(root);
        rec = { kind: 'edge', root };
        els.set(e.id, rec);
      }
      rec.root.textContent = e.label;
      rec.root.title = e.label;
      rec.root.style.left = `${g.mid.x}px`;
      rec.root.style.top = `${g.mid.y}px`;
      rec.root.classList.toggle('sel', state.sel === e.id);
    } else if (labelRec) {
      labelRec.root.remove();
      els.delete(e.id);
    }
  }
}

function visibleComments() {
  return state.board.comments.filter((c) => state.showResolved || c.status === 'open');
}

function renderPins() {
  world.querySelectorAll('.pin').forEach((p) => p.remove());
  const open = state.board.comments.filter((c) => c.status === 'open');
  for (const c of visibleComments()) {
    const f = frameById(c.frameId);
    if (!f) continue;
    const n = open.indexOf(c) + 1;
    const pin = h('button', {
      class: `pin ${c.author === 'agent' ? 'agent' : ''} ${c.status === 'resolved' ? 'resolved' : ''}`,
      'data-comment': c.id,
      title: c.text,
      style: `left:${f.x + c.dx}px;top:${f.y + c.dy}px`,
    }, n > 0 ? String(n) : '✓');
    world.append(pin);
  }
}

// One label per lane (a row of references or variants), left of the row, always readable.
function renderLanes(alive) {
  const lanes = new Map();
  for (const it of [...state.board.refs, ...state.board.frames]) {
    if (!it.lane) continue;
    if (!lanes.has(it.lane)) lanes.set(it.lane, []);
    lanes.get(it.lane).push(it);
  }
  for (const [key, items] of lanes) {
    const id = `lane:${key}`;
    alive.add(id);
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

function renderWorld() {
  const alive = new Set();
  for (const f of state.board.frames) { renderFrame(f); alive.add(f.id); }
  for (const r of state.board.refs) { renderRef(r); alive.add(r.id); }
  for (const e of state.board.edges) alive.add(e.id);
  renderLanes(alive);
  for (const [id, rec] of els) if (!alive.has(id)) { rec.root.remove(); els.delete(id); }
  renderEdges();
  renderPins();
  $('#empty').hidden = state.board.frames.length + state.board.refs.length > 0;
}

// ---------- panels ----------
function groups() {
  const map = new Map();
  const add = (g, item) => { if (!map.has(g)) map.set(g, []); map.get(g).push(item); };
  for (const f of state.board.frames) add(f.group ?? 'Unsorted', f);
  for (const r of state.board.refs) add(r.group ?? 'References', r);
  for (const list of map.values()) list.sort((a, b) => a.y - b.y || a.x - b.x);
  return map;
}

function renderLayers() {
  const open = state.board.comments.filter((c) => c.status === 'open');
  const host = $('#layers');
  const top = host.scrollTop;
  host.replaceChildren(...[...groups()].map(([name, items]) => {
    const collapsed = state.collapsed.has(name);
    return h('div', { class: 'group', 'data-collapsed': String(collapsed) },
      h('button', {
        class: 'group-head',
        'aria-expanded': String(!collapsed),
        onclick: () => { collapsed ? state.collapsed.delete(name) : state.collapsed.add(name); renderLayers(); },
      }, h('span', { class: 'caret', html: `<svg viewBox="0 0 16 16" width="16" height="16">${ICON.caret}</svg>` }), h('span', {}, name), h('span', { class: 'n' }, String(items.length))),
      h('div', { class: 'rows' }, items.map((it) => {
        const isFrame = 'path' in it;
        const n = isFrame ? open.filter((c) => c.frameId === it.id).length : 0;
        return h('button', {
          class: 'row',
          'aria-selected': String(state.sel === it.id),
          onclick: () => { select(it.id); zoomToItem(it.id); },
          onmouseenter: () => setHover(it.id),
          onmouseleave: () => setHover(null),
        }, icon(isFrame ? (it.width < 600 ? 'mobile' : 'desktop') : 'image'), h('span', { class: 'name' }, isFrame ? it.name : it.caption || 'Reference'), n ? h('span', { class: 'badge' }, String(n)) : null);
      })),
    );
  }));
  host.scrollTop = top;
}

function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function renderComments() {
  const open = state.board.comments.filter((c) => c.status === 'open');
  $('#comment-count').textContent = open.length ? String(open.length) : '';
  const list = visibleComments().slice().reverse();
  $('#comments').replaceChildren(
    h('div', { class: 'filter' },
      h('span', {}, `${open.length} open`),
      h('button', { class: 'link', onclick: () => { state.showResolved = !state.showResolved; render(); } }, state.showResolved ? 'Hide resolved' : 'Show resolved')),
    h('div', { class: 'clist' }, list.length ? list.map((c) => {
      const f = frameById(c.frameId);
      return h('button', { class: `citem ${c.status}`, onclick: () => { zoomToItem(c.frameId); setTimeout(() => openThread(c.id), 260); } },
        h('div', { class: 'meta' }, h('b', {}, c.author === 'agent' ? 'Agent' : 'You'), h('span', {}, f?.name ?? 'Deleted frame'), h('span', {}, ago(c.createdAt)), c.replies.length ? h('span', {}, `${c.replies.length} repl${c.replies.length === 1 ? 'y' : 'ies'}`) : null),
        h('p', {}, c.text));
    }) : h('p', { class: 'hint', style: 'padding:8px' }, 'Press C, then click anything inside a frame to leave a note on that exact element. Agents read them over MCP.')),
  );
}

const openJobs = new Set();
function renderAgents() {
  const jobs = state.board.jobs ?? [];
  const running = runningJobs().length;
  $('#agent-count').textContent = running ? String(running) : '';
  $('#agents').replaceChildren(jobs.length ? h('div', { class: 'jlist' }, jobs.map((j) => {
    const f = j.frameId && frameById(j.frameId);
    const open = openJobs.has(j.id) || j.status === 'running';
    const last = j.activity?.[j.activity.length - 1];
    return h('div', { class: `job ${j.status}` },
      h('button', { class: 'jhead', onclick: () => { openJobs.has(j.id) ? openJobs.delete(j.id) : openJobs.add(j.id); renderAgents(); if (f) zoomToItem(f.id); } },
        h('span', { class: 'jdot' }),
        h('span', { class: 'jtitle' }, j.title),
        h('span', { class: 'jmeta' }, j.status === 'running' ? ago(j.startedAt) : j.status)),
      f ? h('div', { class: 'jframe' }, f.name) : null,
      open && j.activity?.length ? h('ol', { class: 'jlog' }, (j.status === 'running' ? j.activity.slice(-5) : j.activity).map((a) => h('li', { class: a.startsWith('→') ? 'tool' : '' }, a))) : (!open && last ? h('div', { class: 'jlast' }, last) : null),
      open && j.result ? h('p', { class: 'jresult' }, j.result) : null,
      j.error ? h('p', { class: 'jerror' }, j.error) : null,
      j.status === 'running' ? h('button', { class: 'link', onclick: () => api('POST', `/api/jobs/${j.id}/cancel`) }, 'Cancel') : null);
  })) : h('p', { class: 'hint', style: 'padding:12px' }, 'Agents you start from a frame show up here: Mobbin flows, 21st.dev components, fixes and asks.'));
}

let lastJobStatus = new Map();
function notifyJobs() {
  for (const j of state.board.jobs ?? []) {
    const prev = lastJobStatus.get(j.id);
    if (prev === 'running' && j.status !== 'running') toast(`${j.title}: ${j.status === 'done' ? 'done' : j.status}`);
  }
  lastJobStatus = new Map((state.board.jobs ?? []).map((j) => [j.id, j.status]));
}

function renderTargets() {
  $('#project').textContent = state.project;
  $('#targets').replaceChildren(...Object.entries(state.targets).map(([name, t]) =>
    h('div', { class: 'target', 'data-up': String(!!t.up), title: t.up ? 'Connected' : 'Not reachable' },
      h('span', { class: 'dot' }), h('b', {}, name), h('code', {}, t.url.replace(/^https?:\/\//, '')))));
}

// ---------- inspector ----------
function field(label, control) {
  return h('label', { class: 'field' }, h('span', {}, label), control);
}

function input(value, onCommit, { mono = false, type = 'text', prefix } = {}) {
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

const patch = (id, body) => api('PATCH', `/api/items/${id}`, body).catch((e) => toast(e.message));

async function runJob(body) {
  try {
    const job = await api('POST', '/api/jobs', body);
    toast(`Agent started: ${job.title}`);
    return job;
  } catch (e) { toast(e.message); return null; }
}
const runningJobs = () => (state.board.jobs ?? []).filter((j) => j.status === 'running');
const anchorOf = (r) => (r.lane ?? '').split(':')[1] ?? null;

function renderInspector() {
  const host = $('#inspector');
  if (host.contains(document.activeElement) && document.activeElement.matches('input,textarea,select') && host.dataset.for === (state.sel ?? '')) return;
  host.dataset.for = state.sel ?? '';
  const kind = state.sel ? kindOf(state.sel) : null;
  if (kind === 'frame') return host.replaceChildren(...frameInspector(frameById(state.sel)));
  if (kind === 'ref') return host.replaceChildren(...refInspector(refById(state.sel)));
  if (kind === 'edge') return host.replaceChildren(...edgeInspector(edgeById(state.sel)));
  const b = state.board;
  const flows = new Set(b.frames.map((f) => f.group)).size;
  host.replaceChildren(
    h('div', { class: 'section' },
      h('h3', {}, 'Board'),
      h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('b', {}, String(b.frames.length)), h('span', {}, 'Frames')),
        h('div', { class: 'stat' }, h('b', {}, String(flows)), h('span', {}, 'Flows')),
        h('div', { class: 'stat' }, h('b', {}, String(b.comments.filter((c) => c.status === 'open').length)), h('span', {}, 'Notes')))),
    h('div', { class: 'section' },
      h('h3', {}, 'Shortcuts'),
      h('div', { class: 'keys' }, [
        ['Move', 'V'], ['Hand', 'H or Space'], ['Use frames live', 'I'], ['Comment', 'C'], ['Record a flow', 'R'], ['New frame', 'F'],
        ['Capture state while recording', '⌘S'], ['Play flow', 'P'], ['Variant of selection', '⌘D'], ['Zoom to fit', '⇧1'], ['Zoom to selection', '⇧2'], ['Live in one frame', 'Double-click'],
      ].map(([k, v]) => h('div', {}, h('span', {}, k), h('kbd', {}, v))))),
    h('div', { class: 'section' },
      h('h3', {}, 'Agents'),
      h('p', { class: 'hint' }, 'Agents use the loupe MCP to lay out flows, add Mobbin and 21st.dev references next to them, read your notes and screenshot frames. The board is .loupe/board.json in your repo.')),
  );
}

function frameInspector(f) {
  const loc = state.locations.get(f.id);
  const drift = loc && loc !== f.path && state.rec?.frameId !== f.id;
  const preset = Object.entries(VIEWPORTS).find(([, [w, hh]]) => w === f.width && hh === f.height)?.[0];
  const outs = state.board.edges.filter((e) => e.from === f.id);
  const ins = state.board.edges.filter((e) => e.to === f.id);
  const groupsList = [...new Set(state.board.frames.map((x) => x.group))];
  const dl = h('datalist', { id: 'groups' }, groupsList.map((g) => h('option', { value: g })));
  const groupInput = input(f.group, (v) => patch(f.id, { group: v || 'Unsorted' }));
  groupInput.setAttribute('list', 'groups');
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

  return [
    h('div', { class: 'section' },
      h('h3', {}, 'Frame', h('span', { class: 'aside' }, f.id)),
      field('Name', input(f.name, (v) => patch(f.id, { name: v || nameFromPath(f.path) }))),
      field('Flow', h('div', {}, groupInput, dl))),
    h('div', { class: 'section' },
      h('h3', {}, 'Source'),
      field('Target', h('select', { class: 'input', onchange: (e) => patch(f.id, { target: e.target.value }) },
        Object.keys(state.targets).map((t) => h('option', { value: t, selected: t === f.target }, t)))),
      field('Path', input(f.path, (v) => patch(f.id, { path: v.startsWith('/') ? v : `/${v}` }), { mono: true })),
      drift ? h('div', { class: 'drift' }, h('code', {}, loc),
        h('button', { class: 'link', onclick: () => patch(f.id, { path: loc, name: f.name === nameFromPath(f.path) ? nameFromPath(loc) : f.name }) }, 'Keep'),
        h('button', { class: 'link', onclick: () => reloadFrame(f.id) }, 'Reset')) : null,
      h('div', { class: 'btns' },
        h('button', { class: 'btn', onclick: () => reloadFrame(f.id) }, icon('reload'), 'Reload'),
        h('button', { class: 'btn', onclick: () => window.open(state.targets[f.target]?.url.replace(/\/$/, '') + f.path, '_blank') }, icon('open'), 'Open'),
        h('button', { class: 'btn', onclick: () => window.open(`/api/shot/${f.id}`, '_blank') }, icon('camera'), 'Shot'))),
    h('div', { class: 'section' },
      h('h3', {}, 'Size'),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Viewport' }, Object.entries(VIEWPORTS).map(([name, [w, hh]]) =>
        h('button', { 'aria-pressed': String(preset === name), onclick: () => patch(f.id, { width: w, height: hh }) }, name))),
      h('div', { class: 'pair' },
        input(f.width, (v) => patch(f.id, { width: Math.max(240, Number(v) || f.width) }), { type: 'number', prefix: 'W' }),
        input(f.height, (v) => patch(f.id, { height: Math.max(240, Number(v) || f.height) }), { type: 'number', prefix: 'H' })),
      h('div', { class: 'pair' },
        input(Math.round(f.x), (v) => patch(f.id, { x: snap(Number(v) || 0) }), { type: 'number', prefix: 'X' }),
        input(Math.round(f.y), (v) => patch(f.id, { y: snap(Number(v) || 0) }), { type: 'number', prefix: 'Y' }))),
    h('div', { class: 'section' },
      h('h3', {}, 'Flow', h('span', { class: 'aside' }, `${ins.length} in · ${outs.length} out`)),
      ins.length || outs.length ? h('div', { class: 'edgelist' }, ins.map((e) => edgeRow(e, 'in')), outs.map((e) => edgeRow(e, 'out'))) : h('p', { class: 'hint' }, 'Record from here: click through the live app and each new screen lands to the right, linked by what you clicked.'),
      h('div', { class: 'btns' },
        h('button', { class: `btn ${recording ? 'primary' : 'rec'}`, style: recording ? 'background:var(--record)' : '', onclick: () => (recording ? stopRecording() : startRecording(f.id)) }, icon('record', 14, 22), recording ? 'Stop' : 'Record flow'),
        recording ? h('button', { class: 'btn', onclick: captureState, title: '⌘S' }, icon('camera'), 'Capture state') : null,
        ins.length || outs.length ? h('button', { class: 'btn', onclick: () => playFlow(f.id), title: 'P' }, icon('play'), 'Play flow') : null,
        h('button', { class: 'btn', onclick: () => addVariant(f.id) }, icon('plus'), 'Variant')),
      f.steps?.length ? h('div', { class: 'steps' }, h('span', { class: 'hint' }, 'Reached by'), h('ol', {}, f.steps.map((st) => h('li', {}, st.label ?? `${st.do}${st.selector ? ` ${st.selector}` : ''}${st.text ? ` “${st.text}”` : ''}`)))) : null),
    h('div', { class: 'section' },
      h('h3', {}, 'References', h('span', { class: 'aside' }, 'agent')),
      h('div', { class: 'refbtns' },
        h('button', { class: 'btn', onclick: () => runJob({ kind: 'mobbin-flows', frameId: f.id }) }, icon('mobbin'), 'Mobbin flows'),
        h('button', { class: 'btn', onclick: () => runJob({ kind: 'mobbin-screens', frameId: f.id }) }, icon('mobbin'), 'Mobbin screens'),
        h('button', { class: 'btn', onclick: () => runJob({ kind: '21st', frameId: f.id }) }, icon('blocks'), '21st.dev components')),
      h('p', { class: 'hint' }, 'Flows land as one row per app under this flow, in step order.')),
    h('div', { class: 'section' },
      h('h3', {}, 'Ask an agent'),
      (() => {
        const ta = h('textarea', { class: 'input', placeholder: 'e.g. Make the empty state lead with one clear first action', rows: '3' });
        const go = async () => { if (ta.value.trim() && (await runJob({ kind: 'ask', frameId: f.id, text: ta.value }))) ta.value = ''; };
        ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(); });
        return h('div', { class: 'ask' }, ta, h('div', { class: 'row2' }, h('span', { class: 'hint' }, '⌘↩ to run. It can change code.'), h('button', { class: 'btn primary', onclick: go }, icon('spark'), 'Run')));
      })()),
    h('div', { class: 'section' },
      h('h3', {}, 'Note'),
      (() => {
        const ta = h('textarea', { class: 'input', placeholder: 'What this state is for, when it triggers…' });
        ta.value = f.note ?? '';
        ta.addEventListener('keydown', (e) => e.stopPropagation());
        ta.addEventListener('blur', () => { if (ta.value !== (f.note ?? '')) patch(f.id, { note: ta.value }); });
        return ta;
      })()),
    h('div', { class: 'section' },
      h('button', { class: 'btn danger full', onclick: () => removeItem(f.id) }, 'Delete frame')),
  ];
}

function refInspector(r) {
  return [
    h('div', { class: 'section' },
      h('h3', {}, 'Reference', h('span', { class: 'aside' }, r.source || '')),
      field('Caption', input(r.caption, (v) => patch(r.id, { caption: v }))),
      field('Flow', input(r.group, (v) => patch(r.id, { group: v || 'References' }))),
      h('div', { class: 'pair' },
        input(r.width, (v) => {
          const w = Math.max(80, Number(v) || r.width);
          patch(r.id, { width: w, height: Math.round((r.height * w) / r.width) });
        }, { type: 'number', prefix: 'W' }),
        input(r.height, (v) => patch(r.id, { height: Math.max(80, Number(v) || r.height) }), { type: 'number', prefix: 'H' })),
      r.sourceUrl ? h('button', { class: 'btn', onclick: () => window.open(r.sourceUrl, '_blank') }, icon('open'), r.source === 'Mobbin' ? 'Open on Mobbin' : 'Open source') : null),
    r.component?.id ? h('div', { class: 'section' },
      h('h3', {}, 'Component', h('span', { class: 'aside' }, r.component.name ?? '')),
      r.component.install ? h('code', { class: 'install' }, r.component.install.replace(/\?api_key=[^"]*/, '')) : null,
      h('button', { class: 'btn primary full', onclick: () => {
        const frameId = anchorOf(r);
        if (!frameId) return toast('This reference isn’t attached to a frame');
        runJob({ kind: 'use-21st', frameId, refId: r.id });
      } }, icon('spark'), 'Use this in the frame'),
      h('p', { class: 'hint' }, 'An agent fetches the code, rebuilds it in your system and wires it in. The frame updates live.')) : null,
    h('div', { class: 'section' }, h('button', { class: 'btn danger full', onclick: () => removeItem(r.id) }, 'Delete reference')),
  ];
}

function edgeInspector(e) {
  const a = frameById(e.from);
  const b = frameById(e.to);
  return [
    h('div', { class: 'section' },
      h('h3', {}, 'Connection'),
      h('div', { class: 'edgerow' }, h('b', {}, a?.name ?? '?'), icon('arrow', 12), h('b', {}, b?.name ?? '?')),
      field('Action', input(e.label, (v) => patch(e.id, { label: v }))),
      h('p', { class: 'hint' }, 'The action that takes someone from one screen to the next.')),
    h('div', { class: 'section' }, h('button', { class: 'btn danger full', onclick: () => removeItem(e.id) }, 'Delete connection')),
  ];
}

// ---------- toolbar ----------
const TOOLS = [
  ['move', 'Move', 'V', 'move'],
  ['hand', 'Hand', 'H', 'hand'],
  ['interact', 'Use frames live', 'I', 'interact'],
  ['comment', 'Comment', 'C', 'comment'],
];
function renderToolbar() {
  const t = $('#toolbar');
  const btn = (id, label, key, ic, pressed, onclick, cls = '') =>
    h('button', { class: `tool ${cls}`, 'aria-pressed': String(pressed), 'aria-label': label, onclick },
      h('span', { html: `<svg viewBox="0 0 22 22">${ICON[ic]}</svg>` }).firstChild,
      h('span', { class: 'tip' }, label, h('kbd', {}, key)));
  t.replaceChildren(
    ...TOOLS.map(([id, label, key, ic]) => btn(id, label, key, ic, state.tool === id, () => setTool(id))),
    btn('record', state.rec ? 'Stop recording' : 'Record a flow from the selected frame', 'R', 'record', !!state.rec, () => (state.rec ? stopRecording() : startRecording(state.sel)), 'rec'),
    h('span', { class: 'sep' }),
    btn('frame', 'New frame', 'F', 'frame', false, () => addFrame()),
    h('span', { class: 'sep' }),
    h('button', { class: 'zoom', title: 'Zoom to fit (⇧1)', onclick: fitAll }, `${Math.round(state.view.z * 100)}%`),
    h('span', { id: 'perf', class: 'perf', title: 'Frames running live vs shown as cached stills' }),
  );
  updateLOD();
}

// ---------- render ----------
function render() {
  renderWorld();
  renderLayers();
  renderComments();
  renderAgents();
  notifyJobs();
  renderTargets();
  renderInspector();
  renderToolbar();
  canvas.dataset.tool = state.tool;
  scheduleLOD(30);
  if (state.pop?.commentId) {
    if (!state.board.comments.some((c) => c.id === state.pop.commentId)) closePop();
    else openThread(state.pop.commentId, true);
  }
}

function select(id) {
  state.sel = id;
  if (state.live && state.live !== id) state.live = null;
  render();
}
function setHover(id) {
  if (state.hover === id) return;
  const prev = state.hover;
  state.hover = id;
  for (const x of [prev, id]) {
    const rec = x && els.get(x);
    if (rec?.root) rec.root.classList.toggle('hover', x === id);
  }
}
function setTool(tool) {
  if (state.rec && tool !== 'record') stopRecording(true);
  state.tool = tool;
  if (tool !== 'move') state.live = null;
  closePop();
  render();
  postModes();
}

// ---------- actions ----------
async function addFrame() {
  const sel = state.sel && frameById(state.sel);
  const [w, hh] = sel ? [sel.width, sel.height] : VIEWPORTS.Desktop;
  const c = toWorld(canvas.clientWidth / 2, canvas.clientHeight / 2);
  try {
    const { frames: [f] } = await api('POST', '/api/frames', {
      path: sel?.path ?? '/',
      target: sel?.target ?? 'main',
      group: sel?.group,
      width: w,
      height: hh,
      x: snap(c.x - w / 2),
      y: snap(c.y - hh / 2),
    });
    state.sel = f.id;
    setTool('move');
    requestAnimationFrame(() => {
      const path = [...document.querySelectorAll('#inspector .input.mono')][0];
      path?.focus();
      path?.select();
    });
  } catch (e) { toast(e.message); }
}

async function addVariant(id) {
  const f = frameById(id);
  if (!f) return;
  try {
    const { frames: [v] } = await api('POST', '/api/frames', { near: f.id, path: f.path, target: f.target, group: f.group, width: f.width, height: f.height, name: `${f.name} · variant` });
    select(v.id);
    toast('Variant added below. Point it at another target (a worktree) or path.');
  } catch (e) { toast(e.message); }
}

async function removeItem(id) {
  if (state.rec?.frameId === id) stopRecording(true);
  state.sel = null;
  try { await api('DELETE', `/api/items/${id}`); } catch (e) { toast(e.message); }
}

// ---------- recording ----------
// Every click and keystroke is a step. A new URL makes a new frame; S captures a state that
// has no URL (an open menu, a modal, a half-filled form) as a frame that replays its steps.
function startRecording(id) {
  const f = id && frameById(id);
  if (!f) { toast('Select a frame to record from'); return; }
  state.tool = 'move';
  state.live = null;
  state.rec = { frameId: id, actions: [], lastAction: null, steps: 0, busy: false };
  state.sel = id;
  render();
  postModes();
  toast('Recording. Click through the app. New pages become frames; ⌘S captures a state.', true);
}

function stopRecording(silent = false) {
  const rec = state.rec;
  state.rec = null;
  render();
  postModes();
  if (!silent && rec) toast(rec.steps ? `Recorded ${rec.steps} step${rec.steps === 1 ? '' : 's'}` : 'Stopped recording');
}

async function recordStep(fromId, { path, steps, name }) {
  const rec = state.rec;
  const from = frameById(fromId);
  if (!rec || !from || rec.busy) return;
  rec.busy = true;
  const action = rec.actions.slice();
  const via = rec.lastAction?.label ?? '';
  try {
    const { frames: [nf] } = await api('POST', '/api/frames', {
      after: fromId, path, steps, name: name ?? nameFromPath(path), target: from.target, width: from.width, height: from.height, via, action: action.length ? action : undefined,
    });
    if (state.rec !== rec) return;
    rec.frameId = nf.id;
    rec.actions = [];
    rec.lastAction = null;
    rec.steps += 1;
    state.sel = nf.id;
    reloadFrame(fromId); // the frame you worked in goes back to its own state
    render();
    postModes();
    const sc = toScreen(nf.x + nf.width, nf.y + nf.height);
    if (sc.x > canvas.clientWidth - 40 || sc.y > canvas.clientHeight - 80) {
      const v = fitTo([from, nf], 80, state.view.z);
      if (v) animateTo(v);
    }
    toast(`Step ${rec.steps + 1}: ${nf.name}`, true);
  } catch (e) {
    toast(e.message);
  } finally {
    rec.busy = false;
  }
}

function captureState() {
  const rec = state.rec;
  if (!rec) return toast('Start recording (R) first');
  const f = frameById(rec.frameId);
  if (!rec.actions.length) return toast('Do something in the frame first, then capture');
  const label = rec.lastAction?.label ?? 'state';
  recordStep(f.id, { path: f.path, steps: [...(f.steps ?? []), ...rec.actions], name: `${f.name} · ${label}` });
}

// ---------- messages from frames ----------
function frameIdForSource(source) {
  for (const [id, rec] of els) if (rec.kind === 'frame' && rec.iframe?.contentWindow === source) return id;
  return null;
}

window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m?.loupe) return;
  if (!Object.values(state.targets).some((t) => t.proxy === e.origin)) return;
  if (player && e.source === player.iframe?.contentWindow) { player.onMessage(m); return; }
  const id = frameIdForSource(e.source);
  const f = id && frameById(id);
  if (!f) return;
  const rec = els.get(id);
  switch (m.type) {
    case 'hello': {
      postMode(id);
      const base = (p) => p.split('#')[0];
      if (f.steps?.length && !rec.replayed && base(m.path) === base(f.path)) {
        rec.replayed = true;
        postTo(id, { type: 'replay', steps: f.steps });
      } else markReady(id);
    }
    // falls through
    case 'location': {
      if (state.rec?.frameId === id && m.path !== f.path) { recordStep(id, { path: m.path }); return; }
      const prev = state.locations.get(id);
      state.locations.set(id, m.path);
      if (prev !== m.path) { renderFrame(f); if (state.sel === id) renderInspector(); }
      break;
    }
    case 'replayed':
      markReady(id);
      if (!m.ok) toast(`${f.name}: couldn’t replay its steps (${m.error})`);
      break;
    case 'action':
      if (state.rec?.frameId === id) {
        const acts = state.rec.actions;
        const prev = acts[acts.length - 1];
        if (m.step?.do === 'type' && prev?.do === 'type' && prev.selector === m.step.selector) acts[acts.length - 1] = m.step;
        else if (m.step) acts.push(m.step);
        state.rec.lastAction = { label: m.label, at: Date.now() };
      }
      break;
    case 'pick':
      openComposer(f, m);
      break;
    case 'key':
      handleKey({ key: m.key, shiftKey: m.shiftKey, metaKey: !!m.mod, ctrlKey: false, preventDefault() {}, fromFrame: true });
      break;
    case 'wheel': {
      const sc = toScreen(f.x + m.x, f.y + m.y);
      zoomAt(sc.x, sc.y, Math.exp(-m.deltaY * 0.01));
      break;
    }
    default:
  }
});

// ---------- play a flow ----------
// Runs the real flow in one frame: a cursor performs each recorded action, pages change for
// real, and states without URLs replay their steps. Transitions are the product's own.
let player = null;

function flowChain(startId) {
  let head = frameById(startId);
  const seen = new Set();
  for (;;) {
    const inc = state.board.edges.find((e) => e.to === head.id && !seen.has(e.from));
    if (!inc) break;
    seen.add(head.id);
    head = frameById(inc.from);
  }
  const chain = [{ frame: head }];
  const visited = new Set([head.id]);
  for (;;) {
    const cur = chain[chain.length - 1].frame;
    const out = state.board.edges.find((e) => e.from === cur.id && !visited.has(e.to));
    if (!out) break;
    const next = frameById(out.to);
    visited.add(next.id);
    chain.push({ frame: next, edge: out });
  }
  return chain;
}

function playFlow(id) {
  const f = id && frameById(id);
  if (!f) return toast('Select a frame in a flow to play it');
  const chain = flowChain(id);
  if (chain.length < 2) return toast('This frame has no flow to play yet. Record one with R.');
  closePlayer();
  const first = chain[0].frame;
  const iframe = h('iframe', { title: 'Flow player' });
  const caption = h('div', { class: 'pcap' });
  const dots = h('div', { class: 'pdots' }, chain.map(() => h('span')));
  const stage = h('div', { class: 'pstage' }, iframe);
  const playBtn = h('button', { class: 'btn', onclick: () => (player.paused ? resume() : pause()) }, 'Pause');
  const root = h('div', { id: 'player', role: 'dialog', 'aria-label': 'Play flow' },
    h('div', { class: 'ptop' }, h('b', {}, first.group), h('span', { class: 'hint' }, `${chain.length} steps`), h('div', { class: 'btns' },
      h('button', { class: 'btn', onclick: () => start() }, 'Restart'), playBtn, h('button', { class: 'btn', onclick: closePlayer }, 'Close'))),
    stage,
    h('div', { class: 'pbottom' }, dots, caption));
  canvas.append(root);
  const fit = () => {
    const cur = chain[Math.min(player.i, chain.length - 1)].frame;
    const W = canvas.clientWidth - 96;
    const H = canvas.clientHeight - 170;
    const k = Math.min(1, W / cur.width, H / cur.height);
    iframe.style.width = `${cur.width}px`;
    iframe.style.height = `${cur.height}px`;
    stage.style.width = `${cur.width * k}px`;
    stage.style.height = `${cur.height * k}px`;
    iframe.style.transform = `scale(${k})`;
  };
  player = { root, iframe, chain, i: 0, paused: false, waiting: null, fit, token: 0 };
  const setCaption = (txt) => {
    caption.textContent = txt;
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i <= player.i));
  };
  const wait = (types, ms) => new Promise((resolve) => {
    const t = setTimeout(() => { player.waiting = null; resolve(null); }, ms);
    player.waiting = { types, resolve: (m) => { clearTimeout(t); player.waiting = null; resolve(m); } };
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const send = (msg) => iframe.contentWindow?.postMessage({ loupe: true, ...msg }, state.targets[first.target].proxy);
  player.onMessage = (m) => { if (player.waiting?.types.includes(m.type)) player.waiting.resolve(m); };

  async function loadState(fr) {
    iframe.classList.add('fade');
    iframe.src = srcFor(fr);
    await wait(['hello'], 15000);
    if (fr.steps?.length) { send({ type: 'replay', steps: fr.steps }); await wait(['replayed'], 15000); }
    iframe.classList.remove('fade');
  }
  async function run(token) {
    player.i = 0;
    fit();
    setCaption(`1/${chain.length} · ${first.name}`);
    await loadState(first);
    for (let i = 1; i < chain.length; i += 1) {
      if (token !== player?.token) return;
      while (player?.paused) await sleep(150);
      await sleep(900);
      const { frame, edge } = chain[i];
      player.i = i;
      setCaption(`${i + 1}/${chain.length} · ${edge.label ? `${edge.label} → ` : ''}${frame.name}`);
      if (edge.action?.length) {
        send({ type: 'perform', steps: edge.action });
        await wait(['performed', 'hello'], 15000);
        await sleep(400);
      } else {
        fit();
        await loadState(frame);
      }
      fit();
    }
    setCaption(`Done · ${chain.length} steps`);
  }
  function start() { player.token += 1; player.paused = false; playBtn.textContent = 'Pause'; run(player.token); }
  function pause() { player.paused = true; playBtn.textContent = 'Play'; }
  function resume() { player.paused = false; playBtn.textContent = 'Pause'; }
  start();
}

function closePlayer() {
  if (!player) return;
  player.token += 1;
  player.root.remove();
  player = null;
}

// ---------- comments ----------
function placePop() {
  if (!state.pop) return;
  const s = toScreen(state.pop.wx, state.pop.wy);
  const el = state.pop.el;
  const w = 288;
  const left = Math.min(Math.max(8, s.x + 16), canvas.clientWidth - w - 8);
  const top = Math.min(Math.max(8, s.y - 12), canvas.clientHeight - el.offsetHeight - 72);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

function closePop() {
  state.pop?.el.remove();
  state.pop = null;
}

function openComposer(f, m) {
  closePop();
  const ta = h('textarea', { class: 'input', placeholder: 'What should change here?', rows: '3' });
  const save = async () => {
    const text = ta.value.trim();
    if (!text) return;
    try {
      await api('POST', '/api/comments', { frameId: f.id, path: m.path, selector: m.selector, element: m.element, dx: Math.round(m.point.x), dy: Math.round(m.point.y), text });
      closePop();
    } catch (e) { toast(e.message); }
  };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
    if (e.key === 'Escape') closePop();
  });
  const el = h('div', { class: 'pop', role: 'dialog', 'aria-label': 'New comment' },
    h('div', { class: 'el', title: m.selector }, `${m.element.tag}${m.element.text ? ` · “${m.element.text.slice(0, 48)}”` : ''}`),
    ta,
    h('div', { class: 'row2' }, h('span', { class: 'hint' }, 'Enter to post'), h('button', { class: 'btn primary', onclick: save }, 'Comment')));
  overlay.append(el);
  state.pop = { el, wx: f.x + m.point.x, wy: f.y + m.point.y };
  placePop();
  ta.focus();
}

function openThread(commentId, refresh = false) {
  const c = state.board.comments.find((x) => x.id === commentId);
  const f = c && frameById(c.frameId);
  if (!c || !f) return;
  if (refresh && state.pop?.el.contains(document.activeElement)) return;
  closePop();
  const ta = h('textarea', { class: 'input', placeholder: 'Reply', rows: '2' });
  const reply = async () => {
    const text = ta.value.trim();
    if (!text) return;
    await api('POST', `/api/comments/${c.id}/reply`, { text, author: 'you' }).catch((e) => toast(e.message));
  };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); reply(); }
    if (e.key === 'Escape') closePop();
  });
  const msg = (who, text, at) => h('div', { class: 'msg' }, h('div', { class: 'who' }, h('b', {}, who === 'agent' ? 'Agent' : 'You'), ` · ${ago(at)}`), h('p', {}, text));
  const el = h('div', { class: 'pop', role: 'dialog', 'aria-label': 'Comment' },
    c.element ? h('div', { class: 'el', title: c.selector ?? '' }, `${c.element.tag}${c.element.text ? ` · “${c.element.text.slice(0, 48)}”` : ''}`) : null,
    h('div', { class: 'thread' }, msg(c.author, c.text, c.createdAt), c.replies.map((r) => msg(r.author, r.text, r.at))),
    ta,
    c.status === 'open' ? h('div', { class: 'btns' },
      h('button', { class: 'btn', onclick: () => { runJob({ kind: 'fix', frameId: c.frameId, commentId: c.id }); closePop(); } }, icon('spark'), 'Fix with agent'),
      h('button', { class: 'btn', onclick: () => { runJob({ kind: '21st', frameId: c.frameId, commentId: c.id }); closePop(); } }, icon('blocks'), '21st.dev options')) : null,
    h('div', { class: 'row2' },
      h('button', { class: 'link', onclick: () => api('DELETE', `/api/items/${c.id}`).then(closePop) }, 'Delete'),
      h('div', { class: 'btns' },
        h('button', { class: 'btn', onclick: () => patch(c.id, { status: c.status === 'open' ? 'resolved' : 'open' }).then(closePop) }, c.status === 'open' ? 'Resolve' : 'Reopen'),
        h('button', { class: 'btn primary', onclick: reply }, 'Reply'))));
  overlay.append(el);
  state.pop = { el, wx: f.x + c.dx, wy: f.y + c.dy, commentId: c.id };
  placePop();
}

// ---------- toasts ----------
function toast(text, rec = false) {
  const el = h('div', { class: 'toast' }, rec ? h('span', { class: 'dot' }) : null, text);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 3200);
}

// ---------- pointer ----------
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.01));
  else {
    state.view.x -= e.deltaX;
    state.view.y -= e.deltaY;
    applyView();
  }
}, { passive: false });

let spaceDown = false;
canvas.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#toolbar, #overlay')) return;
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left;
  const sy = e.clientY - r.top;
  const pin = e.target.closest('.pin');
  if (pin) { e.stopPropagation(); openThread(pin.dataset.comment); return; }
  closePop();

  const pan = e.button === 1 || spaceDown || state.tool === 'hand';
  const itemEl = !pan && e.target.closest('[data-id]');
  const id = itemEl?.dataset.id;

  if (!id || pan) {
    if (!pan && state.sel) { state.sel = null; state.live = null; render(); }
    const start = { sx, sy, vx: state.view.x, vy: state.view.y };
    canvas.classList.add('panning');
    canvas.setPointerCapture(e.pointerId);
    const move = (ev) => {
      state.view.x = start.vx + (ev.clientX - r.left - start.sx);
      state.view.y = start.vy + (ev.clientY - r.top - start.sy);
      applyView();
    };
    const up = () => {
      canvas.classList.remove('panning');
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    return;
  }

  if (kindOf(id) === 'edge') { select(id); return; }
  if (state.sel !== id) select(id);
  if (state.tool !== 'move') return;

  const item = itemById(id);
  const rec = els.get(id);
  const start = { sx, sy, x: item.x, y: item.y };
  let moved = false;
  canvas.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = (ev.clientX - r.left - start.sx) / state.view.z;
    const dy = (ev.clientY - r.top - start.sy) / state.view.z;
    if (!moved && Math.hypot(dx * state.view.z, dy * state.view.z) < 3) return;
    moved = true;
    state.dragging = { id };
    item.x = snap(start.x + dx);
    item.y = snap(start.y + dy);
    rec.root.style.left = `${item.x}px`;
    rec.root.style.top = `${item.y}px`;
    renderEdges();
    renderPins();
  };
  const up = () => {
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerup', up);
    state.dragging = null;
    if (moved) patch(id, { x: item.x, y: item.y });
  };
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
});

canvas.addEventListener('dblclick', (e) => {
  const el = e.target.closest('.frame');
  if (!el || state.tool !== 'move') return;
  state.live = el.dataset.id;
  state.sel = el.dataset.id;
  render();
});

canvas.addEventListener('pointerover', (e) => {
  const el = e.target.closest('[data-id]');
  setHover(el && kindOf(el.dataset.id) !== 'edge' ? el.dataset.id : null);
});

// ---------- keys ----------
function handleKey(e) {
  const k = e.key;
  const mod = e.metaKey || e.ctrlKey;
  if (k === 'Escape') {
    if (player) return closePlayer();
    if (state.pop) return closePop();
    if (state.rec) return stopRecording();
    if (state.live) { state.live = null; return render(); }
    if (state.tool !== 'move') return setTool('move');
    if (state.sel) { state.sel = null; return render(); }
    return;
  }
  if (mod && (k === 's' || k === 'S')) { e.preventDefault(); if (state.rec) captureState(); else toast('⌘S captures a state while recording (R)'); return; }
  if (mod && (k === 'd' || k === 'D')) { e.preventDefault(); if (state.sel && kindOf(state.sel) === 'frame') addVariant(state.sel); return; }
  if (mod && k === '0') { e.preventDefault(); return zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1 / state.view.z); }
  if (mod && (k === '=' || k === '+')) { e.preventDefault(); return zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.25); }
  if (mod && k === '-') { e.preventDefault(); return zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 0.8); }
  if (mod) return;
  if (e.shiftKey && (k === '!' || k === '1')) return fitAll();
  if (e.shiftKey && (k === '@' || k === '2')) return state.sel && zoomToItem(state.sel);
  switch (k.toLowerCase()) {
    case 'v': return setTool('move');
    case 'h': return setTool('hand');
    case 'i': return setTool(state.tool === 'interact' ? 'move' : 'interact');
    case 'c': return setTool(state.tool === 'comment' ? 'move' : 'comment');
    case 'r': return state.rec ? stopRecording() : startRecording(state.sel);
    case 'f': return addFrame();
    case 'p': return playFlow(state.sel);
    case 'backspace':
    case 'delete':
      if (state.sel && !e.fromFrame) removeItem(state.sel);
      return;
    case 'arrowleft': case 'arrowright': case 'arrowup': case 'arrowdown': {
      const it = state.sel && itemById(state.sel);
      if (!it) return;
      e.preventDefault();
      const d = e.shiftKey ? 32 : SNAP;
      const dx = k === 'ArrowLeft' ? -d : k === 'ArrowRight' ? d : 0;
      const dy = k === 'ArrowUp' ? -d : k === 'ArrowDown' ? d : 0;
      patch(it.id, { x: it.x + dx, y: it.y + dy });
      return;
    }
    default:
  }
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (e.key === ' ' && !spaceDown) { spaceDown = true; document.body.classList.add('space'); e.preventDefault(); return; }
  handleKey(e);
});
document.addEventListener('keyup', (e) => {
  if (e.key === ' ') { spaceDown = false; document.body.classList.remove('space'); }
});
// While space is held, shields stay up so dragging pans instead of clicking into the app.
const style = document.createElement('style');
style.textContent = 'body.space .frame .shield{display:block!important}';
document.head.append(style);

// ---------- tabs ----------
for (const b of document.querySelectorAll('.tabs button')) {
  b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    for (const x of document.querySelectorAll('.tabs button')) x.setAttribute('aria-selected', String(x === b));
    $('#layers').hidden = state.tab !== 'layers';
    $('#comments').hidden = state.tab !== 'comments';
    $('#agents').hidden = state.tab !== 'agents';
  });
}

window.addEventListener('resize', applyView);
applyView();
render();
connect();
