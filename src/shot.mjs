// Screenshots of a frame exactly as it renders: the agent's eyes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

let browserPromise = null;

// playwright-core ships no browser. Use its own if installed, else the newest Chromium
// already in the Playwright cache, else system Chrome.
function findChromium() {
  const cache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  const candidates = [];
  try {
    for (const dir of fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))) {
      for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
        candidates.push(path.join(cache, dir, sub, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'));
        candidates.push(path.join(cache, dir, sub, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
      }
      candidates.push(path.join(cache, dir, 'chrome-linux', 'chrome'));
    }
  } catch { /* no cache */ }
  candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  return candidates.find((p) => fs.existsSync(p));
}

async function browser() {
  browserPromise ??= (async () => {
    try {
      return await chromium.launch();
    } catch {
      const executablePath = process.env.LOUPE_CHROMIUM ?? findChromium();
      if (!executablePath) throw new Error('No Chromium found. Set LOUPE_CHROMIUM to a Chrome binary.');
      return chromium.launch({ executablePath });
    }
  })();
  return browserPromise;
}

export async function screenshot(url, { width, height, fullPage = false }) {
  const b = await browser();
  const page = await b.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  try {
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 15000 });
    } catch {
      // Dev servers with open HMR sockets may never go idle; what loaded is what we shoot.
    }
    await page.waitForTimeout(250);
    return await page.screenshot({ fullPage, type: 'png' });
  } finally {
    await page.close();
  }
}

export async function closeBrowser() {
  if (!browserPromise) return;
  const b = await browserPromise.catch(() => null);
  browserPromise = null;
  await b?.close();
}
