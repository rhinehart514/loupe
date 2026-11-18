import { chromium } from 'playwright-core';
const exe = `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1217/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const [url, out, wait = '9000'] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: exe });
const page = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
const errs = [];
page.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 160)));
page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
await page.goto(url);
await page.waitForTimeout(Number(wait));
await page.screenshot({ path: out });
for (const f of page.frames().slice(1)) {
  const ok = await f.evaluate(() => ({ loupe: !!window.__loupeLoaded, title: document.title.slice(0, 40), path: location.pathname })).catch((e) => e.message.slice(0, 80));
  console.log('frame', JSON.stringify(ok));
}
console.log('errors', errs.slice(0, 8));
await b.close();
