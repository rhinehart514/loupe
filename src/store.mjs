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

export function nameFromPath(p = '/') {
  const clean = p.split(/[?#]/)[0].replace(/^\/|\/$/g, '');
  if (!clean) return 'Home';
  const s = clean.split('/').join(' / ').replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const id = (prefix) => `${prefix}_${randomBytes(4).toString('hex')}`;

const empty = () => ({ version: 1, targets: {}, frames: [], edges: [], comments: [], refs: [] });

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
    for (const kind of ['frames', 'edges', 'comments', 'refs']) {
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

  place(size, { after, group, near } = {}) {
    if (after) {
      const a = this.frame(after);
      // Push right past anything already sitting in that row.
      const row = this.board.frames.filter((f) => f.group === a.group && Math.abs(f.y - a.y) < 4 && f.x > a.x);
      const x = row.length ? Math.max(...row.map((f) => f.x + f.width)) + GAP_X : a.x + a.width + GAP_X;
      return { x, y: a.y };
    }
    if (near) {
      // Under a frame's row (refs and variants live below what they compare against).
      const anchor = this.find(near)?.item ?? this.board.frames.find((f) => f.group === near);
      if (anchor) {
        const row = [...this.board.frames, ...this.board.refs].filter((f) => f.y > anchor.y + 4 && f.y < anchor.y + anchor.height + GAP_Y * 3 && f.x >= anchor.x - 4);
        const lane = row.filter((f) => f.lane === `near:${near}`);
        if (lane.length) return { x: Math.max(...lane.map((f) => f.x + f.width)) + 48, y: lane[0].y };
        const groupBottom = Math.max(anchor.y + anchor.height, ...row.map((f) => f.y + f.height));
        return { x: anchor.x, y: groupBottom + 120 };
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

  // ---------- mutations ----------
  addFrame(input) {
    const vp = VIEWPORTS[input.viewport] ?? VIEWPORTS.desktop;
    const width = input.width ?? vp.width;
    const height = input.height ?? vp.height;
    let group = input.group;
    if (!group && input.after) group = this.frame(input.after).group;
    group ??= 'Unsorted';
    const pos = input.x != null && input.y != null ? { x: input.x, y: input.y } : this.place({ width, height }, { after: input.after, group, near: input.near });
    const frame = {
      id: id('fr'),
      name: input.name ?? nameFromPath(input.path),
      group,
      target: input.target ?? 'main',
      path: input.path ?? '/',
      width,
      height,
      ...pos,
      ...(input.near ? { lane: `near:${input.near}` } : {}),
      ...(input.note ? { note: input.note } : {}),
    };
    this.board.frames.push(frame);
    if (input.after) this.link(input.after, frame.id, input.via ?? '');
    return frame;
  }

  link(from, to, label = '') {
    this.frame(from); this.frame(to);
    const edge = { id: id('ed'), from, to, label };
    this.board.edges.push(edge);
    return edge;
  }

  update(itemId, patch) {
    const hit = this.find(itemId);
    if (!hit) throw new Error(`No item ${itemId}`);
    const { id: _ignored, ...rest } = patch;
    Object.assign(hit.item, rest);
    return hit.item;
  }

  remove(itemId) {
    const hit = this.find(itemId);
    if (!hit) return false;
    this.board[hit.kind] = this.board[hit.kind].filter((x) => x.id !== itemId);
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

  addRef(input) {
    const width = input.width ?? 390;
    const height = input.height ?? 844;
    const pos = input.x != null && input.y != null ? { x: input.x, y: input.y } : this.place({ width, height }, { near: input.near, group: input.group });
    const ref = {
      id: id('rf'),
      kind: input.kind ?? 'image',
      file: input.file,
      caption: input.caption ?? '',
      source: input.source ?? '',
      sourceUrl: input.sourceUrl ?? null,
      group: input.group ?? (input.near ? this.find(input.near)?.item?.group : null) ?? 'References',
      width,
      height,
      ...pos,
      ...(input.near ? { lane: `near:${input.near}` } : {}),
    };
    this.board.refs.push(ref);
    return ref;
  }
}
