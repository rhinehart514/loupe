// End-to-end: canvas loads live frames, recording creates linked steps, comments pin to elements.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const exe = process.env.LOUPE_CHROMIUM ?? `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1217/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const out = process.argv[2] ?? '.';
const b = await chromium.launch({ executablePath: exe });
const page = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const board = async () => (await (await fetch('http://localhost:4400/api/board')).json()).board;

await page.goto('http://localhost:4400/');
await page.waitForSelector('.frame iframe');
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}/01-canvas.png` });

// Select Home, record, click "See projects" inside the frame.
const home = (await board()).frames.find((f) => f.path === '/');
const before = (await board()).frames.length;
await page.click(`.row:has-text("Home")`);
await page.waitForTimeout(400);
await page.keyboard.press('r');
await page.waitForTimeout(300);
const fr = page.frameLocator(`iframe[name="${home.id}"]`);
await fr.locator('button:has-text("See projects")').evaluate((el) => el.click());
await page.waitForTimeout(900);
let bd = await board();
const step = bd.frames.find((f) => !bd.frames.slice(0, before).includes(f) && f.path === '/projects' && bd.edges.some((e) => e.from === home.id && e.to === f.id));
console.log('recorded step:', !!step, bd.edges.map((e) => e.label));
// Continue the flow from the new frame.
await page.frameLocator(`iframe[name="${step.id}"]`).locator('button:has-text("Add project")').evaluate((el) => el.click());
await page.waitForTimeout(900);
bd = await board();
console.log('second step:', bd.frames.some((f) => f.path === '/projects/new'), 'edges:', bd.edges.length);

// A state with no URL: type into the form, capture it with S.
const nw = bd.frames.find((f) => f.path === '/projects/new');
await page.waitForTimeout(800);
await page.frameLocator(`iframe[name="${nw.id}"]`).locator('input').evaluate((el) => {
  el.focus();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(el, 'Loupe');
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(700);
await page.frameLocator(`iframe[name="${nw.id}"]`).locator('input').press('Meta+s');
await page.waitForTimeout(1500);
bd = await board();
const cap = bd.frames.find((f) => f.steps?.length);
console.log('captured state:', cap?.name, JSON.stringify(cap?.steps));
const replayed = await page.frameLocator(`iframe[name="${cap.id}"]`).locator('input').inputValue().catch((e) => e.message.slice(0, 60));
console.log('live frame replayed its steps → input value:', replayed);
const capEdge = bd.edges.find((e) => e.to === cap.id);
console.log('edge action:', JSON.stringify(capEdge?.action));
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
await page.keyboard.press('Shift+1');
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/02-recorded.png` });

// Play the flow.
await page.click(`.row:has-text("Home")`);
await page.waitForTimeout(500);
await page.keyboard.press('p');
const t0 = Date.now();
await page.waitForFunction(() => document.querySelector('.pcap')?.textContent.startsWith('Done'), null, { timeout: 60000 });
console.log('played flow in', Date.now() - t0, 'ms:', await page.locator('.pcap').textContent());
await page.screenshot({ path: `${out}/04-played.png` });
await page.keyboard.press('Escape');
await page.waitForTimeout(300);

// Comment on the Profile heading.
const prof = bd.frames.find((f) => f.path === '/profile');
await page.click(`.row:has-text("Profile")`);
await page.waitForTimeout(700);
await page.keyboard.press('c');
await page.waitForTimeout(300);
await page.frameLocator(`iframe[name="${prof.id}"]`).locator('h1').evaluate((el) => {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
});
await page.waitForSelector('.pop textarea');
await page.keyboard.type('Empty profile needs a first action, not "Nothing here yet."');
await page.keyboard.press('Enter');
await page.waitForTimeout(500);
bd = await board();
console.log('comment:', bd.comments.map((c) => [c.selector, c.element?.tag, c.text]));
await page.keyboard.press('Escape');
await page.click(`.row:has-text("Profile")`);
await page.waitForTimeout(600);
await page.screenshot({ path: `${out}/03-comment.png` });
console.log('errors:', errors);
await b.close();
