// Warm headless pages, one per frame state. They stay connected to the dev server through
// the proxy, so hot reload keeps them current: an agent's screenshot, inspect or check is
// a few hundred ms, not a fresh page load. LRU-bounded.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { OUTLINE, CHECK } from './probes.mjs';

export function findChromium() {
  const cache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  const out = [];
  try {
    const dirs = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const d of dirs) for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
      out.push(path.join(cache, d, sub, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'));
      out.push(path.join(cache, d, sub, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
    }
    for (const d of dirs) out.push(path.join(cache, d, 'chrome-linux', 'chrome'));
  } catch { /* none */ }
  out.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  return out.find((p) => fs.existsSync(p));
}

export const sigOf = (url, f) => JSON.stringify([url, f.width, f.height, f.steps ?? [], f.scheme ?? null]);

export class PagePool {
  constructor({ max = 6 } = {}) {
    this.max = max;
    this.entries = new Map(); // frameId -> { sig, page, ctx, ready, errors, used }
    this.browser = null;
    this.lastChange = 0;
    this.queue = Promise.resolve();
  }

  async #browser() {
    this.browser ??= (async () => {
      try { return await chromium.launch(); } catch {
        const executablePath = process.env.LOUPE_CHROMIUM ?? findChromium();
        if (!executablePath) throw new Error('No Chromium found. Set LOUPE_CHROMIUM.');
        return chromium.launch({ executablePath });
      }
    })();
    return this.browser;
  }

  codeChanged() { this.lastChange = Date.now(); }

  // Hot reload needs a moment after a file save; wait for the dust to settle.
  async #settleAfterChange() {
    const since = Date.now() - this.lastChange;
    if (since < 900) await new Promise((r) => setTimeout(r, 900 - since));
  }

  async #evict() {
    while (this.entries.size >= this.max) {
      const [oldest] = [...this.entries].sort((a, b) => a[1].used - b[1].used);
      this.entries.delete(oldest[0]);
      await oldest[1].ctx.close().catch(() => {});
    }
  }

  // A warm page for this frame at its exact state (path + steps).
  async page(frameId, url, frame) {
    const sig = sigOf(url, frame);
    let e = this.entries.get(frameId);
    if (e && e.sig !== sig) {
      this.entries.delete(frameId);
      await e.ctx.close().catch(() => {});
      e = null;
    }
    if (!e) {
      await this.#evict();
      const b = await this.#browser();
      const ctx = await b.newContext({ viewport: { width: frame.width, height: frame.height }, deviceScaleFactor: 1, ...(frame.scheme ? { colorScheme: frame.scheme } : {}) });
      const page = await ctx.newPage();
      e = { sig, page, ctx, errors: [], thrown: [], status: 0, loadedAt: 0, used: Date.now(), ready: null };
      page.on('console', (m) => { if (m.type() === 'error') e.errors.push(m.text().slice(0, 300)); });
      page.on('pageerror', (err) => {
        e.errors.push(String(err.message).slice(0, 300));
        e.thrown.push({ message: String(err.message).slice(0, 500), stack: String(err.stack ?? '').slice(0, 2000), at: Date.now() });
      });
      // Each load of the document starts over: its status, and what it has thrown since.
      page.on('response', (r) => {
        if (r.frame() !== page.mainFrame() || !r.request().isNavigationRequest()) return;
        Object.assign(e, { status: r.status(), loadedAt: Date.now(), thrown: [] });
      });
      this.entries.set(frameId, e);
      e.ready = (async () => {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (frame.scheme) await page.evaluate((s) => window.__loupeScheme?.(s), frame.scheme);
        await settle(page);
        if (frame.steps?.length) await runSteps(page, frame.steps);
      })();
      e.ready.catch(() => this.entries.delete(frameId));
    }
    e.used = Date.now();
    await e.ready;
    await this.#settleAfterChange();
    return e;
  }

  forget(frameId) {
    const e = this.entries.get(frameId);
    if (!e) return;
    this.entries.delete(frameId);
    e.ctx.close().catch(() => {});
  }

  // Serialize heavy work so a burst of snapshot refreshes can't starve agent calls.
  run(fn) {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  // A blank page in the browser we already run, for image work: no native image dependency.
  #utilPage() {
    this.util ??= (async () => {
      const b = await this.#browser();
      const ctx = await b.newContext({ viewport: { width: 64, height: 64 } });
      return ctx.newPage();
    })();
    return this.util;
  }

  // Downscale an image. Returns one buffer per width (null where the image is already that small).
  async downscale(buf, widths, type = 'image/jpeg', quality = 0.74) {
    const page = await this.#utilPage();
    const out = await page.evaluate(async ({ src, widths, quality }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return widths.map((w) => {
        if (w >= img.naturalWidth) return null;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = Math.round((img.naturalHeight * w) / img.naturalWidth);
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', quality).split(',')[1];
      });
    }, { src: `data:${type};base64,${buf.toString('base64')}`, widths, quality });
    return out.map((b) => (b ? Buffer.from(b, 'base64') : null));
  }

  // How many pixels differ visibly between two stills (PNG or JPEG), compared at up to 640px
  // wide. Different sizes count as all different. JPEG noise stays under the threshold.
  async pixelDiff(a, b) {
    const page = await this.#utilPage();
    const uri = (buf) => `data:${buf[0] === 0x89 ? 'image/png' : 'image/jpeg'};base64,${buf.toString('base64')}`;
    return page.evaluate(async ({ a, b }) => {
      const load = async (src) => { const img = new Image(); img.src = src; await img.decode(); return img; };
      const [x, y] = await Promise.all([load(a), load(b)]);
      if (x.naturalWidth !== y.naturalWidth || x.naturalHeight !== y.naturalHeight) return { changed: Infinity, total: 0 };
      const w = Math.min(640, x.naturalWidth);
      const h = Math.max(1, Math.round((x.naturalHeight * w) / x.naturalWidth));
      const px = (img) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; };
      const p = px(x);
      const q = px(y);
      let changed = 0;
      for (let i = 0; i < p.length; i += 4) {
        if (Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > 32) changed += 1;
      }
      return { changed, total: w * h };
    }, { a: uri(a), b: uri(b) });
  }

  async screenshot(frameId, url, frame, { fullPage = false, type = 'png', quality } = {}) {
    const e = await this.page(frameId, url, frame);
    return e.page.screenshot({ fullPage, type, ...(type === 'jpeg' ? { quality: quality ?? 72 } : {}) });
  }

  async inspect(frameId, url, frame, { selector, maxNodes = 220 } = {}) {
    const e = await this.page(frameId, url, frame);
    return e.page.evaluate(OUTLINE, { selector: selector ?? null, maxNodes });
  }

  async check(frameId, url, frame) {
    const e = await this.page(frameId, url, frame);
    const issues = await e.page.evaluate(CHECK);
    const broken = await this.health(frameId);
    if (broken) issues.unshift({ kind: 'broken', detail: broken.message, ...(broken.stack ? { stack: broken.stack } : {}) });
    for (const err of e.errors.slice(-10)) issues.push({ kind: 'console-error', detail: err });
    return issues;
  }

  // Is this frame's warm page broken right now? A framework error overlay, an error status,
  // or something it threw since it loaded and since the last code change. Null when fine or
  // when there's no warm page for it.
  async health(frameId) {
    const e = this.entries.get(frameId);
    if (!e) return null;
    const overlay = await e.page.evaluate(() => window.__loupeOverlayError?.() ?? null).catch(() => null);
    if (overlay) return { source: 'overlay', message: overlay };
    if (e.status >= 400) return { source: 'status', message: `The page answered HTTP ${e.status}` };
    const since = Math.max(e.loadedAt, this.lastChange);
    const t = e.thrown.filter((x) => x.at >= since).at(-1);
    return t ? { source: 'page', message: t.message, stack: t.stack } : null;
  }

  // Perform steps on the frame's warm page (which then no longer matches the frame's state,
  // so it's re-keyed to a scratch entry). Returns where it ended up and the steps taken
  // since the last navigation, which is exactly what a captured frame needs.
  async act(frameId, url, frame, steps) {
    const e = await this.page(frameId, url, frame);
    this.entries.delete(frameId); // it's diverged from the frame; don't serve it for that frame again
    const startPath = pathOf(e.page.url());
    let sinceNav = [...(frame.steps ?? [])];
    let lastPath = startPath;
    const log = [];
    try {
      for (const s of steps) {
        await runSteps(e.page, [s]);
        const p = pathOf(e.page.url());
        if (p !== lastPath) { sinceNav = []; lastPath = p; } else sinceNav.push(s);
        log.push(`${s.do}${s.selector ? ` ${s.selector}` : ''}${s.text != null ? ` "${s.text}"` : ''} → ${p}`);
      }
      await settle(e.page);
      const png = await e.page.screenshot({ type: 'png' });
      return { path: lastPath, steps: sinceNav, navigated: lastPath !== startPath, log, png, errors: e.errors.slice(-5) };
    } finally {
      e.ctx.close().catch(() => {});
    }
  }

  async close() {
    for (const e of this.entries.values()) await e.ctx.close().catch(() => {});
    this.entries.clear();
    if (this.util) (await this.util.catch(() => null))?.context().close().catch(() => {});
    this.util = null;
    if (this.browser) (await this.browser.catch(() => null))?.close();
    this.browser = null;
  }
}

const pathOf = (u) => { const x = new URL(u); return x.pathname + x.search + x.hash; };

async function settle(page) {
  await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
}

// Steps: { do: 'click'|'type'|'press'|'hover'|'scroll'|'wait'|'goto', selector?, text?, key?, y?, ms?, path? }
export async function runSteps(page, steps) {
  for (const s of steps) {
    const t = { timeout: 5000 };
    switch (s.do) {
      case 'click': await page.click(s.selector, t); break;
      case 'type': await page.fill(s.selector, s.text ?? '', t); break;
      case 'press': await (s.selector ? page.press(s.selector, s.key, t) : page.keyboard.press(s.key)); break;
      case 'hover': await page.hover(s.selector, t); break;
      case 'scroll': await page.evaluate(([sel, y]) => (sel ? document.querySelector(sel)?.scrollIntoView({ block: 'center' }) : scrollTo(0, y ?? 0)), [s.selector ?? null, s.y ?? 0]); break;
      case 'wait': await page.waitForTimeout(Math.min(s.ms ?? 300, 5000)); break;
      case 'goto': await page.goto(new URL(s.path, page.url()).href, { waitUntil: 'domcontentloaded' }); break;
      default: throw new Error(`Unknown step ${s.do}`);
    }
    await page.waitForTimeout(120);
    await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
  }
}
