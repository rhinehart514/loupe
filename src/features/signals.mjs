// Frame signals: which frames are broken right now, and which ones a code change just
// visibly changed (with the still from before, to compare). Runtime state, never written to
// the board: it describes the running app, not the design.
//
// Broken comes from two places: the live iframe on the canvas (it posts what its page threw,
// its error status or a framework error overlay) and the headless page behind a frame's still
// (checked after every new still). A frame whose target is down is broken too. After a code
// change, broken frames reload headless to see whether they're fixed.
import fs from 'node:fs';
import path from 'node:path';

const MIN_PIXELS = 16; // changed pixels (at up to 640px wide) that count as visible, as in changes.mjs
const STACK_SKIP = /node_modules|react-dom|react-server|next\/dist|<anonymous>|\/_next\/static\/chunks\/(?!app|pages)/;

// The first stack line that points into this repo, as a repo-relative file and line.
export function whereFrom(stack, root) {
  for (const line of String(stack ?? '').split('\n')) {
    const m = line.match(/\(?((?:webpack-internal|file|https?|\/)[^()\s]*?):(\d+):(\d+)\)?\s*$/);
    if (!m || STACK_SKIP.test(m[1])) continue;
    const rel = m[1]
      .replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, '')
      .replace(/^file:\/\//, '')
      .replace(/^https?:\/\/[^/]+/, '')
      .replace(/[?#].*$/, '');
    const abs = path.isAbsolute(rel) && rel.startsWith(root) ? rel : path.join(root, rel);
    if (!abs.startsWith(path.resolve(root) + path.sep) || !fs.existsSync(abs)) continue;
    return { file: path.relative(root, abs), line: Number(m[2]) };
  }
  return null;
}

export default {
  name: 'signals',

  server({ route, store, pool, stills, runtime, root, sendEvent }) {
    const live = new Map(); // frameId -> error the canvas's live iframe reported
    const page = new Map(); // frameId -> error the headless page reported
    const changed = new Map(); // frameId -> ms of the last visible change
    const previous = new Map(); // frameId -> { full, sizes }: the still before that change

    const shape = (e) => (e ? { source: e.source, message: String(e.message ?? '').slice(0, 500), ...(e.stack ? { stack: String(e.stack).slice(0, 2000) } : {}), where: whereFrom(e.stack, root) } : null);
    const errors = () => {
      const out = {};
      for (const f of store.board.frames) {
        const t = runtime.get(f.target);
        const e = live.get(f.id) ?? page.get(f.id) ?? (t && t.up === false ? { source: 'target', message: `The ${f.target} dev server isn't answering` } : null);
        if (e) out[f.id] = e;
      }
      return out;
    };
    const view = () => ({ root, errors: errors(), changed: Object.fromEntries(changed) });
    let sendTimer;
    const broadcast = () => { clearTimeout(sendTimer); sendTimer = setTimeout(() => sendEvent('signals', view()), 50); };
    const set = (map, id, e) => {
      const next = shape(e);
      const prev = map.get(id) ?? null;
      if (JSON.stringify(prev) === JSON.stringify(next)) return;
      if (next) map.set(id, next); else map.delete(id);
      broadcast();
    };

    // A new still: is its page broken, and did a code change visibly change it?
    stills.onShot.push(async (f, s, before) => {
      set(page, f.id, await pool.health(f.id));
      if (!before.full || before.sig !== s.sig || before.rev === s.rev || before.full.equals(s.full)) return;
      const { changed: n } = await pool.pixelDiff(before.full, s.full);
      if (n < MIN_PIXELS) return;
      previous.set(f.id, { full: before.full, sizes: before.sizes });
      changed.set(f.id, Date.now());
      sendEvent('changed', { id: f.id });
      broadcast();
    });

    // Code changed: a broken frame may be fixed. Reload its headless page and look again.
    stills.onCodeChange.push(() => {
      const ids = new Set([...live.keys(), ...page.keys()]);
      for (const id of ids) {
        live.delete(id);
        const f = store.board.frames.find((x) => x.id === id);
        if (!f) { page.delete(id); continue; }
        pool.forget(id);
        stills.refresh(f, { force: true });
      }
      if (ids.size) broadcast();
    });

    store.on('ops', ({ ops }) => {
      let gone = false;
      for (const o of ops) {
        if (o.kind !== 'frames' || o.op !== 'remove') continue;
        for (const m of [live, page, changed, previous]) gone = m.delete(o.id) || gone;
      }
      if (gone) broadcast();
    });

    route('GET', '/api/signals', () => view());

    // The canvas reports what its live iframe of this frame says (error: null clears it).
    // A frame deleted while its report was on the way is simply gone.
    route('POST', '/api/frames/:id/error', ({ params, body }) => {
      if (!store.board.frames.some((f) => f.id === params.id)) return { ok: false };
      set(live, params.id, body.error ?? null);
      return { ok: true };
    });

    // The still from before the last visible change (hold \ on the canvas, loupe_compare).
    route('GET', '/api/snap/:id/previous', ({ params, url }) => {
      const p = previous.get(params.id);
      if (!p) throw new Error('No earlier still of this frame since Loupe started');
      const w = Number(url.searchParams.get('w'));
      const fit = w && Object.entries(p.sizes ?? {}).map(([k, v]) => [Number(k), v]).filter(([k, v]) => v && k >= w).sort((a, b) => a[0] - b[0])[0];
      return { __raw: fit ? fit[1] : p.full, type: 'image/jpeg', cache: 'no-store' };
    });
  },

  mcp({ tool, call, text, z }) {
    tool('loupe_signals', {
      title: 'Broken and changed frames',
      description: 'Which frames are broken right now (what the page threw, an error status, a framework error overlay, or its dev server down), with the repo file and line when the stack points into the repo; and which frames a code change visibly changed, with when. The canvas marks the same frames: a red Error tag, and a green flash.',
      inputSchema: {},
    }, async () => text(await call('GET', '/api/signals')));

    tool('loupe_compare', {
      title: 'Before and after a frame changed',
      description: 'The still of a frame from before the last code change that visibly changed it, then the current still. Use it to check an edit changed only what you meant.',
      inputSchema: { id: z.string() },
    }, async ({ id }) => {
      const before = await call('GET', `/api/snap/${id}/previous`);
      const after = await call('GET', `/api/snap/${id}`);
      return { content: [
        { type: 'text', text: 'Before' }, { type: 'image', data: before.toString('base64'), mimeType: 'image/jpeg' },
        { type: 'text', text: 'After' }, { type: 'image', data: after.toString('base64'), mimeType: after[0] === 0x89 ? 'image/png' : 'image/jpeg' },
      ] };
    });
  },
};
