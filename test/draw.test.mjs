// Drawing: the trimmed toolbar, shapes from tools and the API, resize, text editing, SVG export,
// and the shared selection, delete and undo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { stack, launchBrowser } from './harness.mjs';

let s;
let browser;
let page;
const board = async () => (await s.loupe.api('GET', '/api/board')).board;
const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 100)); } };
// A point on screen for a board coordinate. Shapes go right of the frame (x ≥ 1450), which the
// view is zoomed out to show.
const at = (x, y) => page.evaluate(([bx, by]) => { const r = document.getElementById('canvas').getBoundingClientRect(); const v = loupe.state.view; return { x: r.left + v.x + bx * v.z, y: r.top + v.y + by * v.z }; }, [x, y]);

before(async () => {
  s = await stack();
  await s.loupe.api('POST', '/api/frames', { frames: [{ name: 'Home', path: '/', group: 'Home' }] });
  browser = await launchBrowser();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(s.loupe.url);
  await page.waitForSelector('.frame');
  await page.waitForTimeout(800);
  const c = await page.locator('#canvas').boundingBox();
  await page.mouse.move(c.x + 40, c.y + 40);
  await page.keyboard.down('Meta');
  await page.mouse.wheel(0, 70); // ⌘-scroll zooms out around the pointer
  await page.keyboard.up('Meta');
  await page.waitForTimeout(600);
  const p = await at(2100, 800);
  const box = await page.locator('#canvas').boundingBox();
  assert.ok(p.x < box.x + box.width - 260 && p.y < box.y + box.height - 80, `drawing area on screen (${JSON.stringify(p)})`);
});
after(async () => { await browser?.close(); await s?.close(); });

test('the toolbar holds only the sticky note and the arrow; other shapes stay on their keys', async () => {
  const labels = await page.locator('#toolbar button.tool').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));
  assert.ok(labels.includes('Sticky note') && labels.includes('Arrow'), labels.join(', '));
  for (const gone of ['Rectangle', 'Ellipse', 'Line', 'Text', 'Pen']) assert.ok(!labels.includes(gone), `${gone} is not in the toolbar`);
  await page.click('#toolbar button[aria-label="Sticky note"]');
  assert.equal(await page.evaluate(() => loupe.state.tool), 'note');
  await page.keyboard.press('Escape');
  for (const [key, tool] of [['o', 'ellipse'], ['l', 'line'], ['d', 'path']]) {
    await page.keyboard.press(key);
    assert.equal(await page.evaluate(() => loupe.state.tool), tool, `${key} selects ${tool}`);
    await page.keyboard.press(key);
    assert.equal(await page.evaluate(() => loupe.state.tool), 'move');
  }
});

test('the API validates shapes and SVG export escapes what it is given', async () => {
  await assert.rejects(s.loupe.api('POST', '/api/shapes', { type: 'star', x: 0, y: 0 }), /type must be one of/);
  const { shapes: [r] } = await s.loupe.api('POST', '/api/shapes', { type: 'rect', x: -400, y: 0, fill: 'blue' });
  await s.loupe.api('PATCH', `/api/items/${r.id}`, { fill: '"/><script>alert(1)</script>' });
  const svg = (await (await fetch(`${s.loupe.url}/api/shapes/svg?ids=${r.id}`)).text());
  assert.match(svg, /^<svg[^>]*><rect /);
  assert.ok(!svg.includes('<script'), 'escaped');
  await s.loupe.api('DELETE', `/api/items/${r.id}`);
});

test('draw a rectangle, resize it, delete it and undo', async () => {
  await page.keyboard.press('b');
  const a = await at(1500, 100);
  const b = await at(1700, 220);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  const rect = await until(async () => (await board()).shapes.find((x) => x.type === 'rect'));
  assert.ok(Math.abs(rect.width - 200) <= 2 && Math.abs(rect.height - 120) <= 2, `${rect.width}×${rect.height}`);
  assert.equal(await page.evaluate(() => loupe.state.tool), 'move', 'back to Move after drawing');
  await page.waitForSelector(`.shape[data-id="${rect.id}"] .handle[data-handle="se"]`);
  const se = await page.locator(`.shape[data-id="${rect.id}"] .handle[data-handle="se"]`).boundingBox();
  const to = await at(rect.x + 300, rect.y + 200);
  await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  const resized = await until(async () => { const x = (await board()).shapes.find((q) => q.id === rect.id); return Math.abs(x.width - 300) <= 8 && x; });
  assert.ok(Math.abs(resized.height - 200) <= 8);
  await page.keyboard.press('Backspace');
  await until(async () => !(await board()).shapes.some((q) => q.id === rect.id));
  await page.waitForFunction(() => loupe.state.history.canUndo);
  await page.keyboard.press('Meta+z');
  await until(async () => (await board()).shapes.some((q) => q.id === rect.id));
});

test('text: click to place, type, ⌘Enter to finish', async () => {
  await page.keyboard.press('t');
  const p = await at(1500, 400);
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('.shape.editing');
  await page.keyboard.type('Hero needs one action');
  await page.keyboard.press('Meta+Enter');
  const t = await until(async () => (await board()).shapes.find((x) => x.type === 'text' && x.text === 'Hero needs one action'));
  assert.ok(t);
});

test('arrow keeps its points; a sticky note takes text and has no agent button', async () => {
  await page.keyboard.press('a');
  const a = await at(1500, 600);
  const b = await at(1650, 680);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  const arrow = await until(async () => (await board()).shapes.find((x) => x.type === 'arrow'));
  assert.deepEqual(arrow.points[0], [0, 0]);
  assert.ok(Math.abs(arrow.points[1][0] - 150) <= 2 && Math.abs(arrow.points[1][1] - 80) <= 2);

  await page.keyboard.press('n');
  const p = await at(1800, 600);
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('.shape.editing');
  await page.keyboard.type('Try a warmer empty state');
  await page.keyboard.press('Meta+Enter');
  const note = await until(async () => (await board()).shapes.find((x) => x.type === 'note' && x.text === 'Try a warmer empty state'));
  await page.waitForSelector('#inspector button:has-text("Copy SVG")');
  assert.equal(await page.locator('#inspector button:has-text("Send to agent")').count(), 0);
  const res = await fetch(`${s.loupe.url}/api/shapes/${note.id}/send`, { method: 'POST' });
  assert.equal(res.ok, false, 'the send route is gone');
});

test('a marquee selects shapes with everything else, and they export together', async () => {
  const a = await at(1450, 50);
  const b = await at(2100, 800);
  await page.keyboard.press('Escape');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  const n = (await board()).shapes.length;
  assert.equal(await page.evaluate(() => loupe.state.selection.size), n);
  await page.waitForSelector('#inspector button:has-text("Download SVG")');
});
