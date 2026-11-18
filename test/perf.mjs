// Scale test: 80 frames on the demo app. Measures frame times while panning and zooming,
// long tasks during zoom-to-frame, and whether a layers click stays responsive after fit-all.
//   node test/perf.mjs [out.png]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stack, launchBrowser } from './harness.mjs';

// The canvas page's renderer main thread: task durations, and work per 16.7 ms window
// (only windows with work count, so idle time doesn't flatter the numbers).
function mainThread(trace) {
  const ev = trace.traceEvents ?? trace;
  const started = ev.find((e) => e.name === 'TracingStartedInBrowser');
  const main = started?.args?.data?.frames?.find((f) => !f.parent);
  const tids = new Set(ev.filter((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain' && (!main || e.pid === main.processId)).map((e) => `${e.pid}:${e.tid}`));
  const tasks = ev.filter((e) => e.ph === 'X' && e.name === 'RunTask' && tids.has(`${e.pid}:${e.tid}`));
  const windows = new Map();
  for (const t of tasks) {
    const w = Math.floor(t.ts / 16667);
    windows.set(w, (windows.get(w) ?? 0) + t.dur / 1000);
  }
  return { tasks: tasks.map((t) => t.dur / 1000), frames: [...windows.values()] };
}

const N = Number(process.env.PERF_FRAMES ?? 80);
const out = process.argv[2];
const s = await stack();
const browser = await launchBrowser();
const results = new Proxy({}, { set(o, k, v) { o[k] = v; console.log(k, JSON.stringify(v)); return true; } });
const within = (ms, p, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label}: main thread unresponsive for ${ms}ms`)), ms))]);
try {
  const paths = ['/heavy', '/projects', '/heavy', '/profile'];
  const frames = Array.from({ length: N }, (_, i) => ({ name: `State ${i}`, path: paths[i % 4], group: `Flow ${Math.floor(i / 10)}`, viewport: i % 3 ? 'desktop' : 'mobile' }));
  await s.loupe.api('POST', '/api/frames', { frames });

  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
  await page.addInitScript(() => {
    window.__long = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push({ t: e.startTime, d: e.duration }); }).observe({ type: 'longtask', buffered: true });
  });
  await page.goto(s.loupe.url);
  await page.waitForSelector('.frame');
  await page.waitForTimeout(1500);
  await page.keyboard.press('Shift+1');
  await page.waitForTimeout(8000); // stills generate in the background
  const stat = () => page.evaluate(() => ({ frames: document.querySelectorAll('.frame').length, iframes: document.querySelectorAll('.frame iframe').length, perf: document.querySelector('#perf')?.textContent }));
  results.fitAll = await stat();

  // Headless Chromium has no real vsync: even a blank page shows rAF intervals with a p95
  // around 26 ms, and posted-task gaps stretch to the next frame. So we read a Chromium
  // trace and measure the canvas renderer's main thread directly: every task's duration,
  // and the main-thread work in each 16.7 ms frame window. Both must stay under a frame.
  const measure = async (label, fn) => {
    const file = path.join(os.tmpdir(), `loupe-perf-${process.pid}-${label}.json`);
    await page.evaluate(() => {
      window.__ft = []; window.__on = true;
      let last = performance.now();
      const tick = (t) => { window.__ft.push(t - last); last = t; if (window.__on) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    await browser.startTracing(page, { path: file, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
    await fn();
    await within(20000, browser.stopTracing(), label);
    const ft = await page.evaluate(() => { window.__on = false; return window.__ft.slice(2); });
    const { tasks, frames } = mainThread(JSON.parse(fs.readFileSync(file, 'utf8')));
    fs.rmSync(file, { force: true });
    const q = (arr, x) => { const a = [...arr].sort((m, n) => m - n); return a.length ? Number(a[Math.min(a.length - 1, Math.floor(a.length * x))].toFixed(1)) : 0; };
    results[label] = {
      frameWorkP95: q(frames, 0.95), frameWorkMax: q(frames, 1), taskP95: q(tasks, 0.95), taskMax: q(tasks, 1),
      tasksOver50: tasks.filter((t) => t > 50).length, rafP95: q(ft, 0.95),
    };
  };
  await page.mouse.move(900, 500);
  await measure('pan', async () => { for (let i = 0; i < 60; i++) { await page.mouse.wheel(14, 9); await page.waitForTimeout(16); } });
  await measure('zoom', async () => { for (let i = 0; i < 30; i++) { await page.keyboard.down('Control'); await page.mouse.wheel(0, i < 15 ? -40 : 40); await page.keyboard.up('Control'); await page.waitForTimeout(16); } });
  await page.keyboard.press('Shift+1');
  await page.waitForTimeout(1500);

  // Zoom to one frame from fit-all: the mount burst.
  const t0 = await page.evaluate(() => performance.now());
  const c0 = Date.now();
  let clickOk = true;
  await page.click('.row:has-text("State 9")', { timeout: 5000 }).catch(() => { clickOk = false; });
  results.clickMs = Date.now() - c0;
  results.clickOk = clickOk;
  await measure('zoomToFrame', async () => { await page.waitForTimeout(2500); });
  results.longTasks = await page.evaluate((t) => window.__long.filter((x) => x.t >= t).map((x) => Math.round(x.d)), t0);
  results.zoomedToOne = await stat();
  // Zoom out to where six frames qualify to run live at once: the mount burst at its worst.
  await page.keyboard.press('Shift+1');
  await page.waitForTimeout(1200);
  const t1 = await page.evaluate(() => performance.now());
  await measure('zoomToMany', async () => {
    await page.evaluate(() => {
      const f = [...document.querySelectorAll('.frame')][12].getBoundingClientRect();
      const c = document.querySelector('#canvas').getBoundingClientRect();
      window.__target = { x: f.left + f.width / 2 - c.left, y: f.top + f.height / 2 - c.top };
    });
    for (let i = 0; i < 12; i++) {
      const tgt = await page.evaluate(() => window.__target);
      await page.mouse.move(tgt.x + 248, tgt.y);
      await page.keyboard.down('Control'); await page.mouse.wheel(0, -30); await page.keyboard.up('Control');
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(2500);
  });
  results.manyLongTasks = await page.evaluate((t) => window.__long.filter((x) => x.t >= t).map((x) => Math.round(x.d)), t1);
  results.many = await stat();
  // A click must answer promptly while frames are mounting.
  const c1 = Date.now();
  await page.click('.row:has-text("State 12")', { timeout: 5000 }).catch(() => { results.click2Ok = false; });
  results.click2Ms = Date.now() - c1;
  await page.waitForTimeout(2000);
  await measure('panNearLive', async () => { for (let i = 0; i < 60; i++) { await page.mouse.wheel(-10, 4); await page.waitForTimeout(16); } });
  await page.waitForTimeout(1500);
  results.afterPan = await stat();
  if (out) { await page.keyboard.press('Shift+1'); await page.waitForTimeout(1500); await page.screenshot({ path: out }); }
  results.heapMB = await page.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null));
  
} catch (e) {
  console.log('FAILED', e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
  await s.close();
}
