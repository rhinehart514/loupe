// Loupe server.
//   UI port (default 4400): the canvas, the JSON API, the event stream, the injected script.
//   One proxy port per target (4401, 4402, ...): your running app, with the Loupe script
//   injected into every HTML page. Frames are iframes of those proxies, so every frame is
//   the real product, and the injected script reports picks, clicks and navigation back to
//   the canvas over postMessage. Any dev server works; any worktree can be a target.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import httpProxy from 'http-proxy';
import { Store, id } from './store.mjs';
import { PagePool, sigOf } from './pool.mjs';
import { JobRunner } from './jobs.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(HERE, '..', 'ui');
const INJECT = path.join(HERE, 'inject.js');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.json': 'application/json',
};

const EXT_FOR = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg' };

export async function startLoupe({ root, board, target, port = 4400, name }) {
  const store = new Store(board ?? path.join(root, '.loupe'));
  const uiOrigin = `http://localhost:${port}`;
  const project = name ?? path.basename(path.resolve(root));
  const jobs = new JobRunner({ store, uiUrl: uiOrigin, repo: path.resolve(root) });
  const pool = new PagePool({ max: Number(process.env.LOUPE_POOL ?? 6) });
  const snaps = new Map(); // frameId -> { sig, rev, buf, type, v, pending }
  let rev = 0;
  let interest = new Set();
  const frameUrl = (f) => {
    const t = runtime.get(f.target);
    if (!t) throw new Error(`Unknown target ${f.target}`);
    return t.proxyUrl + f.path;
  };
  function refreshSnap(f) {
    const s = snaps.get(f.id) ?? { v: 0 };
    snaps.set(f.id, s);
    if (s.pending) return s.pending;
    const startRev = rev;
    s.pending = pool.run(async () => {
      const cur = store.board.frames.find((x) => x.id === f.id);
      if (!cur) return;
      const sig = sigOf(frameUrl(cur), cur);
      if (s.buf && s.sig === sig && s.rev === rev) return;
      const buf = await pool.screenshot(cur.id, frameUrl(cur), cur, { type: 'jpeg', quality: 70 });
      Object.assign(s, { sig, rev: startRev, buf, type: 'image/jpeg', v: s.v + 1 });
      sendEvent('snap', { id: cur.id, v: s.v });
    }).catch(() => {}).finally(() => { s.pending = null; });
    return s.pending;
  }

  // Code changes: hot reload updates warm pages; stills the canvas is showing get refreshed.
  const IGNORE = /(^|[\\/])(node_modules|\.git|\.next|\.turbo|\.vercel|dist|build|out|coverage|test-results|playwright-report|\.loupe|boards|tmp)([\\/]|$)/;
  let codeTimer;
  try {
    fs.watch(path.resolve(root), { recursive: true }, (_, file) => {
      if (!file || IGNORE.test(file) || /\.(log|tsbuildinfo)$/.test(file)) return;
      pool.codeChanged();
      clearTimeout(codeTimer);
      codeTimer = setTimeout(() => {
        rev += 1;
        for (const id of interest) {
          const f = store.board.frames.find((x) => x.id === id);
          if (f && snaps.get(id)?.buf) refreshSnap(f);
        }
      }, 400);
    });
  } catch { /* recursive watch unsupported: snapshots refresh on request */ }

  // ---------- targets ----------
  const runtime = new Map(); // name -> { url, port, proxyUrl, up, server }
  let nextPort = port + 1;

  async function startTarget(tname, url) {
    const existing = runtime.get(tname);
    if (existing) {
      existing.url = url;
      existing.proxy.options.target = url;
      return existing;
    }
    let tport = nextPort++;
    while (!(await isFree(tport))) tport = nextPort++;
    // A different site from the canvas (localhost) so Chromium gives frames their own
    // processes: heavy app frames can't block panning and zooming.
    const proxyUrl = `http://${process.env.LOUPE_PROXY_HOST ?? '127.0.0.1'}:${tport}`;
    const proxy = httpProxy.createProxyServer({ target: url, ws: true, changeOrigin: true, selfHandleResponse: true, xfwd: false });
    const entry = { url, port: tport, proxyUrl, up: null, proxy };

    const targetOrigin = new URL(url).origin;
    proxy.on('proxyReq', (preq) => {
      preq.setHeader('accept-encoding', 'identity');
      // Dev servers (Next, Vite) check Origin on dev resources; present as the app itself.
      if (preq.getHeader('origin')) preq.setHeader('origin', targetOrigin);
      const ref = preq.getHeader('referer');
      if (ref) preq.setHeader('referer', String(ref).replace(proxyUrl, targetOrigin));
    });
    proxy.on('proxyReqWs', (preq) => { if (preq.getHeader('origin')) preq.setHeader('origin', targetOrigin); });
    proxy.on('proxyRes', (pres, req, res) => {
      const headers = { ...pres.headers };
      delete headers['x-frame-options'];
      delete headers['content-security-policy'];
      delete headers['content-security-policy-report-only'];
      if (headers.location) headers.location = headers.location.replace(entry.url.replace(/\/$/, ''), proxyUrl);
      const type = String(headers['content-type'] ?? '');
      if (!type.includes('text/html')) {
        res.writeHead(pres.statusCode, headers);
        pres.pipe(res);
        return;
      }
      const chunks = [];
      pres.on('data', (c) => chunks.push(c));
      pres.on('end', () => {
        let html = Buffer.concat(chunks).toString('utf8');
        const tag = `<script>window.__LOUPE__=${JSON.stringify({ ui: uiOrigin, target: tname })}</script><script src="${uiOrigin}/inject.js"></script>`;
        html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + tag) : tag + html;
        delete headers['content-length'];
        delete headers['transfer-encoding'];
        res.writeHead(pres.statusCode, headers);
        res.end(html);
      });
    });
    proxy.on('error', (err, req, res) => {
      if (res && 'writeHead' in res && !res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' });
        res.end(downPage(tname, entry.url, err));
      } else if (res?.destroy) res.destroy();
    });

    const server = http.createServer((req, res) => proxy.web(req, res));
    server.on('upgrade', (req, socket, head) => proxy.ws(req, socket, head));
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(tport, resolve); });
    entry.server = server;
    runtime.set(tname, entry);
    return entry;
  }

  const persisted = { ...store.board.targets };
  if (target) persisted.main = target;
  if (!persisted.main) throw new Error('No target. Pass --target http://localhost:3000');
  store.board.targets = persisted;
  store.commit();
  for (const [tname, url] of Object.entries(persisted)) await startTarget(tname, url);

  async function checkTargets() {
    let changed = false;
    await Promise.all([...runtime.values()].map(async (t) => {
      let up = false;
      try {
        const r = await fetch(t.url, { method: 'HEAD', signal: AbortSignal.timeout(1500), redirect: 'manual' });
        up = r.status < 500 || r.status === 501;
      } catch { up = false; }
      if (up !== t.up) { t.up = up; changed = true; }
    }));
    if (changed) broadcast();
  }
  const health = setInterval(checkTargets, 3000);
  checkTargets();

  // ---------- events ----------
  const clients = new Set();
  const payload = () => JSON.stringify({
    project,
    board: store.board,
    targets: Object.fromEntries([...runtime].map(([k, t]) => [k, { url: t.url, proxy: t.proxyUrl, up: t.up }])),
    snaps: Object.fromEntries([...snaps].filter(([, v]) => v.v).map(([k, v]) => [k, v.v])),
  });
  function sendEvent(type, data) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  }
  function broadcast() {
    const data = `data: ${payload()}\n\n`;
    for (const res of clients) res.write(data);
  }
  store.on('change', broadcast);

  // ---------- API ----------
  const routes = [];
  const route = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn });

  route('GET', '/api/board', () => JSON.parse(payload()));

  route('POST', '/api/frames', ({ body }) => {
    const list = Array.isArray(body.frames) ? body.frames : [body];
    const created = [];
    for (const f of list) {
      // `after` may refer to a frame created earlier in the same call by its index ("#0").
      const after = typeof f.after === 'string' && f.after.startsWith('#') ? created[Number(f.after.slice(1))]?.id : f.after;
      created.push(store.addFrame({ ...f, after }));
    }
    store.commit();
    return { frames: created };
  });

  route('POST', '/api/edges', ({ body }) => {
    const edge = store.link(body.from, body.to, body.label, body.action);
    store.commit();
    return edge;
  });

  route('PATCH', '/api/items/:id', ({ params, body }) => {
    const item = store.update(params.id, body);
    store.commit();
    return item;
  });

  route('DELETE', '/api/items/:id', ({ params }) => {
    pool.forget(params.id);
    snaps.delete(params.id);
    const ok = store.remove(params.id);
    store.commit();
    return { ok };
  });

  route('POST', '/api/comments', ({ body }) => {
    const c = store.addComment(body);
    store.commit();
    return c;
  });

  route('POST', '/api/comments/:id/reply', ({ params, body }) => {
    const c = store.reply(params.id, body);
    store.commit();
    return c;
  });

  route('POST', '/api/refs', async ({ body }) => {
    const items = Array.isArray(body.refs) ? body.refs : [body];
    // Download everything first; one dead image (expired CDN link) shouldn't sink the batch.
    const saved = await Promise.allSettled(items.map((r) => saveRef(store.refsDir, r)));
    const created = [];
    const failed = [];
    saved.forEach((res, i) => {
      if (res.status === 'fulfilled') created.push(store.addRef({ ...items[i], file: res.value }));
      else failed.push({ index: i, url: items[i].url ?? items[i].path ?? null, error: res.reason?.message ?? String(res.reason) });
    });
    store.commit();
    return { refs: created, ...(failed.length ? { failed } : {}) };
  });

  route('POST', '/api/jobs', ({ body }) => jobs.start(body));
  route('POST', '/api/jobs/:id/cancel', ({ params }) => jobs.cancel(params.id));

  route('GET', '/api/targets', () => JSON.parse(payload()).targets);
  route('POST', '/api/targets', async ({ body }) => {
    if (!body.name || !body.url) throw new Error('name and url are required');
    store.board.targets[body.name] = body.url;
    const t = await startTarget(body.name, body.url);
    store.commit();
    checkTargets();
    return { name: body.name, url: t.url, proxy: t.proxyUrl };
  });

  // ---------- agent senses: warm pages ----------
  route('GET', '/api/shot/:id', async ({ params, url }) => {
    const f = store.frame(params.id);
    const png = await pool.screenshot(f.id, frameUrl(f), f, { fullPage: url.searchParams.get('full') === '1' });
    return { __raw: png, type: 'image/png' };
  });

  route('GET', '/api/inspect/:id', async ({ params, url }) => {
    const f = store.frame(params.id);
    const outline = await pool.inspect(f.id, frameUrl(f), f, { selector: url.searchParams.get('selector') || null, maxNodes: Number(url.searchParams.get('max') ?? 220) });
    return { outline };
  });

  route('GET', '/api/check/:id', async ({ params }) => {
    const f = store.frame(params.id);
    return { issues: await pool.check(f.id, frameUrl(f), f) };
  });

  // Drive a frame's state with steps. With `capture`, the state you end in becomes a new
  // frame (path + replayable steps), linked from this one.
  route('POST', '/api/act/:id', async ({ params, body }) => {
    const f = store.frame(params.id);
    if (!Array.isArray(body.steps) || !body.steps.length) throw new Error('steps required');
    const r = await pool.act(f.id, frameUrl(f), f, body.steps);
    let frame = null;
    if (body.capture) {
      const c = body.capture === true ? {} : body.capture;
      const last = body.steps[body.steps.length - 1];
      frame = store.addFrame({
        name: c.name ?? `${f.name} · ${last.label ?? last.do}`,
        group: c.group ?? f.group,
        path: r.path,
        target: f.target,
        width: f.width,
        height: f.height,
        after: c.near ? undefined : f.id,
        near: c.near,
        via: c.via ?? last.label ?? (last.selector ? `${last.do} ${last.selector}` : last.do),
        action: body.steps,
        note: c.note,
      });
      if (r.steps.length) frame.steps = r.steps;
      store.commit();
      snaps.set(frame.id, { sig: sigOf(frameUrl(frame), frame), rev, buf: r.png, type: 'image/png', v: 1 });
    }
    return { path: r.path, navigated: r.navigated, steps: r.steps, log: r.log, errors: r.errors, frame, png: r.png.toString('base64') };
  });

  // The canvas tells us which frames it is showing as stills, so code changes refresh those first.
  route('POST', '/api/interest', ({ body }) => {
    interest = new Set(Array.isArray(body.ids) ? body.ids : []);
    return { ok: true };
  });

  route('GET', '/api/snap/:id', async ({ params }) => {
    const f = store.frame(params.id);
    const s = snaps.get(f.id);
    const fresh = s?.buf && s.sig === sigOf(frameUrl(f), f) && s.rev === rev;
    if (s?.buf) {
      if (!fresh) refreshSnap(f); // stale-while-revalidate
      return { __raw: s.buf, type: s.type ?? 'image/jpeg' };
    }
    await refreshSnap(f);
    const now = snaps.get(f.id);
    if (!now?.buf) throw new Error('Snapshot failed');
    return { __raw: now.buf, type: now.type ?? 'image/jpeg' };
  });

  // ---------- HTTP ----------
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, uiOrigin);
    try {
      if (url.pathname === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(`data: ${payload()}\n\n`);
        clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 20000);
        req.on('close', () => { clients.delete(res); clearInterval(ping); });
        return;
      }
      if (url.pathname === '/inject.js') return sendFile(res, INJECT, { 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
      if (url.pathname.startsWith('/refs/')) {
        const file = path.join(store.refsDir, path.basename(decodeURIComponent(url.pathname.slice(6))));
        return sendFile(res, file, { 'cache-control': 'max-age=31536000, immutable' });
      }
      if (url.pathname.startsWith('/api/')) {
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = url.pathname.match(r.re);
          if (!m) continue;
          const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJson(req) : {};
          const out = await r.fn({ params: m.groups ?? {}, body, url, req });
          if (out?.__raw) {
            res.writeHead(200, { 'content-type': out.type, 'cache-control': 'no-store' });
            return res.end(out.__raw);
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify(out ?? {}));
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: `No route ${req.method} ${url.pathname}` }));
      }
      // Static UI.
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.join(UI_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
      return sendFile(res, file, { 'cache-control': 'no-store' });
    } catch (err) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });

  return {
    url: uiOrigin,
    store,
    runtime,
    async close() {
      clearInterval(health);
      jobs.stopAll();
      for (const res of clients) res.end();
      for (const t of runtime.values()) { t.server.close(); t.proxy.close(); }
      server.close();
      await pool.close();
    },
  };
}

// Free means nothing answers on either loopback family (another server may hold only one).
async function isFree(port) {
  const answers = (host) => new Promise((resolve) => {
    const sock = net.connect({ port, host });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
    sock.setTimeout(300, () => { sock.destroy(); resolve(false); });
  });
  const [v4, v6] = await Promise.all([answers('127.0.0.1'), answers('::1')]);
  return !v4 && !v6;
}

function sendFile(res, file, headers = {}) {
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', ...headers });
    res.end(data);
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 25 * 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(text ? JSON.parse(text) : {}); } catch { reject(new Error('Invalid JSON')); }
    });
  });
}

// A ref arrives as a URL (Mobbin, 21st, anything), a local file path, or a data URL.
// It is always copied into .loupe/refs so the board never depends on someone else's CDN.
async function saveRef(dir, r) {
  const base = id('ref');
  if (r.dataUrl) {
    const m = r.dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    if (!m) throw new Error('Bad data URL');
    const file = base + (EXT_FOR[m[1]] ?? '.png');
    fs.writeFileSync(path.join(dir, file), Buffer.from(m[2], 'base64'));
    return file;
  }
  if (r.path) {
    const file = base + (path.extname(r.path) || '.png');
    fs.copyFileSync(path.resolve(r.path), path.join(dir, file));
    return file;
  }
  if (r.url) {
    const resp = await fetch(r.url, { signal: AbortSignal.timeout(20000) });
    if (!resp.ok) throw new Error(`Could not fetch ${r.url}: ${resp.status}`);
    const type = (resp.headers.get('content-type') ?? '').split(';')[0];
    const ext = EXT_FOR[type] ?? (path.extname(new URL(r.url).pathname) || '.png');
    const file = base + ext;
    fs.writeFileSync(path.join(dir, file), Buffer.from(await resp.arrayBuffer()));
    return file;
  }
  throw new Error('A ref needs url, path or dataUrl');
}

function downPage(name, url, err) {
  return `<!doctype html><meta charset="utf-8"><style>
  html,body{height:100%;margin:0;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Inter",sans-serif;background:#fafafa;color:#6b6b6b}
  body{display:grid;place-items:center}div{text-align:center}b{display:block;color:#1a1a1a;font-weight:500;margin-bottom:4px}
  code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:#1a1a1a}</style>
  <div><b>${name} isn’t running</b>Start the dev server at <code>${url}</code>. This frame reloads when it’s up.<br><small>${String(err?.code ?? '')}</small></div>`;
}
