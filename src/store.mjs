// The board: one plain JSON file in the repo (.loupe/board.json).
// Single writer (the server). External edits (git, an agent editing JSON) are picked up by a file watch.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  laptop: { width: 1280, height: 800 },
  tablet: { width: 834, height: 1112 },
  mobile: { width: 390, height: 844 },
};

const GAP_X = 160;
const GAP_Y = 240;
const LANE_GAP = 200;

export function nameFromPath(p = '/') {
  const clean = p.split(/[?#]/)[0].replace(/^\/|\/$/g, '');
  if (!clean) return 'Home';
  const s = clean.split('/').join(' / ').replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const laneKey = (anchorId, row) => `near:${anchorId}${row ? `:${row}` : ''}`;

export const id = (prefix) => `${prefix}_${randomBytes(4).toString('hex')}`;

// Collections on the board. Features add their own with Store.registerKind().
const KINDS = new Map([
  ['frames', { undoable: true }],
  ['edges', { undoable: true }],
  ['comments', { undoable: true }],
  ['refs', { undoable: true }],
  ['jobs', { undoable: false }],
]);

const empty = () => ({ version: 1, targets: {}, ...Object.fromEntries([...KINDS.keys()].map((k) => [k, []])) });
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const UNDO_MAX = 200;

// Every commit diffs the board against what was last committed and emits ops:
//   { op: 'add', kind, id, value, index } | { op: 'update', kind, id, patch, unset? } | { op: 'remove', kind, id }
// Board-level fields (targets) travel as { op: 'update', kind: 'board', patch }.
// Diffing (instead of instrumenting every setter) means any mutation path, including
// reflow, jobs streaming and direct edits by features, produces correct ops.
export class Store extends EventEmitter {
  // A feature-owned collection on the board, e.g. Store.registerKind('variants').
  // Must be called before the Store is constructed (feature modules run at import time).
  static registerKind(name, { undoable = true } = {}) {
    if (!KINDS.has(name)) KINDS.set(name, { undoable });
  }

  static kinds() { return [...KINDS.keys()]; }

  constructor(dir) {
    super();
    this.setMaxListeners(50);
    this.dir = dir;
    this.file = path.join(dir, 'board.json');
    this.refsDir = path.join(dir, 'refs');
    fs.mkdirSync(this.refsDir, { recursive: true });
    this.board = this.#read() ?? empty();
    this.lastWritten = JSON.stringify(this.board, null, 2);
    // Pending frames belong to a live session, and none survives a restart.
    const stale = this.board.frames.some((f) => f.pending) || this.board.edges.some((e) => e.pending);
    this.board.frames = this.board.frames.filter((f) => !f.pending);
    this.board.edges = this.board.edges.filter((e) => !e.pending);
    this.version = 0;
    this.undoStack = [];
    this.redoStack = [];
    this.#snapshotShadow();
    if (!fs.existsSync(this.file) || stale) this.#write();
    this.#gcRefs();
    this.#watch();
  }

  #read() {
    try {
      const b = { ...empty(), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
      for (const k of KINDS.keys()) if (!Array.isArray(b[k])) b[k] = [];
      return b;
    } catch {
      return null;
    }
  }

  #write() {
    const text = JSON.stringify(this.board, null, 2);
    if (text === this.lastWritten && fs.existsSync(this.file)) return;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, this.file);
    this.lastWritten = text;
    this.seen = this.#stat();
  }

  // Reference images stay on disk after a delete so undo can bring them back. Anything
  // unreferenced when the server starts (no undo history survives a restart) is removed.
  #gcRefs() {
    try {
      const used = new Set(this.board.refs.map((r) => r.file));
      for (const f of fs.readdirSync(this.refsDir)) if (!used.has(f)) fs.rm(path.join(this.refsDir, f), () => {});
    } catch { /* no refs dir */ }
  }

  // fs.watch is fast but macOS drops events under load, so a stat poll backs it up.
  // Both land in #reload, which ignores text it has already seen.
  #watch() {
    let timer;
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => this.#reload(), 60); };
    try {
      this.watcher = fs.watch(this.dir, (_, name) => { if (name === 'board.json') soon(); });
      this.watcher.unref?.();
    } catch { /* dir vanished */ }
    this.seen = this.#stat();
    this.poll = setInterval(() => { if (this.#stat() !== this.seen) soon(); }, 400);
    this.poll.unref?.();
  }

  // What the file looked like when we last wrote or read it. Taken synchronously, so an
  // edit made the moment the store opens still counts as a change.
  #stat() {
    try { const st = fs.statSync(this.file); return `${st.mtimeMs}:${st.size}`; } catch { return ''; }
  }

  #reload() {
    let text;
    try { text = fs.readFileSync(this.file, 'utf8'); } catch { return; }
    this.seen = this.#stat();
    if (text === this.lastWritten) return;
    const next = this.#read();
    if (!next) return; // mid-edit or invalid JSON: keep the last good board
    this.board = next;
    this.lastWritten = text;
    this.version += 1;
    this.undoStack = [];
    this.redoStack = [];
    this.#snapshotShadow();
    this.emit('snapshot', { version: this.version });
    this.emit('change', this.board);
  }

  close() { this.watcher?.close(); clearInterval(this.poll); }

  // ---------- ops ----------
  #snapshotShadow() {
    this.shadow = new Map();
    for (const kind of KINDS.keys()) {
      this.shadow.set(kind, new Map((this.board[kind] ?? []).map((x, i) => [x.id, { json: JSON.stringify(x), value: clone(x), i }])));
    }
    this.shadowBoard = JSON.stringify(this.#boardFields());
  }

  #boardFields() {
    const out = {};
    for (const [k, v] of Object.entries(this.board)) if (!KINDS.has(k)) out[k] = v;
    return out;
  }

  // Ops (and their inverses) since the last commit.
  #diff() {
    const ops = [];
    const inverse = [];
    for (const kind of KINDS.keys()) {
      const list = this.board[kind] ?? (this.board[kind] = []);
      const before = this.shadow.get(kind) ?? new Map();
      const seen = new Set();
      list.forEach((item, index) => {
        seen.add(item.id);
        const prev = before.get(item.id);
        const json = JSON.stringify(item);
        if (!prev) {
          ops.push({ op: 'add', kind, id: item.id, value: clone(item), index });
          inverse.push({ op: 'remove', kind, id: item.id });
          return;
        }
        if (prev.json === json) return;
        const patch = {};
        const back = {};
        const unset = [];
        const backUnset = [];
        for (const [k, v] of Object.entries(item)) {
          if (JSON.stringify(v) !== JSON.stringify(prev.value[k])) {
            patch[k] = clone(v);
            if (k in prev.value) back[k] = clone(prev.value[k]); else backUnset.push(k);
          }
        }
        for (const k of Object.keys(prev.value)) if (!(k in item)) { unset.push(k); back[k] = clone(prev.value[k]); }
        ops.push({ op: 'update', kind, id: item.id, patch, ...(unset.length ? { unset } : {}) });
        inverse.push({ op: 'update', kind, id: item.id, patch: back, ...(backUnset.length ? { unset: backUnset } : {}) });
      });
      for (const [itemId, prev] of before) {
        if (seen.has(itemId)) continue;
        ops.push({ op: 'remove', kind, id: itemId });
        inverse.push({ op: 'add', kind, id: itemId, value: prev.value, index: prev.i });
      }
    }
    const fields = JSON.stringify(this.#boardFields());
    if (fields !== this.shadowBoard) {
      const prev = JSON.parse(this.shadowBoard);
      const cur = JSON.parse(fields);
      const patch = {};
      const back = {};
      for (const k of new Set([...Object.keys(prev), ...Object.keys(cur)])) {
        if (JSON.stringify(prev[k]) !== JSON.stringify(cur[k])) { patch[k] = cur[k] ?? null; back[k] = prev[k] ?? null; }
      }
      ops.push({ op: 'update', kind: 'board', id: 'board', patch });
      inverse.push({ op: 'update', kind: 'board', id: 'board', patch: back });
    }
    return { ops, inverse: inverse.reverse() };
  }

  // Write, diff and broadcast. Returns { version, ops, inverse }.
  commit() {
    this.#write();
    const { ops, inverse } = this.#diff();
    if (!ops.length) return { version: this.version, ops, inverse };
    const from = this.version;
    this.version += 1;
    this.#snapshotShadow();
    this.emit('ops', { from, version: this.version, ops });
    this.emit('change', this.board);
    return { version: this.version, ops, inverse };
  }

  // Run a human edit as one undoable step. Pending changes from others (an agent job
  // streaming) are committed first so they don't end up in this step.
  transact(fn, { label = '', undoable = true } = {}) {
    this.commit();
    const out = fn();
    const { ops, inverse } = this.commit();
    if (undoable) this.#record({ ops, inverse, label });
    return out;
  }

  #record({ ops, inverse, label }) {
    const keep = (o) => o.kind === 'board' ? false : KINDS.get(o.kind)?.undoable;
    // Pending items (frames a live session made, never in history) become real when kept:
    // that step adds them, so undoing it removes them instead of making them pending again.
    const back = inverse.slice().reverse(); // back[i] undoes ops[i]
    const kept = (o) => o.op === 'update' && o.unset?.includes('pending');
    const fwd = [];
    const inv = [];
    ops.forEach((o, i) => {
      if (!keep(o)) return;
      if (!kept(o)) { fwd.push(o); inv.unshift(back[i]); return; }
      const list = this.board[o.kind];
      const index = list.findIndex((x) => x.id === o.id);
      fwd.push({ op: 'add', kind: o.kind, id: o.id, value: clone(list[index]), index });
      inv.unshift({ op: 'remove', kind: o.kind, id: o.id });
    });
    if (!fwd.length) return;
    this.#push({ ops: fwd, inverse: inv, label });
  }

  // A step whose effect lives outside the board, like a source file edit by a person.
  // undo() and redo() run its functions; what they return comes back as `effect`.
  recordEffect(label, { undo, redo }) {
    this.#push({ ops: [], inverse: [], effect: { inverse: undo, ops: redo }, label });
  }

  #push(entry) {
    this.undoStack.push({ ...entry, at: Date.now() });
    if (this.undoStack.length > UNDO_MAX) this.undoStack.shift();
    this.redoStack = [];
    this.emit('history', this.history());
  }

  // Apply ops to the board (used by undo/redo and batch edits). Validates nothing beyond ids.
  applyOps(ops) {
    for (const o of ops) {
      if (o.kind === 'board') { Object.assign(this.board, clone(o.patch)); continue; }
      const list = this.board[o.kind] ?? (this.board[o.kind] = []);
      const at = list.findIndex((x) => x.id === o.id);
      if (o.op === 'add') {
        if (at >= 0) continue;
        list.splice(Math.min(o.index ?? list.length, list.length), 0, clone(o.value));
      } else if (o.op === 'remove') {
        if (at >= 0) list.splice(at, 1);
      } else if (o.op === 'update') {
        if (at < 0) continue;
        Object.assign(list[at], clone(o.patch));
        for (const k of o.unset ?? []) delete list[at][k];
      }
    }
  }

  undo() { return this.#travel(this.undoStack, this.redoStack, 'inverse'); }
  redo() { return this.#travel(this.redoStack, this.undoStack, 'ops'); }

  #travel(from, to, side) {
    const entry = from.pop();
    if (!entry) return { ok: false, canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0 };
    let effect;
    try {
      effect = entry.effect?.[side]();
    } catch (e) {
      // The file changed under it: this step can't be replayed, so it leaves history.
      this.emit('history', this.history());
      throw new Error(`Couldn't ${side === 'inverse' ? 'undo' : 'redo'} ${entry.label}: ${e.message}`);
    }
    this.commit();
    this.applyOps(entry[side]);
    this.commit();
    to.push(entry);
    this.emit('history', this.history());
    return { ok: true, label: entry.label, ...(effect ? { effect } : {}), canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0 };
  }

  history() {
    return { canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0, undo: this.undoStack.at(-1)?.label ?? null, redo: this.redoStack.at(-1)?.label ?? null };
  }

  // ---------- lookups ----------
  find(itemId) {
    for (const kind of KINDS.keys()) {
      const item = this.board[kind]?.find((x) => x.id === itemId);
      if (item) return { kind, item };
    }
    return null;
  }

  frame(frameId) {
    const f = this.board.frames.find((x) => x.id === frameId);
    if (!f) throw new Error(`No frame ${frameId}`);
    return f;
  }

  // ---------- placement ----------
  // Groups are rows. A frame added "after" another sits to its right; otherwise it goes
  // at the end of its group's row, and a new group starts a row below everything.
  #bottom() {
    const items = [...this.board.frames, ...this.board.refs];
    return items.length ? Math.max(...items.map((x) => x.y + x.height)) : -GAP_Y;
  }

  place(size, { after, group, near, row } = {}) {
    if (after) {
      const a = this.frame(after);
      // Push right past anything already sitting in that row.
      const row = this.board.frames.filter((f) => f.group === a.group && Math.abs(f.y - a.y) < 4 && f.x > a.x);
      const x = row.length ? Math.max(...row.map((f) => f.x + f.width)) + GAP_X : a.x + a.width + GAP_X;
      return { x, y: a.y };
    }
    if (near) {
      // Lanes sit under the flow they inform: variants, or one row of references per app.
      // A new lane goes below every lane of the anchor's flow and pushes later rows down.
      const anchor = this.find(near)?.item ?? this.board.frames.find((f) => f.group === near);
      if (anchor) {
        const key = laneKey(anchor.id, row);
        const all = [...this.board.frames, ...this.board.refs];
        const lane = all.filter((f) => f.lane === key);
        if (lane.length) return { x: Math.max(...lane.map((f) => f.x + f.width)) + 48, y: lane[0].y, lane: key };
        const block = this.#block(anchor);
        const top = block.bottom + LANE_GAP; // reflow() settles the real position
        return { x: anchor.x, y: top, lane: key };
      }
    }
    const inGroup = this.board.frames.filter((f) => f.group === group);
    if (group && inGroup.length) {
      const y = Math.min(...inGroup.map((f) => f.y));
      const rowItems = inGroup.filter((f) => Math.abs(f.y - y) < 4);
      return { x: Math.max(...rowItems.map((f) => f.x + f.width)) + GAP_X, y };
    }
    return { x: 0, y: this.#bottom() + GAP_Y };
  }

  // A flow block: the anchor's row of frames plus every lane hanging under any of them.
  #block(anchor) {
    const rowFrames = this.board.frames.filter((f) => f.group === anchor.group && Math.abs(f.y - anchor.y) < 4 && !f.lane);
    const ids = new Set(rowFrames.map((f) => f.id));
    const all = [...this.board.frames, ...this.board.refs];
    const lanes = new Map();
    for (const it of all) {
      if (!it.lane) continue;
      const a = it.lane.split(':')[1];
      if (!ids.has(a)) continue;
      if (!lanes.has(it.lane)) lanes.set(it.lane, []);
      lanes.get(it.lane).push(it);
    }
    const members = [...rowFrames, ...[...lanes.values()].flat()];
    const rowBottom = Math.max(...rowFrames.map((f) => f.y + f.height));
    const bottom = Math.max(rowBottom, ...members.map((m) => m.y + m.height));
    return { rowFrames, lanes, members, rowBottom, bottom };
  }

  // Stack a flow's lanes by their real heights, then move everything below by the difference.
  reflow(anchorId) {
    const anchor = this.board.frames.find((f) => f.id === anchorId);
    if (!anchor) return;
    const root = anchor.lane ? this.board.frames.find((f) => f.id === anchor.lane.split(':')[1]) ?? anchor : anchor;
    const block = this.#block(root);
    const memberSet = new Set(block.members);
    const oldBottom = block.bottom;
    let y = block.rowBottom + LANE_GAP;
    for (const items of block.lanes.values()) {
      items.sort((a, b) => (a.step ?? 0) - (b.step ?? 0) || a.x - b.x);
      for (const it of items) it.y = y;
      y += Math.max(...items.map((i) => i.height)) + LANE_GAP;
    }
    const newBottom = block.lanes.size ? y - LANE_GAP : block.rowBottom;
    const delta = newBottom - oldBottom;
    if (delta) {
      for (const it of [...this.board.frames, ...this.board.refs]) {
        if (!memberSet.has(it) && it.y >= oldBottom - 1) it.y += delta;
      }
    }
  }

  #anchorOf(item) {
    return item?.lane ? item.lane.split(':')[1] : null;
  }

  // ---------- mutations ----------
  addFrame(input) {
    const vp = VIEWPORTS[input.viewport] ?? VIEWPORTS.desktop;
    const width = input.width ?? vp.width;
    const height = input.height ?? vp.height;
    let group = input.group;
    if (!group && input.after) group = this.frame(input.after).group;
    group ??= 'Unsorted';
    const pos = input.x != null && input.y != null ? { x: input.x, y: input.y } : this.place({ width, height }, { after: input.after, group, near: input.near, row: input.row });
    const frame = {
      id: id('fr'),
      name: input.name ?? nameFromPath(input.path),
      group,
      target: input.target ?? 'main',
      path: input.path ?? '/',
      width,
      height,
      ...pos,
      ...(input.note ? { note: input.note } : {}),
      ...(input.steps?.length ? { steps: input.steps } : {}),
      ...(input.scheme === 'dark' || input.scheme === 'light' ? { scheme: input.scheme } : {}),
      // Made while you use a frame live: gone when you stop, unless you keep it.
      ...(input.pending ? { pending: true } : {}),
    };
    this.board.frames.push(frame);
    if (frame.lane) this.reflow(this.#anchorOf(frame));
    if (input.after) {
      const edge = this.link(input.after, frame.id, input.via ?? '', input.action);
      if (frame.pending) edge.pending = true;
    }
    return frame;
  }

  // An edge's `action` is the step that moves from one state to the next, so a flow can be played.
  link(from, to, label = '', action = null) {
    this.frame(from); this.frame(to);
    const edge = { id: id('ed'), from, to, label, ...(action ? { action } : {}) };
    this.board.edges.push(edge);
    return edge;
  }

  update(itemId, patch) {
    const hit = this.find(itemId);
    if (!hit) throw new Error(`No item ${itemId}`);
    const { id: _ignored, ...rest } = patch ?? {};
    Object.assign(hit.item, rest);
    if (rest.pending === false) delete hit.item.pending; // kept: an ordinary item now
    if (hit.item.lane && ('height' in rest || 'width' in rest)) this.reflow(this.#anchorOf(hit.item));
    return hit.item;
  }

  remove(itemId) {
    const hit = this.find(itemId);
    if (!hit) return false;
    this.board[hit.kind] = this.board[hit.kind].filter((x) => x.id !== itemId);
    // Close the gap in a lane (a row of references or variants).
    if (hit.item.lane) {
      for (const it of [...this.board.frames, ...this.board.refs]) {
        if (it.lane === hit.item.lane && it.x > hit.item.x) it.x -= hit.item.width + 48;
      }
      this.reflow(this.#anchorOf(hit.item));
    }
    if (hit.kind === 'frames') {
      this.board.edges = this.board.edges.filter((e) => e.from !== itemId && e.to !== itemId);
      this.board.comments = this.board.comments.filter((c) => c.frameId !== itemId);
    }
    return true;
  }

  addComment(input) {
    this.frame(input.frameId);
    const comment = {
      id: id('cm'),
      frameId: input.frameId,
      path: input.path ?? this.frame(input.frameId).path,
      selector: input.selector ?? null,
      element: input.element ?? null,
      dx: input.dx ?? 24,
      dy: input.dy ?? 24,
      text: input.text,
      author: input.author ?? 'you',
      status: 'open',
      createdAt: new Date().toISOString(),
      replies: [],
    };
    this.board.comments.push(comment);
    return comment;
  }

  reply(commentId, { text, author = 'agent', resolve = false, reopen = false }) {
    const c = this.board.comments.find((x) => x.id === commentId);
    if (!c) throw new Error(`No comment ${commentId}`);
    if (text) c.replies.push({ author, text, at: new Date().toISOString() });
    if (resolve) c.status = 'resolved';
    else if (reopen) c.status = 'open';
    return c;
  }

  addJob(input) {
    const job = { id: id('jb'), status: 'running', activity: [], startedAt: new Date().toISOString(), ...input };
    this.board.jobs.unshift(job);
    this.board.jobs = this.board.jobs.slice(0, 40);
    return job;
  }

  addRef(input) {
    const width = input.width ?? 390;
    const height = input.height ?? 844;
    const pos = input.x != null && input.y != null ? { x: input.x, y: input.y } : this.place({ width, height }, { near: input.near, group: input.group, row: input.row });
    const ref = {
      id: id('rf'),
      kind: input.kind ?? 'image',
      file: input.file,
      caption: input.caption ?? '',
      source: input.source ?? '',
      sourceUrl: input.sourceUrl ?? null,
      group: input.group ?? (input.near ? (this.find(input.near)?.item?.group ?? input.near) : null) ?? 'References',
      step: input.step ?? null,
      width,
      height,
      ...(input.component ? { component: input.component } : {}),
      ...pos,
    };
    this.board.refs.push(ref);
    if (ref.lane) this.reflow(this.#anchorOf(ref));
    return ref;
  }
}
