// Frame signals: broken frames (what the page threw, an error status) for the canvas and for
// agents, a code change that visibly changes a frame (flash, and the still from before), and
// Tab to the next thing that needs you.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stack, launchBrowser } from './harness.mjs';
import { whereFrom } from '../src/features/signals.mjs';

const DEMO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo');
let s;
let root;
let browser;
let page;
let home;
let broken;
let down;
const until = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 150)); } };
const signals = () => s.loupe.api('GET', '/api/signals');

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-signals-'));
  for (const x of ['server.mjs', 'tokens.css']) fs.copyFileSync(path.join(DEMO, x), path.join(root, x));
  s = await stack({ root, demoEnv: { DEMO_ROOT: root } });
  ({ frames: [home, broken, down] } = await s.loupe.api('POST', '/api/frames', { frames: [
    { name: 'Home', path: '/', group: 'Signals' },
    { name: 'Broken', path: '/broken', group: 'Signals' },
    { name: 'Server error', path: '/500', group: 'Signals' },
  ] }));
});
after(async () => { await browser?.close(); await s?.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('a stack line in the repo becomes a file and line; others are skipped', () => {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'Page.tsx'), 'x');
  const stackText = [
    'Error: nope',
    '    at render (http://127.0.0.1:4401/node_modules/react-dom/cjs/x.js:10:5)',
    '    at Page (webpack-internal:///(app-pages-browser)/./src/Page.tsx:12:9)',
  ].join('\n');
  assert.deepEqual(whereFrom(stackText, root), { file: 'src/Page.tsx', line: 12 });
  assert.equal(whereFrom('at x (http://127.0.0.1:4401/missing.js:1:1)', root), null);
  assert.equal(whereFrom('at x (/etc/passwd:1:1)', root), null, 'never outside the repo');
});

test('stills mark broken frames: what the page threw, and an error status', async () => {
  for (const f of [home, broken, down]) await s.loupe.api('GET', `/api/snap/${f.id}`);
  const { errors } = await until(async () => { const v = await signals(); return v.errors[broken.id] && v.errors[down.id] && v; });
  assert.equal(errors[broken.id].source, 'page');
  assert.match(errors[broken.id].message, /Broken on purpose/);
  assert.equal(errors[down.id].source, 'status');
  assert.match(errors[down.id].message, /HTTP 500/);
  assert.equal(errors[home.id], undefined, 'a working frame is not broken');
  const { issues } = await s.loupe.api('GET', `/api/check/${broken.id}`);
  assert.equal(issues[0].kind, 'broken', 'loupe_check leads with it');
});

test('the canvas: Error tag, the panel with a fix ready, Tab to it', async () => {
  browser = await launchBrowser();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(s.loupe.url);
  await page.waitForSelector(`.frame[data-id="${broken.id}"] .label .tag.err`);
  assert.equal(await page.locator(`.frame[data-id="${broken.id}"] .body.broken`).count(), 1);
  assert.equal(await page.locator(`.frame[data-id="${home.id}"] .tag.err`).count(), 0);

  await page.click(`.frame[data-id="${broken.id}"] .label .tag.err`);
  await page.waitForSelector('.errpanel');
  assert.match(await page.locator('.errpanel .errmsg').textContent(), /Broken on purpose/);
  assert.match(await page.locator('.errpanel textarea').inputValue(), /^Fix this error on Broken \(\/broken\)/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.errpanel', { state: 'detached' });

  await page.click('#canvas', { position: { x: 5, y: 5 } }); // nothing selected, focus on the canvas
  await page.keyboard.press('Tab');
  await page.waitForSelector('.errpanel');
  const first = await page.locator('.errpanel .errmsg').textContent();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await page.waitForSelector('.errpanel');
  const second = await page.locator('.errpanel .errmsg').textContent();
  assert.notEqual(first, second, 'Tab moves on to the other broken frame');
});

test('a code change that changes a frame flashes it, and keeps the still from before', async () => {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // Zoom out so every frame is a still the server refreshes on a code change.
  await page.keyboard.press('Shift+1');
  await page.evaluate(() => { for (let i = 0; i < 3; i += 1) document.dispatchEvent(new KeyboardEvent('keydown', { key: '-', metaKey: true })); });
  await until(async () => (await page.locator('.frame iframe').count()) === 0);
  await page.waitForTimeout(800); // the canvas tells the server which stills it shows
  await assert.rejects(s.loupe.api('GET', `/api/snap/${home.id}/previous`), /No earlier still/);

  const flashed = page.waitForSelector(`.frame[data-id="${home.id}"] .body.changed`, { timeout: 20000 });
  fs.writeFileSync(path.join(root, 'tokens.css'), fs.readFileSync(path.join(root, 'tokens.css'), 'utf8').replace('--accent: #141414', '--accent: #e5484d'));
  await flashed;
  const { changed, errors } = await signals();
  assert.ok(changed[home.id], 'the changed frame is listed for agents');
  assert.equal(changed[broken.id], undefined, 'a frame that looks the same is not');
  assert.ok(errors[broken.id], 'still broken after the recheck');
  const prev = await s.loupe.api('GET', `/api/snap/${home.id}/previous`);
  assert.ok(Buffer.isBuffer(prev) && prev.length > 1000);

  await page.locator(`.frame[data-id="${home.id}"]`).hover();
  await page.keyboard.down('\\');
  await page.waitForSelector(`.frame[data-id="${home.id}"] img.before`);
  assert.equal(await page.locator(`.frame[data-id="${home.id}"] .tag.before`).count(), 1);
  await page.keyboard.up('\\');
  await page.waitForSelector(`.frame[data-id="${home.id}"] img.before`, { state: 'detached' });
});

test('a frame that stops throwing loses its Error tag', async () => {
  await s.loupe.api('PATCH', `/api/items/${broken.id}`, { path: '/profile' });
  await s.loupe.api('GET', `/api/snap/${broken.id}`);
  await until(async () => !(await signals()).errors[broken.id]);
  await page.waitForSelector(`.frame[data-id="${broken.id}"] .tag.err`, { state: 'detached' });
});
