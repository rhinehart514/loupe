// Variations: N agents each build their take on a frame in their own git worktree, running its
// own dev server, side by side on the canvas. Use one: its changes are applied to your checkout
// (uncommitted, for you to review) and every worktree of the set is removed. Discard removes
// them without applying anything.
//
// board.variations = [{ id, frameId, prompt, mode, base, createdAt, items: [{ n, branch,
//   worktree, target, frameId, jobId, status, error }] }]
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { id as newId } from '../store.mjs';

const run = promisify(execFile);
const git = (cwd, ...args) => run('git', args, { cwd, maxBuffer: 64 << 20 }).then((r) => r.stdout);
const BRANCH = 'loupe/var-';

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer().on('error', reject).listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

// How to start the app in a worktree when --dev isn't given: the dev script, by lockfile.
function defaultDev(top) {
  const has = (f) => fs.existsSync(path.join(top, f));
  if (has('pnpm-lock.yaml')) return { install: 'pnpm install --prefer-offline --frozen-lockfile', dev: 'pnpm dev --port {port}' };
  if (has('bun.lockb') || has('bun.lock')) return { install: 'bun install --frozen-lockfile', dev: 'bun run dev --port {port}' };
  if (has('yarn.lock')) return { install: 'yarn install --frozen-lockfile', dev: 'yarn dev --port {port}' };
  if (has('package-lock.json')) return { install: 'npm ci --prefer-offline', dev: 'npm run dev -- --port {port}' };
  return { install: null, dev: null };
}

const sh = (cmd, cwd, env = {}) => spawn(cmd, { cwd, shell: true, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
const tail = (s) => s.trim().split('\n').slice(-4).join(' ').slice(-400);

function exec(cmd, cwd) {
  return new Promise((resolve, reject) => {
    const p = sh(cmd, cwd);
    let out = '';
    p.stdout.on('data', (c) => { out = (out + c).slice(-4000); });
    p.stderr.on('data', (c) => { out = (out + c).slice(-4000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} failed: ${tail(out)}`))));
  });
}

async function waitUp(url, proc, ms = 240000) {
  const t0 = Date.now();
  for (;;) {
    if (proc.exitCode != null) throw new Error(`The dev server exited (${proc.exitCode}): ${tail(proc.log ?? '')}`);
    try {
      const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(3000), redirect: 'manual' });
      if (r.status < 500) return;
    } catch { /* not yet */ }
    if (Date.now() - t0 > ms) throw new Error(`The dev server didn't answer at ${url} within ${ms / 1000}s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

const killTree = (p) => { if (p && p.exitCode == null) { try { process.kill(-p.pid, 'SIGTERM'); } catch { p.kill('SIGTERM'); } } };

export default {
  name: 'variations',
  kinds: { variations: { undoable: false } },

  server({ route, store, jobs, root, dev, startTarget, stopTarget, checkTargets }) {
    const procs = new Map(); // `${variationId}:${n}` -> dev server process
    const vars = () => store.board.variations;
    const find = (vid) => { const v = vars().find((x) => x.id === vid); if (!v) throw new Error(`No variation set ${vid}`); return v; };
    const commit = () => store.commit();

    // A worktree with the app running and a frame on the canvas, then an agent working in it.
    async function bring(v, item, ctx) {
      const set = (patch) => { Object.assign(item, patch); commit(); };
      try {
        set({ status: 'worktree' });
        await git(ctx.top, 'worktree', 'add', '-b', item.branch, item.worktree, v.base);
        const appDir = path.join(item.worktree, ctx.rel);
        for (const f of ctx.envFiles) {
          fs.mkdirSync(path.dirname(path.join(item.worktree, f)), { recursive: true });
          fs.copyFileSync(path.join(ctx.top, f), path.join(item.worktree, f));
        }
        if (ctx.install) { set({ status: 'installing' }); await exec(ctx.install, item.worktree); }
        set({ status: 'starting' });
        const port = await freePort();
        const url = `http://localhost:${port}`;
        const proc = sh(ctx.dev.replaceAll('{port}', String(port)), appDir, { PORT: String(port) });
        proc.log = '';
        proc.on('error', (err) => { proc.log += `\n${err.message}`; }); // exitCode is set; waitUp reports it
        proc.stdout.on('data', (c) => { proc.log = (proc.log + c).slice(-4000); });
        proc.stderr.on('data', (c) => { proc.log = (proc.log + c).slice(-4000); });
        procs.set(`${v.id}:${item.n}`, proc);
        await waitUp(url, proc);
        await startTarget(item.target, url);
        store.board.targets[item.target] = url;
        checkTargets();
        const src = store.frame(v.frameId);
        const f = store.addFrame({
          name: `${src.name} · ${v.mode} ${item.n}`, group: src.group, target: item.target, path: src.path,
          width: src.width, height: src.height, near: src.id, ...(src.steps?.length ? { steps: src.steps } : {}), ...(src.scheme ? { scheme: src.scheme } : {}),
          note: `Variation ${item.n} of ${v.items.length}: ${v.prompt}`,
        });
        set({ frameId: f.id, status: 'working' });
        const job = jobs.start({ kind: 'variation', frameId: f.id, text: v.prompt, cwd: appDir, variation: { n: item.n, of: v.items.length, mode: v.mode, branch: item.branch, sourceFrameId: v.frameId } });
        set({ jobId: job.id });
      } catch (e) {
        set({ status: 'failed', error: e.message });
      }
    }

    // Removes everything Loupe made for one variation. Never touches branches it didn't create.
    async function remove(v, item, top) {
      killTree(procs.get(`${v.id}:${item.n}`));
      procs.delete(`${v.id}:${item.n}`);
      if (item.jobId) jobs.cancel(item.jobId);
      await stopTarget(item.target);
      if (item.frameId) store.remove(item.frameId);
      if (fs.existsSync(item.worktree)) await git(top, 'worktree', 'remove', '--force', item.worktree);
      const exists = await git(top, 'branch', '--list', item.branch);
      if (item.branch.startsWith(BRANCH) && exists.trim()) await git(top, 'branch', '-D', item.branch);
    }

    route('POST', '/api/variations', async ({ body }) => {
      const src = store.frame(body.frameId);
      const prompt = String(body.prompt ?? '').trim();
      if (!prompt) throw new Error('Say what the variations should explore');
      const count = Math.max(1, Math.min(4, Number(body.count) || 3));
      const mode = ['layout', 'style', 'creative'].includes(body.mode) ? body.mode : 'creative';
      let top;
      try { top = (await git(root, 'rev-parse', '--show-toplevel')).trim(); } catch { throw new Error(`${root} isn't a git repo, so there's nothing to branch variations from`); }
      const auto = defaultDev(top);
      const devCmd = dev ?? auto.dev;
      if (!devCmd) throw new Error('No dev script found. Start Loupe with --dev "<command with {port}>"');
      const base = (await git(top, 'rev-parse', 'HEAD')).trim();
      const dirty = (await git(top, 'status', '--porcelain')).trim().length > 0;
      // Untracked .env files aren't in git, and most apps won't start without them.
      const envFiles = (await git(top, 'ls-files', '--others', '--ignored', '--exclude-standard'))
        .split('\n').filter((f) => /(^|\/)\.env[^/]*$/.test(f) && !/node_modules\//.test(f));
      const vid = newId('va');
      const dir = path.join(path.dirname(top), '.loupe-worktrees', path.basename(top));
      const v = {
        id: vid, frameId: src.id, prompt, mode, base, dirty, createdAt: new Date().toISOString(),
        items: Array.from({ length: count }, (_, i) => ({
          n: i + 1, branch: `${BRANCH}${vid.slice(3)}-${i + 1}`, worktree: path.join(dir, `${vid}-${i + 1}`), target: `var-${vid.slice(3)}-${i + 1}`, frameId: null, jobId: null, status: 'queued', error: null,
        })),
      };
      vars().push(v);
      commit();
      // git reports the real path (/private/var on macOS); compare like with like.
      const ctx = { top, rel: path.relative(top, fs.realpathSync(root)), envFiles, install: dev ? null : auto.install, dev: devCmd };
      for (const item of v.items) bring(v, item, ctx);
      return v;
    });

    // Apply one variation's changes to your checkout, uncommitted, then remove the whole set.
    route('POST', '/api/variations/:id/use', async ({ params, body }) => {
      const v = find(params.id);
      const item = v.items.find((x) => x.n === Number(body.n));
      if (!item) throw new Error(`No variation ${body.n}`);
      if (!fs.existsSync(item.worktree)) throw new Error('That worktree is gone');
      const top = (await git(root, 'rev-parse', '--show-toplevel')).trim();
      await git(item.worktree, 'add', '-A');
      const patch = await git(item.worktree, 'diff', '--cached', '--binary', v.base);
      if (!patch.trim()) throw new Error(`Variation ${item.n} has no changes yet`);
      // Working tree only, so your index stays as it was. If your own edits overlap, a
      // three-way merge (which stages the result) is the fallback.
      const apply = (args) => new Promise((resolve) => {
        const p = spawn('git', ['apply', '--whitespace=nowarn', ...args], { cwd: top });
        let err = '';
        p.stderr.on('data', (c) => { err += c; });
        p.on('close', (code) => resolve(code === 0 ? null : err));
        p.stdin.end(patch);
      });
      const failed = (await apply([])) && (await apply(['--3way']));
      if (failed) throw new Error(`Couldn't apply variation ${item.n} to your checkout: ${tail(failed)}. Nothing was removed.`);
      const files = (await git(item.worktree, 'diff', '--cached', '--name-only', v.base)).trim().split('\n').filter(Boolean);
      for (const it of v.items) await remove(v, it, top);
      store.board.variations = vars().filter((x) => x.id !== v.id);
      commit();
      return { used: item.n, files };
    });

    route('POST', '/api/variations/:id/discard', async ({ params }) => {
      const v = find(params.id);
      const top = (await git(root, 'rev-parse', '--show-toplevel')).trim();
      for (const it of v.items) await remove(v, it, top);
      store.board.variations = vars().filter((x) => x.id !== v.id);
      commit();
      return { discarded: v.id };
    });

    // Dev servers stop with Loupe; worktrees stay (they hold the work) until used or discarded.
    return async () => { for (const p of procs.values()) killTree(p); };
  },

  mcp({ tool, call, text, z }) {
    tool('loupe_variations', {
      title: 'Explore variations of a frame',
      description: 'Start 1–4 agents, each in its own git worktree with its own dev server, making a different take on a frame. Each lands as a live frame below the original. mode: layout (structure), style (type, color, spacing), creative (anything). Read progress with loupe_board (variations).',
      inputSchema: { frameId: z.string(), prompt: z.string(), count: z.number().int().min(1).max(4).optional(), mode: z.enum(['layout', 'style', 'creative']).optional() },
    }, async (a) => text(await call('POST', '/api/variations', a)));

    tool('loupe_use_variation', {
      title: 'Use a variation',
      description: 'Apply one variation\'s changes to the main checkout (uncommitted, for review), then remove every worktree, branch, dev server and frame of that set.',
      inputSchema: { id: z.string().describe('Variation set id (va_…)'), n: z.number().int() },
    }, async ({ id, n }) => text(await call('POST', `/api/variations/${id}/use`, { n })));

    tool('loupe_discard_variations', {
      title: 'Discard variations',
      description: 'Remove a variation set: its worktrees, branches, dev servers and frames. Nothing is applied.',
      inputSchema: { id: z.string() },
    }, async ({ id }) => text(await call('POST', `/api/variations/${id}/discard`, {})));
  },
};
