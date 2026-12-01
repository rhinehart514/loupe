// Light / dark per frame: forced inside live frames (media rules, matchMedia, root
// color-scheme) and in the headless pages behind stills and agent screenshots.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { stack, launchBrowser } from './harness.mjs';

let s;
let browser;
let page;
let f;
const bg = () => page.frameLocator(`iframe[name="${f.id}"]`).locator('body').evaluate((b) => ({
  bg: getComputedStyle(b).backgroundColor, mm: matchMedia('(prefers-color-scheme: dark)').matches, cs: getComputedStyle(document.documentElement).colorScheme, attrs: document.documentElement.getAttribute('style') ?? '',
}));
const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 100)); } };

before(async () => {
  s = await stack();
  ({ frames: [f] } = await s.loupe.api('POST', '/api/frames', { frames: [{ name: 'Home', path: '/', group: 'Home', scheme: 'dark' }] }));
  browser = await launchBrowser({ colorScheme: 'light' });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await page.goto(s.loupe.url);
  await page.waitForSelector('.frame iframe');
});
after(async () => { await browser?.close(); await s?.close(); });

test('a dark frame renders dark in a light browser, and switches back live', async () => {
  const dark = await until(async () => { const v = await bg(); return v.bg === 'rgb(17, 17, 16)' && v; });
  assert.equal(dark.mm, true, 'matchMedia agrees');
  assert.equal(dark.cs, 'dark');
  assert.equal(dark.attrs, '', 'nothing written onto <html> (hydration)');
  await s.loupe.api('PATCH', `/api/items/${f.id}`, { scheme: 'light' });
  const light = await until(async () => { const v = await bg(); return v.bg === 'rgb(250, 250, 249)' && v; });
  assert.equal(light.mm, false);
  await s.loupe.api('PATCH', `/api/items/${f.id}`, { scheme: null });
  await until(async () => (await bg()).cs === 'normal');
});

test('agent screenshots and stills follow the frame\'s scheme', async () => {
  const corner = async () => {
    const png = await s.loupe.api('GET', `/api/shot/${f.id}`);
    const p = await browser.newPage();
    const px = await p.evaluate(async (b64) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
      const c = new OffscreenCanvas(1, 1); const g = c.getContext('2d'); g.drawImage(img, -5, -400);
      return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }, png.toString('base64'));
    await p.close();
    return px;
  };
  await s.loupe.api('PATCH', `/api/items/${f.id}`, { scheme: 'dark' });
  assert.deepEqual(await corner(), [17, 17, 16]);
  await s.loupe.api('PATCH', `/api/items/${f.id}`, { scheme: 'light' });
  assert.deepEqual(await corner(), [250, 250, 249]);
});

test('the inspector switches the scheme and adds a dark copy below', async () => {
  await page.click('.row:has-text("Home")');
  await page.click('#inspector .seg3 button:has-text("Dark")');
  await until(async () => (await s.loupe.api('GET', '/api/board')).board.frames[0].scheme === 'dark');
  await page.click('#inspector button:has-text("Light copy below")');
  const copy = await until(async () => (await s.loupe.api('GET', '/api/board')).board.frames.find((x) => x.scheme === 'light'));
  assert.equal(copy.path, '/');
  assert.ok(copy.y > f.y, 'below');
});
