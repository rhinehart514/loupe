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

const empty = () => ({ version: 1, targets: {}, frames: [], edges: [], comments: [], refs: [], jobs: [] });

export class Store extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = dir;
    this.file = path.join(dir, 'board.json');
    this.refsDir = path.join(dir, 'refs');
    fs.mkdirSync(this.refsDir, { recursive: true });
    this.board = this.#read() ?? empty();
    this.lastWritten = JSON.stringify(this.board, null, 2);
    if (!fs.existsSync(this.file)) this.#write();
    this.#watch();
  }

  #read() {
    try {
      return { ...empty(), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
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
  }

  #watch() {
    let timer;
    fs.watch(this.dir, (_, name) => {
      if (name !== 'board.json') return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        let text;
        try { text = fs.readFileSync(this.file, 'utf8'); } catch { return; }
        if (text === this.lastWritten) return;
        const next = this.#read();
        if (!next) return; // mid-edit or invalid JSON: keep the last good board
        this.board = next;
        this.lastWritten = text;
        this.emit('change', this.board);
      }, 60);
    });
  }

  commit() {
    this.#write();
    this.emit('change', this.board);
    return this.board;
  }

  // ---------- lookups ----------
  find(itemId) {
    for (const kind of ['frames', 'edges', 'comments', 'refs', 'jobs']) {
      const item = this.board[kind].find((x) => x.id === itemId);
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
    };
    this.board.frames.push(frame);
    if (frame.lane) this.reflow(this.#anchorOf(frame));
    if (input.after) this.link(input.after, frame.id, input.via ?? '', input.action);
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
    const { id: _ignored, ...rest } = patch;
    Object.assign(hit.item, rest);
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
    if (hit.kind === 'refs' && hit.item.file) {
      fs.rm(path.join(this.refsDir, hit.item.file), () => {});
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

  reply(commentId, { text, author = 'agent', resolve = false }) {
    const c = this.board.comments.find((x) => x.id === commentId);
    if (!c) throw new Error(`No comment ${commentId}`);
    if (text) c.replies.push({ author, text, at: new Date().toISOString() });
    if (resolve) c.status = 'resolved';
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
