// Scale test: many frames, measure live iframes and frame times while panning/zooming.
import { chromium } from 'playwright-core';
const exe = `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1217/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const [url, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: exe });
const page = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
await page.goto(url);
await page.waitForTimeout(2500);
await page.keyboard.press('Shift+1');
await page.waitForTimeout(9000); // stills generate in the background
const stat = () => page.evaluate(() => ({ frames: document.querySelectorAll('.frame').length, iframes: document.querySelectorAll('.frame iframe').length, perf: document.querySelector('#perf')?.textContent }));
console.log('fit all:', await stat());
const measure = async (label, fn) => {
  await page.evaluate(() => { window.__ft = []; let last = performance.now(); const tick = (t) => { window.__ft.push(t - last); last = t; if (window.__ft.length < 600) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  await fn();
  const ft = await page.evaluate(() => window.__ft.slice(2));
  ft.sort((a, b) => a - b);
  const p = (q) => ft[Math.floor(ft.length * q)].toFixed(1);
  console.log(`${label}: ${ft.length} frames, median ${p(0.5)}ms, p95 ${p(0.95)}ms, worst ${ft[ft.length - 1].toFixed(1)}ms`);
};
await page.mouse.move(900, 500);
await measure('pan (fit all, all stills)', async () => { for (let i = 0; i < 60; i++) { await page.mouse.wheel(14, 9); await page.waitForTimeout(16); } });
await measure('zoom in/out', async () => { for (let i = 0; i < 30; i++) { await page.keyboard.down('Control'); await page.mouse.wheel(0, i < 15 ? -40 : 40); await page.keyboard.up('Control'); await page.waitForTimeout(16); } });
await page.click('.row:has-text("State 9")');
await page.waitForTimeout(2500);
console.log('zoomed to one:', await stat());
await measure('pan near live frames', async () => { for (let i = 0; i < 60; i++) { await page.mouse.wheel(-10, 4); await page.waitForTimeout(16); } });
await page.waitForTimeout(1500);
console.log('after pan:', await stat());
await page.keyboard.press('Shift+1');
await page.waitForTimeout(1500);
await page.screenshot({ path: out });
const mem = await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) + 'MB' : 'n/a');
console.log('canvas JS heap:', mem);
await b.close();
