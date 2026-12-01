// End-to-end in a real browser: live frames, recording (including ⌘S state capture),
// replay, play flow, comments pinned to elements, multi-select, marquee, undo/redo, stills.
// LOUPE_SHOTS=<dir> saves screenshots along the way.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { stack, launchBrowser } from './harness.mjs';

let s;
let browser;
let page;
let home;
let prof;
const errors = [];
const board = async () => (await s.loupe.api('GET', '/api/board')).board;
const shot = (name) => process.env.LOUPE_SHOTS && page.screenshot({ path: path.join(process.env.LOUPE_SHOTS, `${name}.png`) });
const until = async (fn, ms = 8000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 100));
  }
};

before(async () => {
  s = await stack();
  ({ frames: [home, prof] } = await s.loupe.api('POST', '/api/frames', { frames: [
    { name: 'Home', path: '/', group: 'Home' },
    { name: 'Profile', path: '/profile', group: 'Profile', viewport: 'mobile' },
  ] }));
  browser = await launchBrowser();
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(s.loupe.url);
  await page.waitForSelector('.frame iframe');
  await page.waitForTimeout(1500);
  await shot('01-canvas');
});
after(async () => { await browser?.close(); await s?.close(); });

test('recording a click creates a linked step', async () => {
  const before = (await board()).frames.length;
  await page.click('.row:has-text("Home")');
  await page.waitForTimeout(400);
  await page.keyboard.press('r');
  await page.waitForTimeout(300);
  await page.frameLocator(`iframe[name="${home.id}"]`).locator('button:has-text("See projects")').evaluate((el) => el.click());
  const bd = await until(async () => { const b = await board(); return b.frames.length > before && b; });
  const step = bd.frames.find((f) => f.path === '/projects' && bd.edges.some((e) => e.from === home.id && e.to === f.id));
  assert.ok(step, 'recorded step');
  assert.equal(bd.edges.find((e) => e.to === step.id).label, 'See projects');
  // Continue the flow from the new frame.
  await page.frameLocator(`iframe[name="${step.id}"]`).locator('button:has-text("Add project")').evaluate((el) => el.click());
  const bd2 = await until(async () => { const b = await board(); return b.frames.some((f) => f.path === '/projects/new') && b; });
  assert.equal(bd2.edges.length, 2, 'second step linked');
});

test('⌘S captures a state with no URL, and the live frame replays it', async () => {
  let bd = await board();
  const nw = bd.frames.find((f) => f.path === '/projects/new');
  await page.waitForTimeout(800);
  const input = page.frameLocator(`iframe[name="${nw.id}"]`).locator('input');
  await input.evaluate((el) => {
    el.focus();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(el, 'Loupe');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(700);
  await input.press('Meta+s');
  bd = await until(async () => { const b = await board(); return b.frames.some((f) => f.steps?.length) && b; });
  const cap = bd.frames.find((f) => f.steps?.length);
  assert.equal(cap.path, '/projects/new');
  assert.deepEqual(cap.steps.map((x) => [x.do, x.text]), [['type', 'Loupe']]);
  const replayed = await until(() => page.frameLocator(`iframe[name="${cap.id}"]`).locator('input').inputValue({ timeout: 1000 }).catch(() => null).then((v) => v === 'Loupe' && v), 10000);
  assert.equal(replayed, 'Loupe', 'live frame replayed its steps');
  const capEdge = bd.edges.find((e) => e.to === cap.id);
  assert.equal(capEdge.action?.[0]?.do, 'type', 'edge carries the action to replay');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.keyboard.press('Shift+1');
  await page.waitForTimeout(500);
  await shot('02-recorded');
});

test('play flow runs every step', async () => {
  await page.click('.row:has-text("Home")');
  await page.waitForTimeout(500);
  await page.keyboard.press('p');
  await page.waitForFunction(() => document.querySelector('.pcap')?.textContent.startsWith('Done'), null, { timeout: 45000 })
    .catch(async () => assert.fail(`player stuck at: ${await page.locator('.pcap').textContent()}`));
  assert.match(await page.locator('.pcap').textContent(), /^Done · 4 steps/);
  await shot('04-played');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#player').count(), 0);
});

test('a comment pins to the element you clicked', async () => {
  // Selecting a frame is enough: a click inside it points at an element.
  await page.click('.row:has-text("Profile")');
  await page.waitForTimeout(700);
  await page.frameLocator(`iframe[name="${prof.id}"]`).locator('h1').evaluate((el) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
  });
  await page.waitForSelector('.elpanel .ask textarea');
  await page.locator('.elpanel .ask textarea').fill('Empty profile needs a first action, not "Nothing here yet."');
  await page.click('.elpanel button:has-text("Comment")');
  const bd = await until(async () => { const b = await board(); return b.comments.length && b; });
  const c = bd.comments[0];
  assert.equal(c.element.tag, 'h1');
  assert.match(c.selector, /h1/);
  assert.equal(c.text, 'Empty profile needs a first action, not "Nothing here yet."');
  await page.keyboard.press('Escape');
  await page.waitForSelector(`.pin[data-comment="${c.id}"]`);
  await page.click('.row:has-text("Profile")');
  await page.waitForTimeout(600);
  await shot('03-comment');
});

test('shift-click selects several; arrows nudge them all; ⌘Z undoes, ⇧⌘Z redoes', async () => {
  await page.keyboard.press('Escape');
  await page.click('.row:has-text("Home")');
  await page.click('.row:has-text("Profile")', { modifiers: ['Shift'] });
  assert.equal(await page.locator('#inspector .aside').getByText('2 items', { exact: true }).count(), 1);
  const x0 = Object.fromEntries((await board()).frames.map((f) => [f.id, f.x]));
  await page.locator('#canvas').focus();
  await page.keyboard.press('ArrowRight');
  await until(async () => (await board()).frames.find((f) => f.id === home.id).x === x0[home.id] + 8);
  assert.equal((await board()).frames.find((f) => f.id === prof.id).x, x0[prof.id] + 8);
  await page.keyboard.press('Meta+z');
  await until(async () => (await board()).frames.find((f) => f.id === home.id).x === x0[home.id]);
  assert.equal((await board()).frames.find((f) => f.id === prof.id).x, x0[prof.id], 'one undo step moved both back');
  await page.keyboard.press('Meta+Shift+z');
  await until(async () => (await board()).frames.find((f) => f.id === prof.id).x === x0[prof.id] + 8);
});

test('dragging one of a selection moves all of them, as one undo step', async () => {
  await page.keyboard.press('Shift+1');
  await page.waitForTimeout(700);
  const bd = await board();
  const a = bd.frames.find((f) => f.id === home.id);
  const b = bd.frames.find((f) => f.id === prof.id);
  const box = await page.locator(`.frame[data-id="${home.id}"] .shield`).boundingBox();
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + 90, { steps: 6 });
  await page.mouse.up();
  const moved = await until(async () => { const n = await board(); const na = n.frames.find((f) => f.id === home.id); return na.x !== a.x && n; });
  const dx = moved.frames.find((f) => f.id === home.id).x - a.x;
  const dy = moved.frames.find((f) => f.id === home.id).y - a.y;
  const nb = moved.frames.find((f) => f.id === prof.id);
  assert.deepEqual([nb.x - b.x, nb.y - b.y], [dx, dy], 'both moved by the same amount');
  await page.keyboard.press('Meta+z');
  await until(async () => (await board()).frames.find((f) => f.id === prof.id).x === b.x);
});

test('marquee on empty canvas selects what it touches; Delete removes them; undo restores edges and comments', async () => {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+1');
  await page.waitForTimeout(600);
  const canvas = await page.locator('#canvas').boundingBox();
  // Drag across the whole canvas, starting on an empty corner.
  await page.mouse.move(canvas.x + 6, canvas.y + 6);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 6, canvas.y + canvas.height - 90, { steps: 8 });
  await page.mouse.up();
  const all = await board();
  const n = all.frames.length;
  assert.equal(await page.locator('.frame.sel').count(), n, 'every frame selected');
  await page.keyboard.press('Backspace');
  await until(async () => (await board()).frames.length === 0);
  const empty = await board();
  assert.equal(empty.edges.length, 0);
  assert.equal(empty.comments.length, 0);
  // Let the canvas finish tearing down the live frames, and show the new undo step,
  // before pressing a key (headless Chromium can drop a key pressed mid-teardown).
  await page.waitForFunction((label) => !document.querySelector('.frame') && loupe.state.history.undo === label, `Delete ${n}`);
  await page.keyboard.press('Meta+z');
  const back = await until(async () => { const b = await board(); return b.frames.length === n && b; });
  assert.equal(back.edges.length, all.edges.length);
  assert.equal(back.comments.length, all.comments.length);
  await page.waitForSelector(`.frame[data-id="${home.id}"]`);
});

test('renaming in the inspector is undoable', async () => {
  await page.click('.row:has-text("Home")');
  const name = page.locator('#inspector .field:has-text("Name") input');
  await name.fill('Home renamed');
  await name.press('Enter');
  await until(async () => (await board()).frames.find((f) => f.id === home.id).name === 'Home renamed');
  await page.locator('#canvas').focus();
  await page.keyboard.press('Meta+z');
  await until(async () => (await board()).frames.find((f) => f.id === home.id).name === 'Home');
  await until(async () => (await page.locator('.row:has-text("Home renamed")').count()) === 0); // layers follow the ops stream
});

test('far away, frames are stills at a small size; up close, live within budget', async () => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => { document.querySelector('.zoom').click(); });
  await page.waitForTimeout(400);
  // Zoom far out: everything is a still, served small.
  for (let i = 0; i < 6; i++) { await page.keyboard.press('Meta+-'); }
  const probe = () => page.evaluate(() => ({
    iframes: document.querySelectorAll('.frame iframe').length,
    srcs: [...document.querySelectorAll('.frame .still')].map((i) => i.getAttribute('src')),
    debug: { z: loupe.state.view.z, animating: loupe.state.animating, recs: [...loupe.els].filter(([, r]) => r.kind === 'frame').map(([, r]) => [r.stillW, r.stillUrl?.slice(-6), !!r.iframe]) },
  }));
  const far = await until(async () => { const p = await probe(); return p.iframes === 0 && p.srcs.every((u) => /w=320/.test(u)) && p; }, 5000)
    .catch(async () => assert.fail(`not small stills: ${JSON.stringify(await probe())}`));
  assert.equal(far.iframes, 0);
  await page.click('.row:has-text("Home")');
  await page.waitForSelector(`.frame[data-id="${home.id}"] iframe`, { timeout: 5000 });
  const live = await page.evaluate(() => document.querySelectorAll('.frame iframe').length);
  assert.ok(live >= 1 && live <= 6);
  await shot('05-live');
});

test('no console errors', () => {
  assert.deepEqual(errors, []);
});
