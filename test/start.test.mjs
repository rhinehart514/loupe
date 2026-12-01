// One command: without --target, Loupe starts the app's dev script on a free port, shows it as
// starting / up / crashed, restarts it, and stops it on exit. The product menu switches repos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startLoupe, launchBrowser } from './harness.mjs';

const until = async (fn, what, ms = 30000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const answers = (url) => fetch(url, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);

// A tiny app: `npm run dev -- --port N` serves a page; GET /crash exits 1 after logging.
const APP = `import http from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
http.createServer((req, res) => {
  if (req.url === '/crash') { console.error('boom: crashed on purpose'); process.exit(1); }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><html><head><title>' + process.env.APP_NAME + '</title></head><body><h1>' + process.env.APP_NAME + '</h1></body></html>');
}).listen(port, () => console.log('listening on ' + port));
`;
function makeApp(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.mjs'), APP);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, private: true, scripts: { dev: `APP_NAME=${name} node server.mjs` } }));
  return dir;
}

let tmp;
let a;
let b;
let projects;
let loupe;
before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-start-')));
  a = makeApp(path.join(tmp, 'alpha'), 'alpha-app');
  b = makeApp(path.join(tmp, 'beta'), 'beta-app');
  projects = path.join(tmp, 'projects.json');
  fs.writeFileSync(projects, JSON.stringify({ projects: [
    { id: 'alpha', name: 'Alpha', repo: a, kind: 'product' },
    { id: 'beta', name: 'Beta', repo: b, kind: 'product' },
    { id: 'gone', name: 'Gone', repo: path.join(tmp, 'nope'), kind: 'product' },
    { id: 'client', name: 'Client site', repo: a, kind: 'client' },
    { id: 'norepo', name: 'No repo', repo: null, kind: 'product' },
  ] }));
  // No --target: Loupe starts alpha itself.
  loupe = await startLoupe({ root: a, board: path.join(tmp, 'board-a'), env: { LOUPE_PROJECTS: projects } });
});
after(async () => { await loupe?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const main = async () => (await loupe.api('GET', '/api/targets')).main;

test('starts the app itself, proxies it and reports up', async () => {
  const t = await until(async () => { const m = await main(); return m.owned?.status === 'up' && m; }, 'app up');
  assert.match(t.owned.cmd, /npm run dev -- --port \{port\}/);
  const html = await (await fetch(t.proxy + '/')).text();
  assert.match(html, /<h1>alpha-app<\/h1>/);
  assert.match(html, /inject\.js/, 'served through the proxy');
  const board = JSON.parse(fs.readFileSync(path.join(tmp, 'board-a', 'board.json'), 'utf8'));
  assert.equal(board.targets.main, undefined, 'the owned port is not written to board.json');
});

test('a dev server that exits shows as crashed with its log; restart brings it back', async () => {
  const t = await main();
  await fetch(t.url + '/crash').catch(() => {});
  const crashed = await until(async () => { const m = await main(); return m.owned.status === 'crashed' && m; }, 'crashed');
  assert.match(crashed.owned.log, /boom: crashed on purpose/);
  assert.match(crashed.owned.error, /exited/i);
  const r = await loupe.api('POST', '/api/targets/main/restart', {});
  assert.equal(r.status, 'starting');
  await until(async () => (await main()).owned.status === 'up', 'up after restart');
  assert.equal((await main()).url, t.url, 'same port, so frames keep working');
  await assert.rejects(loupe.api('POST', '/api/targets/other/restart', {}), /didn't start other/);
});

test('agents restart it and list products over MCP', async () => {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['bin/loupe-mcp.mjs'], env: { ...process.env, LOUPE_URL: loupe.url } }));
  try {
    const r = await client.callTool({ name: 'loupe_restart_target', arguments: {} });
    assert.ok(!r.isError, r.content?.[0]?.text);
    assert.equal(JSON.parse(r.content[0].text).status, 'starting');
    const list = JSON.parse((await client.callTool({ name: 'loupe_switch_product', arguments: {} })).content[0].text);
    assert.deepEqual(list.products.map((p) => p.id), ['alpha', 'beta']);
  } finally { await client.close(); }
  await until(async () => (await main()).owned.status === 'up', 'up after MCP restart');
});

test('the product menu lists products with a repo here and marks this one', async () => {
  const { products } = await loupe.api('GET', '/api/products');
  assert.deepEqual(products.map((p) => [p.id, p.current]), [['alpha', true], ['beta', false]]);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(loupe.url);
    await page.waitForSelector('.target[data-status="up"]');
    await page.click('.doc-switch');
    const rows = await page.$$eval('.pmenu .prow', (els) => els.map((e) => [e.querySelector('.pname').textContent, e.getAttribute('aria-checked')]));
    assert.deepEqual(rows, [['Alpha', 'true'], ['Beta', 'false']]);
    await page.keyboard.press('Escape');
    assert.ok(await page.$eval('.pmenu', (e) => e.hidden));
  } finally { await browser.close(); }
});

test('switching stops this app, opens the other repo on the same port, and the canvas reloads into it', async () => {
  const alphaUrl = (await main()).url;
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(loupe.url);
    await page.waitForSelector('.target[data-status="up"]');
    await page.click('.doc-switch');
    await page.click('.pmenu .prow:nth-child(2)');
    await page.waitForFunction(() => document.querySelector('#project')?.textContent === 'Beta', null, { timeout: 60000 });
    await page.waitForSelector('.target[data-status="up"]', { timeout: 30000 });
  } finally { await browser.close(); }
  const t = await main();
  assert.notEqual(t.url, alphaUrl);
  assert.match(await (await fetch(t.proxy + '/')).text(), /<h1>beta-app<\/h1>/);
  assert.equal(await answers(alphaUrl), false, "alpha's dev server was stopped");
  assert.ok(fs.existsSync(path.join(b, '.loupe', 'board.json')), "beta's own board");
  const { products } = await loupe.api('GET', '/api/products');
  assert.deepEqual(products.filter((p) => p.current).map((p) => p.id), ['beta']);
  await assert.rejects(loupe.api('POST', '/api/products/switch', { id: 'gone' }), /No product gone/);
});

test('closing Loupe stops the dev server it started', async () => {
  const { url } = await main();
  await loupe.close();
  loupe = null;
  assert.equal(await until(async () => !(await answers(url)), 'app stopped', 10000), true);
});

test('no projects file: no products', async () => {
  const l = await startLoupe({ root: b, board: path.join(tmp, 'board-c'), env: { LOUPE_PROJECTS: path.join(tmp, 'missing.json') } });
  try { assert.deepEqual((await l.api('GET', '/api/products')).products, []); } finally { await l.close(); }
});
