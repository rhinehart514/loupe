// Changes made from outside the canvas (an agent in your terminal, your editor) say what
// changed. When repo files change, no canvas job is running and the canvas didn't make the
// edit itself, then once the burst settles every frame whose still visibly changed gets one
// agent note at its top-left, "Changed by code: <files>", with before/after stills. A later
// burst replies on that open note instead of adding another. Notes are plain comments, so
// loupe_comments returns them and an agent can pick up the thread.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { id } from '../store.mjs';

const SETTLE_MS = 4000; // quiet time that ends a burst
const MAX_BURST_MS = 30000; // a burst that never goes quiet is judged anyway
const MAX_FRAMES = 6;
const MIN_PIXELS = 16; // changed pixels (at up to 640px wide) that count as visible
const PREFIX = 'Changed by code';
// Same as the repo watch in server.mjs: build output, dependencies, Loupe's own files.
const IGNORE = /(^|[\\/])(node_modules|\.git|\.next|\.turbo|\.vercel|dist|build|out|coverage|test-results|playwright-report|\.loupe|boards|tmp)([\\/]|$)/;
// Canvas actions that write files. With the person's header they're the canvas's own edits.
const CANVAS_WRITES = /^\/api\/(source\/edit|tokens|variations\/[^/]+\/use)$/;

export default {
  name: 'changes',

  server({ route, store, pool, stills, frameUrl, sigOf, root, onApi }) {
    const dir = path.join(store.dir, 'changes');
    fs.mkdirSync(dir, { recursive: true });
    // Images no note points at any more (deleted notes; undo doesn't survive a restart).
    const used = new Set(store.board.comments.flatMap((c) => [c, ...(c.replies ?? [])]).flatMap((x) => Object.values(x.images ?? {})).map((u) => path.basename(u)));
    for (const f of fs.readdirSync(dir)) if (!used.has(f)) fs.rm(path.join(dir, f), () => {});

    route('GET', '/api/changes/:file', ({ params }) => {
      const file = path.join(dir, path.basename(params.file));
      return { __raw: fs.readFileSync(file), type: file.endsWith('.png') ? 'image/png' : 'image/jpeg', cache: 'private, max-age=31536000, immutable' };
    });

    // Needs ctx.onApi (see the report for the server.mjs line). Without it, canvas edits
    // aren't told apart from outside ones.
    let canvasWriteAt = 0;
    onApi?.(({ req, url }) => {
      if (req.method === 'POST' && req.headers['x-loupe-actor'] === 'human' && CANVAS_WRITES.test(url.pathname)) {
        canvasWriteAt = Date.now();
        if (burst) burst.canvas = true;
      }
    });

    const jobRunning = () => store.board.jobs.some((j) => j.status === 'running');
    const boardRel = path.relative(root, store.dir);
    const own = (file) => boardRel && !boardRel.startsWith('..') && (file === boardRel || file.startsWith(boardRel + path.sep));

    let burst = null; // { files, before: Map<frameId, { full, small }>, canvas, job, started, timer }

    function start() {
      const before = new Map();
      // Frames the canvas shows as stills, then frames agents have warm pages for. Only stills
      // that match the code as it was, so an older change isn't blamed on this burst.
      for (const fid of new Set([...stills.interest, ...pool.entries.keys()])) {
        if (before.size >= MAX_FRAMES) break;
        const f = store.board.frames.find((x) => x.id === fid);
        const s = stills.snaps.get(fid);
        if (!f || !s?.full || s.pending) continue;
        let fresh = false;
        try { fresh = s.sig === sigOf(frameUrl(f), f) && s.rev === stills.rev; } catch { /* unknown target */ }
        if (fresh) before.set(fid, { full: s.full, small: s.sizes?.[960] ?? s.full });
      }
      return { files: new Set(), before, canvas: Date.now() - canvasWriteAt < 2000, job: jobRunning(), started: Date.now(), timer: null };
    }

    let watch;
    try {
      watch = fs.watch(root, { recursive: true }, (_, file) => {
        if (!file || IGNORE.test(file) || /\.(log|tsbuildinfo)$/.test(file) || own(file)) return;
        burst ??= start();
        burst.files.add(file.split(path.sep).join('/'));
        if (jobRunning()) burst.job = true;
        clearTimeout(burst.timer);
        const wait = Math.max(0, Math.min(SETTLE_MS, burst.started + MAX_BURST_MS - Date.now()));
        burst.timer = setTimeout(() => { const b = burst; burst = null; settle(b).catch((e) => console.error('changes', e)); }, wait);
      });
    } catch { /* recursive watch unsupported: no change notes */ }

    async function settle(b) {
      if (b.canvas || b.job || jobRunning() || !b.before.size) return;
      const files = await tracked(root, [...b.files]);
      if (!files.length) return;
      for (const [fid, before] of b.before) {
        const f = store.board.frames.find((x) => x.id === fid);
        if (!f) continue;
        // Reload the warm page so the still shows the code on disk, not whatever hot reload managed.
        pool.forget(fid);
        await stills.refresh(f, { force: true });
        const s = stills.snaps.get(fid);
        if (!s?.full || s.full === before.full) continue; // the new still failed
        const { changed } = await pool.run(() => pool.pixelDiff(before.full, s.full));
        if (changed < MIN_PIXELS) continue;
        if (canvasWriteAt > b.started || jobRunning()) return; // the canvas or a job got involved meanwhile
        note(f, files, { before: save(before.small), after: save(s.sizes?.[960] ?? s.full) });
      }
    }

    function save(buf) {
      const name = `${id('chg')}.${buf[0] === 0x89 ? 'png' : 'jpg'}`;
      fs.writeFileSync(path.join(dir, name), buf);
      return `/api/changes/${name}`;
    }

    function note(f, files, images) {
      const text = `${PREFIX}: ${files.slice(0, 8).join(', ')}${files.length > 8 ? ` and ${files.length - 8} more` : ''}`;
      store.transact(() => {
        const open = store.board.comments.find((c) => c.frameId === f.id && c.status === 'open' && c.author === 'agent' && c.text.startsWith(PREFIX));
        if (open) {
          store.reply(open.id, { text, author: 'agent' });
          open.replies.at(-1).images = images;
          open.images = { before: open.images?.before ?? images.before, after: images.after };
          return;
        }
        const c = store.addComment({ frameId: f.id, path: f.path, dx: 12, dy: 12, text, author: 'agent' });
        c.images = images;
      }, { label: 'Changed by code', undoable: false });
    }

    return async () => { watch?.close(); clearTimeout(burst?.timer); };
  },
};

// The burst's files that git doesn't ignore (all of them outside a git repo).
function tracked(root, files) {
  return new Promise((resolve) => {
    const p = execFile('git', ['check-ignore', '--stdin'], { cwd: root }, (err, stdout) => {
      // Exit 1: nothing ignored. Anything else (not a repo, no git): keep every file.
      const ignored = err && err.code !== 1 ? new Set() : new Set(stdout.split('\n').filter(Boolean));
      resolve(files.filter((f) => !ignored.has(f)).sort());
    });
    p.stdin.end(files.join('\n'));
  });
}
