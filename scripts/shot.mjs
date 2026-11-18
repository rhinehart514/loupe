#!/usr/bin/env node
// Screenshot a running canvas: node scripts/shot.mjs <loupe url> <out.png> [--wait ms] [--tab agents]
import { parseArgs } from 'node:util';
import { launchBrowser } from '../test/harness.mjs';

const { values, positionals: [url, out] } = parseArgs({ allowPositionals: true, options: { wait: { type: 'string', default: '4000' }, tab: { type: 'string' } } });
if (!url || !out) { console.error('usage: node scripts/shot.mjs <loupe url> <out.png> [--wait ms] [--tab layers|comments|agents]'); process.exit(1); }
const b = await launchBrowser();
const page = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
const errs = [];
page.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 160)));
page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
await page.goto(url);
if (values.tab) await page.click(`[data-tab="${values.tab}"]`);
await page.waitForTimeout(Number(values.wait));
await page.screenshot({ path: out });
console.log(out, errs.length ? `errors: ${errs.join(' | ')}` : 'no errors');
await b.close();
