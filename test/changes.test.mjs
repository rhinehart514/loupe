// Change notes: an outside edit to the repo (an agent in your terminal) leaves one "Changed by
// code" note on each frame whose still visibly changed, with before/after stills, and stays
// quiet when nothing visible changed or the canvas made the edit itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stack } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEMO = path.join(HERE, '..', 'demo');
const HOOK = fs.readFileSync(path.join(HERE, '..', 'src', 'server.mjs'), 'utf8').includes('onApi');

const until = async (fn, ms = 30000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 200)); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let s;
let root;
let home;
let profile;
const board = () => s.loupe.api('GET', '/api/board');
const notes = async (fid) => (await board()).board.comments.filter((c) => c.frameId === fid && c.text.startsWith('Changed by code'));
const setAccent = (v) => {
  const file = path.join(root, 'tokens.css');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/--accent: [^;]+;/, `--accent: ${v};`));
};
// A burst is judged once Profile's still is retaken twice: the repo watch's refresh, then the
// reload this feature compares against.
const judged = async (v0) => until(async () => ((await board()).snaps[profile.id] ?? 0) >= v0 + 2);

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-changes-'));
  for (const x of ['server.mjs', 'tokens.css']) fs.copyFileSync(path.join(DEMO, x), path.join(root, x));
  fs.writeFileSync(path.join(root, 'notes.txt'), 'first\n');
  s = await stack({ root, demoEnv: { DEMO_ROOT: root } });
  ({ frames: [home, profile] } = await s.loupe.api('POST', '/api/frames', { frames: [{ name: 'Home', path: '/', group: 'Home' }, { name: 'Profile', path: '/profile', group: 'Profile' }] }));
  // Both show as stills on the canvas.
  for (const f of [home, profile]) assert.ok((await s.loupe.api('GET', `/api/snap/${f.id}`)).length > 1000);
  await s.loupe.api('POST', '/api/interest', { ids: [home.id, profile.id] });
});
after(async () => { await s?.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('an outside token edit notes the frame it changed, with before and after stills, and not the one it did not', async () => {
  const v0 = (await board()).snaps[profile.id];
  setAccent('#2f6bff');
  const [n] = await until(async () => { const x = await notes(home.id); return x.length && x; });
  assert.equal(n.author, 'agent');
  assert.equal(n.status, 'open');
  assert.equal(n.text, 'Changed by code: tokens.css');
  assert.equal(n.selector, null);
  assert.ok(n.dx < 40 && n.dy < 40, 'pinned at the top-left');
  for (const u of [n.images.before, n.images.after]) {
    const img = await s.loupe.api('GET', u);
    assert.ok(Buffer.isBuffer(img) && img.length > 1000, `${u} serves an image`);
  }
  await judged(v0);
  assert.equal((await notes(profile.id)).length, 0, 'Profile has no button: nothing visible changed');
});

test('a change to a file that renders nothing leaves no note', async () => {
  const v0 = (await board()).snaps[profile.id];
  fs.writeFileSync(path.join(root, 'notes.txt'), 'second\n');
  await judged(v0);
  const [n] = await notes(home.id);
  assert.equal(n.replies.length, 0);
  assert.equal((await notes(profile.id)).length, 0);
});

test('another visible change replies on the open note instead of adding one', async () => {
  const first = (await notes(home.id))[0];
  setAccent('#d92d20');
  const n = await until(async () => { const [x] = await notes(home.id); return x.replies.length && x; });
  assert.equal((await notes(home.id)).length, 1);
  assert.equal(n.replies[0].author, 'agent');
  assert.equal(n.replies[0].text, 'Changed by code: tokens.css');
  assert.ok(n.replies[0].images.before && n.replies[0].images.after);
  assert.equal(n.images.before, first.images.before, 'the thread keeps the first before');
  assert.equal(n.images.after, n.replies[0].images.after);
});

test('a token edit from the canvas itself leaves no note', { skip: !HOOK && 'needs ctx.onApi in src/server.mjs' }, async () => {
  const replies = (await notes(home.id))[0].replies.length;
  const res = await fetch(`${s.loupe.url}/api/tokens`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-loupe-actor': 'human' }, body: JSON.stringify({ name: '--accent', value: '#067647' }) });
  assert.ok(res.ok);
  await wait(9000);
  assert.equal((await notes(home.id))[0].replies.length, replies);
});
