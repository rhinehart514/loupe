// Tokens: read the app's CSS custom properties with where they're declared, preview an edit in
// live frames, write it to the stylesheet, and revert.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stack, launchBrowser } from './harness.mjs';

const DEMO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo');
let s;
let browser;
let page;
let root;
let f;
const css = () => fs.readFileSync(path.join(root, 'tokens.css'), 'utf8');

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-tokens-'));
  for (const x of ['server.mjs', 'tokens.css']) fs.copyFileSync(path.join(DEMO, x), path.join(root, x));
  s = await stack({ root, demoEnv: { DEMO_ROOT: root } });
  ({ frames: [f] } = await s.loupe.api('POST', '/api/frames', { frames: [{ name: 'Home', path: '/', group: 'Home' }] }));
  browser = await launchBrowser();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(s.loupe.url);
  await page.waitForSelector('.frame iframe');
});
after(async () => { await browser?.close(); await s?.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('tokens come back resolved, typed, and paired with their declaration', async () => {
  const { tokens } = await s.loupe.api('GET', `/api/tokens/${f.id}`);
  const by = Object.fromEntries(tokens.map((t) => [t.name, t]));
  assert.equal(by['--accent'].kind, 'color');
  assert.equal(by['--accent'].resolved, 'rgb(20, 20, 20)');
  assert.deepEqual([by['--accent'].source.file, by['--accent'].source.line, by['--accent'].source.selector], ['tokens.css', 2, ':root']);
  assert.equal(by['--radius'].kind, 'size');
  assert.equal(by['--space-0'].kind, 'number');
  assert.equal(by['--button-bg'].alias.name, '--accent', 'an alias points at where the value lives');
  assert.equal(by['--button-bg'].alias.source.line, 2);
});

test('setting a token rewrites only its value, and undo puts it back', async () => {
  const before = css();
  const r = await s.loupe.api('POST', '/api/tokens', { name: '--space-0', value: '4px' });
  assert.match(css(), /^ {2}--space-0: 4px;$/m);
  await s.loupe.api('POST', '/api/tokens', r.undo);
  assert.equal(css(), before);
  await assert.rejects(s.loupe.api('POST', '/api/tokens', { name: '--nope', value: '1px' }), /isn't declared/);
  await assert.rejects(s.loupe.api('POST', '/api/tokens', { name: '--radius', value: '1px; color: red' }), /without ;/);
});

test('Tokens tab: typing previews in the live frame, Enter writes the stylesheet', async () => {
  await page.click('[data-tab="tokens"]');
  // Editing the alias writes the token it points at.
  const alias = page.locator('#tokens input[aria-label="--button-bg"]');
  await alias.waitFor();
  await alias.fill('#0a0a0a');
  await alias.press('Enter');
  await page.waitForFunction(() => document.querySelector('#toasts')?.textContent.includes('--accent → #0a0a0a'));
  assert.match(css(), /^ {2}--accent: #0a0a0a;$/m);
  assert.match(css(), /^ {2}--button-bg: var\(--accent\);$/m, 'the alias is untouched');
  const input = page.locator('#tokens input[aria-label="--accent"]');
  await input.waitFor();
  await input.fill('#2f6bff');
  const button = page.frameLocator(`iframe[name="${f.id}"]`).locator('button');
  assert.equal(await button.evaluate((b) => getComputedStyle(b).backgroundColor), 'rgb(47, 107, 255)', 'previewed before saving');
  assert.match(css(), /--accent: #0a0a0a;/, 'not written yet');
  await input.press('Enter');
  await page.waitForFunction(() => document.querySelector('#toasts')?.textContent.includes('--accent → #2f6bff'));
  assert.match(css(), /^ {2}--accent: #2f6bff;$/m);
});

test('a token written from the canvas is one ⌘Z; an agent\'s write is not in history', async () => {
  const before = css();
  const human = (body) => page.evaluate((b) => fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-loupe-actor': 'human' }, body: JSON.stringify(b) }).then((r) => r.json()), body);
  await human({ name: '--radius', value: '14px' });
  assert.match(css(), /^ {2}--radius: 14px;$/m);
  await s.loupe.api('POST', '/api/tokens', { name: '--space-0', value: '6px' }); // agent
  assert.equal((await s.loupe.api('GET', '/api/history')).undo, 'Change --radius');
  await s.loupe.api('POST', '/api/undo', {});
  assert.doesNotMatch(css(), /--radius: 14px/);
  assert.match(css(), /^ {2}--space-0: 6px;$/m, 'the agent\'s change survives your undo');
  await s.loupe.api('POST', '/api/redo', {});
  assert.match(css(), /^ {2}--radius: 14px;$/m);
  await s.loupe.api('POST', '/api/undo', {});
  await s.loupe.api('POST', '/api/tokens', { name: '--space-0', value: before.match(/--space-0: ([^;]+);/)[1] });
  assert.equal(css(), before);
});
