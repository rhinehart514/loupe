// Test harness: spawns the demo app and Loupe on free ports with a throwaway board, so
// several runs (several agents) can test at once without colliding. Only kills what it started.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChromium } from '../src/pool.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export const chromiumPath = () => process.env.LOUPE_CHROMIUM ?? findChromium();

export async function launchBrowser() {
  const { chromium } = await import('playwright-core');
  try { return await chromium.launch(); } catch {
    const executablePath = chromiumPath();
    if (!executablePath) throw new Error('No Chromium found. Run `npx playwright install chromium` or set LOUPE_CHROMIUM.');
    return chromium.launch({ executablePath });
  }
}

const procs = new Set();
function run(args, { env = {}, ready, timeout = 20000, name }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    procs.add(proc);
    let out = '';
    const t = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error(`${name} did not start:\n${out}`)); }, timeout);
    const onData = (c) => {
      out += c;
      const m = out.match(ready);
      if (m) { clearTimeout(t); resolve({ proc, match: m, output: () => out }); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', (c) => { out += c; if (process.env.LOUPE_TEST_VERBOSE) process.stderr.write(c); });
    proc.on('exit', (code) => { procs.delete(proc); clearTimeout(t); if (!out.match(ready)) reject(new Error(`${name} exited ${code}:\n${out}`)); });
  });
}

const stop = (proc) => new Promise((resolve) => {
  if (proc.exitCode != null || proc.signalCode) return resolve();
  proc.once('exit', resolve);
  proc.kill('SIGTERM');
  setTimeout(() => proc.kill('SIGKILL'), 3000).unref();
});

export async function startDemo({ env = {} } = {}) {
  const port = await freePort();
  const { proc } = await run(['demo/server.mjs', '--port', String(port)], { ready: /demo on (\S+)/, name: 'demo', env });
  return { url: `http://localhost:${port}`, port, proc, close: () => stop(proc) };
}

export async function startLoupe({ target, board, root = 'demo', env = {}, args = [] } = {}) {
  const dir = board ?? fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-test-'));
  for (let attempt = 0; ; attempt += 1) {
    const port = await freePort();
    try {
      const { proc } = await run(['bin/loupe.mjs', ...(target ? ['--target', target] : []), '--root', root, '--board', dir, '--port', String(port), '--name', 'Test', ...args], {
        ready: /Loupe\s+(http\S+)/, name: 'loupe', env: { LOUPE_CLAUDE: '/nonexistent/claude', ...env },
      });
      const url = `http://localhost:${port}`;
      return {
        url, port, proc, board: dir,
        api: (method, p, body) => api(url, method, p, body),
        close: async () => { await stop(proc); if (!board) fs.rmSync(dir, { recursive: true, force: true }); },
      };
    } catch (e) {
      if (attempt >= 2 || !/EADDRINUSE/.test(e.message)) throw e;
    }
  }
}

export async function api(base, method, p, body) {
  const res = await fetch(base + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if ((res.headers.get('content-type') ?? '').startsWith('image/')) return Buffer.from(await res.arrayBuffer());
  const out = await res.json();
  if (!res.ok) throw new Error(out.error ?? `${method} ${p} → ${res.status}`);
  return out;
}

// The usual pair: demo app + Loupe pointed at it.
export async function stack({ demoEnv, ...opts } = {}) {
  const demo = await startDemo({ env: demoEnv });
  let loupe;
  try { loupe = await startLoupe({ target: demo.url, ...opts }); } catch (e) { await demo.close(); throw e; }
  return { demo, loupe, close: async () => { await loupe.close(); await demo.close(); } };
}

export async function killAll() { await Promise.all([...procs].map(stop)); }
process.on('exit', () => { for (const p of procs) p.kill('SIGKILL'); });
