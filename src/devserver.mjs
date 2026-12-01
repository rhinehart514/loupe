// Dev servers Loupe starts: the app itself (when --target isn't given) and each variation's
// worktree. Only ever stops processes it started.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer().on('error', reject).listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

// How to start the app when --dev isn't given: the dev script, by lockfile.
export function defaultDev(top) {
  const has = (f) => fs.existsSync(path.join(top, f));
  if (has('pnpm-lock.yaml')) return { install: 'pnpm install --prefer-offline --frozen-lockfile', dev: 'pnpm dev --port {port}' };
  if (has('bun.lockb') || has('bun.lock')) return { install: 'bun install --frozen-lockfile', dev: 'bun run dev --port {port}' };
  if (has('yarn.lock')) return { install: 'yarn install --frozen-lockfile', dev: 'yarn dev --port {port}' };
  if (has('package-lock.json')) return { install: 'npm ci --prefer-offline', dev: 'npm run dev -- --port {port}' };
  return { install: null, dev: null };
}

// The command that starts the app in `root`: --dev, else its package.json dev script run by the
// package manager whose lockfile is nearest (a monorepo keeps it at the top), else npm.
export function devCommand(root, dev) {
  if (dev) return dev;
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return null; }
  if (!pkg.scripts?.dev) return null;
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    const { dev: cmd } = defaultDev(dir);
    if (cmd) return cmd;
    if (path.dirname(dir) === dir) return 'npm run dev -- --port {port}';
  }
}

export const sh = (cmd, cwd, env = {}) => spawn(cmd, { cwd, shell: true, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
export const tail = (s) => s.trim().split('\n').slice(-4).join(' ').slice(-400);

export async function waitUp(url, proc, ms = 240000) {
  const t0 = Date.now();
  for (;;) {
    if (proc.exitCode != null || proc.signalCode) throw new Error(`The dev server exited (${proc.exitCode ?? proc.signalCode}): ${tail(proc.log ?? '')}`);
    try {
      const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(3000), redirect: 'manual' });
      if (r.status < 500) return;
    } catch { /* not answering yet */ }
    if (Date.now() - t0 > ms) throw new Error(`The dev server didn't answer at ${url} within ${ms / 1000}s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

export const killTree = (p) => { if (p && p.exitCode == null && !p.signalCode) { try { process.kill(-p.pid, 'SIGTERM'); } catch { p.kill('SIGTERM'); } } };

// One dev server Loupe owns, on a fixed port so its proxy and frames survive restarts.
// status: starting | up | crashed; log keeps the last 4 KB of its output.
export function ownedServer({ cmd, cwd, port, onChange, timeout = 240000 }) {
  const url = `http://localhost:${port}`;
  const s = { cmd, cwd, url, status: 'starting', log: '', error: null, proc: null };
  const set = (patch) => { Object.assign(s, patch); onChange?.(); };
  const append = (c) => { s.log = (s.log + c).slice(-4000); };

  function start() {
    const proc = sh(cmd.replaceAll('{port}', String(port)), cwd, { PORT: String(port) });
    proc.log = '';
    s.proc = proc;
    set({ status: 'starting', log: '', error: null });
    proc.stdout.on('data', (c) => { append(c); proc.log = s.log; });
    proc.stderr.on('data', (c) => { append(c); proc.log = s.log; });
    proc.on('error', (err) => { append(`\n${err.message}`); proc.log = s.log; });
    proc.on('exit', (code, sig) => {
      if (s.proc !== proc || s.stopping || s.status === 'crashed') return;
      set({ status: 'crashed', error: `Exited (${code ?? sig})` });
    });
    waitUp(url, proc, timeout).then(
      () => { if (s.proc === proc && s.status === 'starting') set({ status: 'up' }); },
      (e) => {
        if (s.proc !== proc || s.stopping) return;
        killTree(proc); // never answered: don't leave it running
        set({ status: 'crashed', error: e.message });
      },
    );
  }

  async function stop() {
    const proc = s.proc;
    if (!proc || proc.exitCode != null || proc.signalCode) return;
    const exited = new Promise((r) => proc.once('exit', r));
    killTree(proc);
    const t = setTimeout(() => { try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill('SIGKILL'); } }, 5000);
    await exited;
    clearTimeout(t);
  }

  // If Loupe dies without closing, the detached group would outlive it.
  const onExit = () => killTree(s.proc);
  process.once('exit', onExit);

  start();
  return {
    state: s,
    view: () => ({ status: s.status, error: s.error, log: s.status === 'crashed' ? s.log.trim().split('\n').slice(-12).join('\n') : undefined, cmd: s.cmd }),
    async restart() { s.stopping = true; await stop(); s.stopping = false; start(); },
    async close() { s.stopping = true; process.off('exit', onExit); await stop(); },
  };
}
