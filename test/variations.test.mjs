// Variations: each in its own git worktree with its own dev server and agent; use one (applied
// to the checkout, uncommitted) or discard; either way Loupe removes everything it made.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDemo, startLoupe } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const until = async (fn, ms = 60000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 200)); } };

let dir;
let repo;
let demo;
let loupe;
let frame;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-var-'));
  repo = path.join(dir, 'app');
  fs.mkdirSync(repo);
  for (const f of ['server.mjs', 'tokens.css']) fs.copyFileSync(path.join(HERE, '..', 'demo', f), path.join(repo, f));
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env.local\n');
  fs.writeFileSync(path.join(repo, '.env.local'), 'SECRET=1\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  demo = await startDemo({ env: { DEMO_ROOT: repo } });
  loupe = await startLoupe({ target: demo.url, root: repo, env: { LOUPE_CLAUDE: path.join(HERE, 'fixtures', 'fake-claude.mjs') }, args: ['--dev', 'node server.mjs --port {port}'] });
  ({ frames: [frame] } = await loupe.api('POST', '/api/frames', { frames: [{ name: 'Home', path: '/', group: 'Home' }] }));
});
after(async () => { await loupe?.close(); await demo?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const board = async () => (await loupe.api('GET', '/api/board')).board;
const ready = (id) => until(async () => {
  const b = await board();
  const v = b.variations.find((x) => x.id === id);
  if (v.items.some((i) => i.status === 'failed')) throw new Error(JSON.stringify(v.items));
  const done = v.items.every((i) => i.jobId && b.jobs.find((j) => j.id === i.jobId)?.status === 'done');
  return done && v;
});

test('variations run side by side in their own worktrees, and using one applies it to the checkout', async () => {
  const v = await loupe.api('POST', '/api/variations', { frameId: frame.id, prompt: 'Try accents', count: 2, mode: 'style' });
  const done = await ready(v.id);
  const b = await board();
  for (const it of done.items) {
    assert.ok(fs.existsSync(path.join(it.worktree, '.env.local')), 'untracked .env files are copied');
    const f = b.frames.find((x) => x.id === it.frameId);
    assert.equal(f.target, it.target);
    const proxy = (await loupe.api('GET', '/api/targets'))[it.target].proxy;
    const css = await (await fetch(`${proxy}/tokens.css`)).text();
    assert.match(css, it.n === 1 ? /#e11d48/ : /#2563eb/, `variation ${it.n} serves its own code`);
  }
  assert.match(fs.readFileSync(path.join(repo, 'tokens.css'), 'utf8'), /--accent: #141414;/, 'the checkout is untouched while exploring');

  const r = await loupe.api('POST', `/api/variations/${v.id}/use`, { n: 2 });
  assert.deepEqual(r.files, ['tokens.css']);
  assert.match(fs.readFileSync(path.join(repo, 'tokens.css'), 'utf8'), /--accent: #2563eb;/);
  assert.match(git(repo, 'status', '--porcelain'), /^ M tokens\.css$/m, 'applied, not committed');
  const after = await board();
  assert.equal(after.variations.length, 0);
  assert.equal(after.frames.length, 1, 'variation frames removed');
  assert.deepEqual(Object.keys(after.targets), ['main']);
  for (const it of done.items) assert.ok(!fs.existsSync(it.worktree), 'worktree removed');
  assert.equal(git(repo, 'branch', '--list', 'loupe/var-*').trim(), '', 'branches removed');
  git(repo, 'checkout', '--', 'tokens.css');
});

test('discarding removes everything and applies nothing', async () => {
  const v = await loupe.api('POST', '/api/variations', { frameId: frame.id, prompt: 'Another', count: 1, mode: 'layout' });
  const done = await ready(v.id);
  await loupe.api('POST', `/api/variations/${v.id}/discard`, {});
  assert.equal(git(repo, 'status', '--porcelain').trim(), '');
  assert.ok(!fs.existsSync(done.items[0].worktree));
  assert.equal(git(repo, 'branch', '--list', 'loupe/var-*').trim(), '');
  assert.equal((await board()).frames.length, 1);
});

test('asking for variations of a repo without git says so', async () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-nogit-'));
  const l2 = await startLoupe({ target: demo.url, root: plain, args: ['--dev', 'x {port}'] });
  try {
    const { frames: [f] } = await l2.api('POST', '/api/frames', { frames: [{ path: '/' }] });
    await assert.rejects(l2.api('POST', '/api/variations', { frameId: f.id, prompt: 'x' }), /isn't a git repo/);
  } finally { await l2.close(); fs.rmSync(plain, { recursive: true, force: true }); }
});
