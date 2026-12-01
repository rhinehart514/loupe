// Canvas state, the board mirror, the API and the event bus.
// The server streams ops ({op, kind, id, value|patch}) with a version; this module applies
// them and emits 'ops' with what changed, so each panel re-renders only its own part.
import { registry } from './registry.js';

export const state = {
  project: 'Loupe',
  board: { frames: [], edges: [], comments: [], refs: [], jobs: [], targets: {} },
  version: -1,
  targets: {},
  view: { x: 120, y: 120, z: 0.25 },
  animating: false,
  tool: 'move',
  sel: null, // primary selection: what the inspector shows
  selection: new Set(), // everything selected (multi-select)
  hover: null,
  live: null,
  rec: null, // { frameId, actions, lastAction, steps, busy }
  locations: new Map(),
  tab: 'layers',
  showResolved: false,
  collapsed: new Set(),
  pop: null, // { el, wx, wy, commentId? }
  dragging: null, // Set of ids being dragged
  loaded: false,
  snaps: {},
  history: { canUndo: false, canRedo: false },
};

// ---------- events ----------
const listeners = new Map();
export function on(type, fn) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
  return () => listeners.get(type).delete(fn);
}
export function emit(type, payload) {
  for (const fn of listeners.get(type) ?? []) {
    try { fn(payload); } catch (e) { console.error(`[loupe] ${type} handler`, e); }
  }
}

// ---------- API ----------
// Canvas requests are marked human so they land in undo history; pass { human: false }
// for bookkeeping the person didn't do (auto-sizing a reference, say).
export async function api(method, path, body, { human = true } = {}) {
  const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...(human ? { 'x-loupe-actor': 'human' } : {}) };
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? `${method} ${path} failed`);
  return out;
}

// ---------- the board mirror ----------
const index = new Map(); // id -> { kind, item }
const SINGULAR = { frames: 'frame', refs: 'ref', edges: 'edge', comments: 'comment', jobs: 'job', shapes: 'shape' };

function reindex() {
  index.clear();
  for (const [kind, list] of Object.entries(state.board)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) if (item?.id) index.set(item.id, { kind, item });
  }
}

export const lookup = (id) => index.get(id) ?? null;
const ofKind = (id, kind) => { const e = index.get(id); return e?.kind === kind ? e.item : undefined; };
export const frameById = (id) => ofKind(id, 'frames');
export const refById = (id) => ofKind(id, 'refs');
export const edgeById = (id) => ofKind(id, 'edges');
export const commentById = (id) => ofKind(id, 'comments');
export const kindOf = (id) => { const e = index.get(id); return e ? SINGULAR[e.kind] ?? e.kind : null; };
export const itemById = (id) => frameById(id) ?? refById(id) ?? ofKind(id, 'shapes'); // things with a box on the canvas
export const runningJobs = () => (state.board.jobs ?? []).filter((j) => j.status === 'running');
export const srcFor = (f) => {
  const t = state.targets[f.target];
  let url = t ? t.proxy + (f.path.startsWith('/') ? f.path : `/${f.path}`) : 'about:blank';
  for (const fn of registry.frameSrc) url = fn(f, url) ?? url;
  return url;
};
// The origin a frame's document lives on (postMessage target and sender check).
export const originFor = (f) => { try { return new URL(srcFor(f)).origin; } catch { return null; } };

function prune() {
  for (const id of [...state.selection]) if (!index.has(id)) state.selection.delete(id);
  if (state.sel && !index.has(state.sel)) state.sel = [...state.selection].at(-1) ?? null;
  if (state.live && !frameById(state.live)) state.live = null;
}

export function applySnapshot(data) {
  state.project = data.project ?? state.project;
  state.board = data.board;
  state.version = data.version;
  state.targets = data.targets ?? state.targets;
  state.snaps = { ...state.snaps, ...(data.snaps ?? {}) };
  if (data.history) state.history = data.history;
  reindex();
  prune();
  emit('snapshot', data);
  emit('history', state.history);
}

// Returns false on a version gap (the caller fetches a snapshot).
export function applyOps({ from, version, ops, history }) {
  if (from !== state.version) return false;
  // changes: kind -> { added: Set, updated: Map<id, Set<field>>, removed: Map<id, item> }
  const changes = new Map();
  const bucket = (kind) => {
    if (!changes.has(kind)) changes.set(kind, { added: new Set(), updated: new Map(), removed: new Map() });
    return changes.get(kind);
  };
  for (const o of ops) {
    if (o.kind === 'board') {
      Object.assign(state.board, o.patch);
      bucket('board').updated.set('board', new Set(Object.keys(o.patch)));
      continue;
    }
    const list = state.board[o.kind] ?? (state.board[o.kind] = []);
    const b = bucket(o.kind);
    if (o.op === 'add') {
      if (index.has(o.id)) continue;
      list.splice(Math.min(o.index ?? list.length, list.length), 0, o.value);
      index.set(o.id, { kind: o.kind, item: o.value });
      b.added.add(o.id);
      b.removed.delete(o.id);
    } else if (o.op === 'remove') {
      const at = list.findIndex((x) => x.id === o.id);
      if (at < 0) continue;
      const [item] = list.splice(at, 1);
      index.delete(o.id);
      b.removed.set(o.id, item);
      b.added.delete(o.id);
      b.updated.delete(o.id);
    } else if (o.op === 'update') {
      const item = index.get(o.id)?.item;
      if (!item) continue;
      Object.assign(item, o.patch);
      for (const k of o.unset ?? []) delete item[k];
      if (!b.added.has(o.id)) {
        const fields = b.updated.get(o.id) ?? new Set();
        for (const k of [...Object.keys(o.patch), ...(o.unset ?? [])]) fields.add(k);
        b.updated.set(o.id, fields);
      }
    }
  }
  state.version = version;
  if (history) state.history = history;
  prune();
  emit('ops', new Changes(changes));
  if (history) emit('history', state.history);
  return true;
}

// What an ops batch touched, with helpers so renderers can bail out early.
export class Changes {
  constructor(map) { this.map = map; }
  kind(k) { return this.map.get(k) ?? null; }
  has(k) { return this.map.has(k); }
  // Any of these ids added, removed or updated (optionally: only these fields).
  touches(ids, fields) {
    const want = ids instanceof Set ? ids : new Set([ids].flat());
    for (const b of this.map.values()) {
      for (const id of b.added) if (want.has(id)) return true;
      for (const id of b.removed.keys()) if (want.has(id)) return true;
      for (const [id, f] of b.updated) {
        if (!want.has(id)) continue;
        if (!fields || fields.some((x) => f.has(x))) return true;
      }
    }
    return false;
  }
  // Items of a kind were added or removed, or one of these fields changed on any of them.
  structural(kind, fields = []) {
    const b = this.map.get(kind);
    if (!b) return false;
    if (b.added.size || b.removed.size) return true;
    for (const f of b.updated.values()) if (fields.some((x) => f.has(x))) return true;
    return false;
  }
  ids(kind) {
    const b = this.map.get(kind);
    return b ? new Set([...b.added, ...b.updated.keys(), ...b.removed.keys()]) : new Set();
  }
}

// ---------- the stream ----------
let resyncing = null;
async function resync() {
  resyncing ??= api('GET', '/api/board', null, { human: false }).then(applySnapshot).catch(() => {}).finally(() => { resyncing = null; });
  return resyncing;
}

export function connect() {
  const es = new EventSource('/events');
  es.addEventListener('snapshot', (e) => applySnapshot(JSON.parse(e.data)));
  es.addEventListener('ops', (e) => {
    if (!applyOps(JSON.parse(e.data))) resync();
  });
  es.addEventListener('history', (e) => { state.history = JSON.parse(e.data); emit('history', state.history); });
  es.addEventListener('targets', (e) => {
    const prev = state.targets;
    state.targets = JSON.parse(e.data);
    emit('targets', { prev });
  });
  es.addEventListener('snap', (e) => {
    const { id, v } = JSON.parse(e.data);
    state.snaps[id] = v;
    emit('snap', id);
  });
  for (const [type, fns] of registry.sse) es.addEventListener(type, (e) => { const d = JSON.parse(e.data); for (const fn of fns) fn(d); });
  return es;
}
