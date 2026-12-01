// ⌘P command palette and ⌘F find: type to filter, Enter runs or goes there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { stack, launchBrowser } from './harness.mjs';

let s;
let browser;
let page;
let frames;
before(async () => {
  s = await stack();
  ({ frames } = await s.loupe.api('POST', '/api/frames', { frames: [
    { name: 'Home', path: '/', group: 'Home' },
    { name: 'Projects list', path: '/projects', group: 'Projects' },
  ] }));
  await s.loupe.api('POST', '/api/comments', { frameId: frames[1].id, text: 'Cards feel cramped' });
  browser = await launchBrowser();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(s.loupe.url);
  await page.waitForSelector('.frame');
});
after(async () => { await browser?.close(); await s?.close(); });

test('⌘F finds a frame by a fuzzy name and goes to it', async () => {
  await page.click('#canvas', { position: { x: 5, y: 5 } });
  await page.keyboard.press('Meta+f');
  await page.waitForSelector('.palette input');
  await page.keyboard.type('prjl');
  const rows = await page.locator('.palette-row').allTextContents();
  assert.match(rows[0], /Projects list/);
  assert.ok(!rows.some((r) => r.startsWith('Action')), 'find lists no actions');
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => loupe.state.sel === id, frames[1].id);
  assert.equal(await page.locator('.palette').count(), 0);
});

test('⌘P runs an action; notes are listed too; Esc closes', async () => {
  await page.keyboard.press('Meta+p');
  await page.keyboard.type('hand');
  assert.match(await page.locator('.palette-row[aria-selected="true"]').textContent(), /Hand/);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => loupe.state.tool === 'hand');
  await page.keyboard.press('Meta+p');
  await page.keyboard.type('cramped');
  assert.match(await page.locator('.palette-row').first().textContent(), /Note.*Cards feel cramped/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.palette').count(), 0);
});

test('⌘P lists the drawing tools that left the toolbar, and runs them', async () => {
  await page.keyboard.press('Meta+p');
  await page.keyboard.type('draw a rect');
  const row = page.locator('.palette-row[aria-selected="true"]');
  assert.match(await row.textContent(), /Draw a rectangle/);
  assert.equal(await row.locator('kbd').textContent(), 'B');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => loupe.state.tool === 'rect');
  await page.keyboard.press('Meta+p');
  const all = await page.locator('.palette-row').allTextContents();
  for (const label of ['Draw an ellipse', 'Draw a line', 'Draw text', 'Draw with the pen']) assert.ok(all.some((r) => r.includes(label)), label);
  await page.keyboard.press('Escape');
});
