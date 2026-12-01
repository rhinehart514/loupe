// Agent jobs: every answer lands in a note, each code job records exactly its own patch (so it
// can be reviewed and reverted), and its Claude Code session can be continued in a terminal.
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
const until = async (fn, ms = 30000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 100)); } };
const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');

let dir;
let repo;
let demo;
let loupe;
let frame;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-jobs-'));
  repo = path.join(dir, 'app');
  fs.mkdirSync(repo);
  for (const f of ['server.mjs', 'tokens.css']) fs.copyFileSync(path.join(HERE, '..', 'demo', f), path.join(repo, f));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  demo = await startDemo({ env: { DEMO_ROOT: repo } });
  // The board lives inside the repo (the default), so its own writes must stay out of patches.
  loupe = await startLoupe({ target: demo.url, root: repo, board: path.join(repo, '.loupe'), env: { LOUPE_CLAUDE: path.join(HERE, 'fixtures', 'fake-claude.mjs') } });
  ({ frames: [frame] } = await loupe.api('POST', '/api/frames', { frames: [{ name: 'Home', path: '/', group: 'Home' }] }));
});
after(async () => { await loupe?.close(); await demo?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const board = async () => (await loupe.api('GET', '/api/board')).board;
const ended = (id) => until(async () => { const b = await board(); const j = b.jobs.find((x) => x.id === id); return j.status !== 'running' && { b, j }; });

test('asking about a frame leaves a note, and the answer lands in it, unread', async () => {
  const job = await loupe.api('POST', '/api/jobs', { kind: 'ask', frameId: frame.id, text: 'What is on this screen?' });
  assert.equal(job.title, 'What is on this screen?');
  const { b, j } = await ended(job.id);
  assert.equal(j.status, 'done');
  const c = b.comments.find((x) => x.id === j.commentId);
  assert.ok(c, 'the job is linked to a new note');
  assert.deepEqual([c.frameId, c.dx, c.dy, c.author, c.text], [frame.id, 24, 24, 'you', 'What is on this screen?']);
  assert.deepEqual(c.replies.map((r) => [r.author, r.text]), [['agent', 'done']]);
  assert.equal(c.status, 'resolved');
  assert.equal(c.seen, false, 'unread until opened');
  assert.deepEqual(j.files, [], 'no files changed');
});

test('a job without a frame makes no note', async () => {
  const before = (await board()).comments.length;
  const job = await loupe.api('POST', '/api/jobs', { kind: 'ask', text: 'Anything' });
  const { b, j } = await ended(job.id);
  assert.equal(j.commentId, null);
  assert.equal(b.comments.length, before);
});

test('a failed job leaves its error in the note, which stays open', async () => {
  const c = await loupe.api('POST', '/api/comments', { frameId: frame.id, text: '  FAKE_FAIL please  ' });
  const job = await loupe.api('POST', '/api/jobs', { kind: 'fix', frameId: frame.id, commentId: c.id });
  assert.equal(job.title, 'FAKE_FAIL please', 'a fix is titled with the note');
  const { b, j } = await ended(job.id);
  assert.equal(j.status, 'failed');
  const note = b.comments.find((x) => x.id === c.id);
  assert.deepEqual(note.replies.map((r) => [r.author, r.text]), [['agent', 'Failed: It broke']]);
  assert.equal(note.status, 'open');
});

test('a code job records only its own changes, keeps the session, and reverts exactly them', async () => {
  // Your own uncommitted work before the job starts must not end up in its patch.
  fs.writeFileSync(path.join(repo, 'server.mjs'), `${read('server.mjs')}// mine\n`);
  fs.writeFileSync(path.join(repo, 'mine.txt'), 'mine\n');
  const accentBefore = read('tokens.css');

  const job = await loupe.api('POST', '/api/jobs', { kind: 'ask', frameId: frame.id, text: 'Make the accent purple' });
  const { b, j } = await ended(job.id);
  assert.equal(j.status, 'done');
  assert.equal(j.sessionId, 'fake-session-1');
  assert.equal(fs.realpathSync(j.cwd), fs.realpathSync(repo));
  assert.deepEqual(j.files.sort(), ['agent-added.txt', 'tokens.css'], 'only what the job changed: not your edits, not the board');
  assert.match(b.comments.find((x) => x.id === j.commentId).replies[0].text, /Made the accent purple/);
  assert.match(read('tokens.css'), /--accent: #7c3aed;/);
  assert.match(git(repo, 'status', '--porcelain'), /^\?\? agent-added\.txt$/m);
  assert.equal(git(repo, 'diff', '--cached', '--name-only').trim(), '', 'nothing staged');

  const patch = await (await fetch(`${loupe.url}/api/jobs/${j.id}/patch`)).text();
  assert.match(patch, /\+.*--accent: #7c3aed;/);
  assert.doesNotMatch(patch, /mine|board\.json/);
  assert.ok(fs.existsSync(path.join(repo, '.loupe', 'patches', `${j.id}.patch`)), 'the patch is on disk, not in board.json');

  const r = await loupe.api('POST', `/api/jobs/${j.id}/revert`, {});
  assert.equal(r.reverted, true);
  assert.equal(read('tokens.css'), accentBefore);
  assert.ok(!fs.existsSync(path.join(repo, 'agent-added.txt')), 'files it added are removed');
  assert.match(read('server.mjs'), /\/\/ mine\n$/, 'your edits stay');
  assert.ok(fs.existsSync(path.join(repo, 'mine.txt')));
  assert.equal(git(repo, 'diff', '--cached', '--name-only').trim(), '', 'nothing staged');
  await assert.rejects(loupe.api('POST', `/api/jobs/${j.id}/revert`, {}), /Already reverted/);
});

test('reverting after the files changed again changes nothing and says why', async () => {
  const job = await loupe.api('POST', '/api/jobs', { kind: 'ask', frameId: frame.id, text: 'Make the accent purple again' });
  const { j } = await ended(job.id);
  fs.writeFileSync(path.join(repo, 'tokens.css'), read('tokens.css').replace('--accent: #7c3aed;', '--accent: #000000;'));
  const now = read('tokens.css');
  await assert.rejects(loupe.api('POST', `/api/jobs/${j.id}/revert`, {}), /Couldn't revert.*Nothing was changed/s);
  assert.equal(read('tokens.css'), now);
  assert.ok(fs.existsSync(path.join(repo, 'agent-added.txt')), 'all or nothing');
  assert.notEqual((await board()).jobs.find((x) => x.id === j.id).reverted, true);
});
