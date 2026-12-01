// Loupe server.
//   UI port (default 4400): the canvas, the JSON API, the event stream, the injected script.
//   One proxy port per target (4401, 4402, ...): your running app, with the Loupe script
//   injected into every HTML page. Frames are iframes of those proxies, so every frame is
//   the real product, and the injected script reports picks, clicks and navigation back to
//   the canvas over postMessage. Any dev server works; any worktree can be a target.
//
// This file is infrastructure: targets and proxies, the event stream, HTTP and routing.
// Everything you can do with the board lives in src/features/ (see ARCHITECTURE.md).
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import httpProxy from 'http-proxy';
import features from './features/index.mjs';
import { Store } from './store.mjs';
import { PagePool, sigOf } from './pool.mjs';
import { JobRunner } from './jobs.mjs';
import { Stills } from './stills.mjs';
import { ownedServer, devCommand, freePort } from './devserver.mjs';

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

// Feature-owned board collections must exist before the Store reads the board.
for (const f of features) for (const [kind, opts] of Object.entries(f.kinds ?? {})) Store.registerKind(kind, opts);

// Without a target, Loupe starts the app itself (its dev script, or --dev) and stops it on close.
// onSwitch(product) is how bin/loupe.mjs reopens Loupe on another repo (the product menu).
export async function startLoupe({ root, board, target, port = 4400, name, dev, onSwitch }) {
  const store = new Store(board ?? path.join(root, '.loupe'));
  const cmd = target ? null : devCommand(path.resolve(root), dev);
  if (!target && !store.board.targets?.main && !cmd) {
    store.close();
    throw new Error(`No target and no dev script in ${path.join(path.resolve(root), 'package.json')}. Pass --target http://localhost:3000 or --dev "<command with {port}>"`);
  }
  const uiOrigin = `http://localhost:${port}`;
  const project = name ?? path.basename(path.resolve(root));
  const jobs = new JobRunner({ store, uiUrl: uiOrigin, repo: path.resolve(root) });
  const pool = new PagePool({ max: Number(process.env.LOUPE_POOL ?? 6) });
  const runtime = new Map(); // name -> { url, port, proxyUrl, up, server, proxy }
  // Where headless pages load a frame from. Features may rewrite it (ctx.onFrameUrl).
  const frameUrlHooks = [];
  const frameUrl = (f) => {
    const t = runtime.get(f.target);
    if (!t) throw new Error(`Unknown target ${f.target}`);
    let url = t.proxyUrl + f.path;
    for (const fn of frameUrlHooks) url = fn(f, url, t) ?? url;
    return url;
  };

  // ---------- events ----------
  const clients = new Set();
  let owned = null; // the app's dev server, when Loupe started it
  const targetsView = () => Object.fromEntries([...runtime].map(([k, t]) => [k, { url: t.url, proxy: t.proxyUrl, up: t.up, ...(k === 'main' && owned ? { owned: owned.view() } : {}) }]));
  const snapshot = () => ({ version: store.version, project, board: store.board, targets: targetsView(), snaps: stills.versions(), history: store.history() });
  function sendEvent(type, data) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  }
  const stills = new Stills({ store, pool, frameUrl, sigOf, sendEvent });
  // Mutations stream as ops with a version; clients that see a gap ask for a snapshot.
  store.on('ops', (e) => sendEvent('ops', { ...e, history: store.history() }));
  store.on('snapshot', () => sendEvent('snapshot', snapshot()));
  // Ops carry history too, but an undo step is recorded after its commit: send the final word.
  store.on('history', (h) => sendEvent('history', h));
  const broadcastTargets = () => sendEvent('targets', targetsView());

  // Code changes: hot reload updates warm pages; stills the canvas is showing get refreshed.
  const IGNORE = /(^|[\\/])(node_modules|\.git|\.next|\.turbo|\.vercel|dist|build|out|coverage|test-results|playwright-report|\.loupe|boards|tmp)([\\/]|$)/;
  let codeTimer;
  let codeWatch;
  try {
    codeWatch = fs.watch(path.resolve(root), { recursive: true }, (_, file) => {
      if (!file || IGNORE.test(file) || /\.(log|tsbuildinfo)$/.test(file)) return;
      pool.codeChanged();
      clearTimeout(codeTimer);
      codeTimer = setTimeout(() => stills.codeChanged(), 400);
    });
  } catch { /* recursive watch unsupported: snapshots refresh on request */ }

  // ---------- targets ----------
  // Features can see every proxied request (to mock the network, say) and every HTML page.
  const proxyHooks = { request: [], html: [] };
  const apiHooks = []; // ctx.onApi: features see every API request (e.g. which edits the canvas made)
  // Take the canvas port before starting target proxies, so no other process (another Loupe
  // scanning for proxy ports, a parallel test) can grab it while we start up. Requests are
  // handled once the handler is attached below.
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  let nextPort = port + 1;
  const reserved = new Set(); // ports a dev server Loupe started is about to bind: proxies skip them

  async function startTarget(tname, url) {
    const existing = runtime.get(tname);
    if (existing) {
      existing.url = url;
      existing.proxy.options.target = url;
      return existing;
    }
    // A different site from the canvas (localhost) so Chromium gives frames their own
    // processes: heavy app frames can't block panning and zooming.
    const host = process.env.LOUPE_PROXY_HOST ?? '127.0.0.1';
    const proxy = httpProxy.createProxyServer({ target: url, ws: true, changeOrigin: true, selfHandleResponse: true, xfwd: false });
    const entry = { name: tname, url, port: 0, proxyUrl: '', up: null, proxy };

    proxy.on('proxyReq', (preq) => {
      const targetOrigin = new URL(entry.url).origin;
      preq.setHeader('accept-encoding', 'identity');
      // Dev servers (Next, Vite) check Origin on dev resources; present as the app itself.
      if (preq.getHeader('origin')) preq.setHeader('origin', targetOrigin);
      const ref = preq.getHeader('referer');
      if (ref) preq.setHeader('referer', String(ref).replace(entry.proxyUrl, targetOrigin));
    });
    proxy.on('proxyReqWs', (preq) => { if (preq.getHeader('origin')) preq.setHeader('origin', new URL(entry.url).origin); });
    proxy.on('proxyRes', (pres, req, res) => {
      const headers = { ...pres.headers };
      delete headers['x-frame-options'];
      delete headers['content-security-policy'];
      delete headers['content-security-policy-report-only'];
      if (headers.location) headers.location = headers.location.replace(entry.url.replace(/\/$/, ''), entry.proxyUrl);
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
        for (const fn of proxyHooks.html) html = fn(html, { req, target: tname }) ?? html;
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

    const server = http.createServer(async (req, res) => {
      for (const fn of proxyHooks.request) {
        try { if (await fn(req, res, { target: tname, entry })) return; } catch (e) { console.error('proxy hook', e); }
      }
      proxy.web(req, res);
    });
    server.on('upgrade', (req, socket, head) => proxy.ws(req, socket, head));
    for (;;) {
      let tport = nextPort++;
      while (reserved.has(tport) || !(await isFree(tport))) tport = nextPort++;
      try {
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(tport, resolve); });
        entry.port = tport;
        break;
      } catch (e) {
        if (e.code !== 'EADDRINUSE') throw e; // lost a race for the port: take the next one
      }
    }
    entry.proxyUrl = `http://${host}:${entry.port}`;
    entry.server = server;
    runtime.set(tname, entry);
    return entry;
  }

  // Stop proxying a target and forget it (variations clean up their worktree targets).
  async function stopTarget(tname) {
    if (tname === 'main') throw new Error('The main target stays');
    const t = runtime.get(tname);
    runtime.delete(tname);
    delete store.board.targets[tname];
    if (t) { t.proxy.close(); await new Promise((r) => { t.server.closeAllConnections?.(); t.server.close(() => r()); }); }
    broadcastTargets();
  }

  const persisted = { ...store.board.targets };
  if (target) persisted.main = target;
  store.board.targets = persisted;
  store.commit();
  if (cmd) {
    // Its port changes every run, so it isn't written to board.json.
    const devPort = await freePort();
    reserved.add(devPort);
    owned = ownedServer({
      cmd, cwd: path.resolve(root), port: devPort,
      onChange: () => {
        if (owned?.state.status === 'crashed') console.error(`\n  App crashed: ${owned.state.error}\n${owned.view().log ?? ''}\n`);
        broadcastTargets();
        if (owned?.state.status === 'up') checkTargets();
      },
    });
    await startTarget('main', owned.state.url);
  }
  for (const [tname, url] of Object.entries(persisted)) if (!(owned && tname === 'main')) await startTarget(tname, url);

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
    if (changed) broadcastTargets();
  }
  const health = setInterval(checkTargets, 3000);
  checkTargets();

  // ---------- API ----------
  const routes = [];
  const route = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn });

  // What every feature gets. See ARCHITECTURE.md.
  const ctx = {
    root: path.resolve(root),
    project,
    uiOrigin,
    store,
    pool,
    jobs,
    stills,
    runtime,
    route,
    frameUrl,
    sigOf,
    sendEvent,
    snapshot,
    startTarget,
    stopTarget,
    checkTargets,
    owned: () => owned,
    onSwitch: onSwitch ?? null,
    dev: dev ?? null, // --dev: start command for the app in a worktree, with {port}
    // A mutation: one undo step when a person did it on the canvas, plain commit otherwise.
    edit: (req, label, fn) => store.transact(fn, { label, undoable: isHuman(req) }),
    proxy: {
      onRequest: (fn) => proxyHooks.request.push(fn),
      onHtml: (fn) => proxyHooks.html.push(fn),
    },
    onFrameUrl: (fn) => frameUrlHooks.push(fn),
    onApi: (fn) => apiHooks.push(fn),
  };
  const disposers = [];
  for (const f of features) {
    const d = await f.server?.(ctx);
    if (typeof d === 'function') disposers.push(d);
  }

  // ---------- HTTP ----------
  server.on('request', async (req, res) => {
    const url = new URL(req.url, uiOrigin);
    try {
      if (url.pathname === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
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
        for (const fn of apiHooks) fn({ req, url });
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = url.pathname.match(r.re);
          if (!m) continue;
          const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJson(req) : {};
          const out = await r.fn({ params: m.groups ?? {}, body, url, req, res });
          if (res.headersSent) return;
          if (out?.__raw) {
            res.writeHead(200, { 'content-type': out.type, 'cache-control': out.cache ?? 'no-store' });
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
      if (res.headersSent) return res.end();
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  return {
    url: uiOrigin,
    store,
    runtime,
    owned: () => owned,
    async close() {
      clearInterval(health);
      codeWatch?.close();
      for (const d of disposers) await d();
      jobs.stopAll();
      for (const res of clients) res.end();
      await owned?.close();
      for (const t of runtime.values()) { t.server.closeAllConnections?.(); t.server.close(); t.proxy.close(); }
      server.closeAllConnections?.();
      await new Promise((r) => server.close(() => r()));
      store.close();
      await pool.close();
    },
  };
}

// The canvas marks its own requests; agents (MCP) and scripts don't, so their edits
// don't land in your undo history.
export const isHuman = (req) => req?.headers?.['x-loupe-actor'] === 'human';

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

function downPage(name, url, err) {
  return `<!doctype html><meta charset="utf-8"><style>
  html,body{height:100%;margin:0;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Inter",sans-serif;background:#fafafa;color:#6b6b6b}
  body{display:grid;place-items:center}div{text-align:center}b{display:block;color:#1a1a1a;font-weight:500;margin-bottom:4px}
  code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:#1a1a1a}</style>
  <div><b>${name} isn’t running</b>Start the dev server at <code>${url}</code>. This frame reloads when it’s up.<br><small>${String(err?.code ?? '')}</small></div>`;
}
