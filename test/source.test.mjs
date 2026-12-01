// Element -> source: locating the lines that render an element, exact edits there, and the
// canvas Edit tool end to end (click an element in a live frame, edit its text, file changes).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceIndex } from '../src/source.mjs';
import { stack, launchBrowser } from './harness.mjs';

const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 100)); } };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const shot = (name) => process.env.LOUPE_SHOTS && page.screenshot({ path: path.join(process.env.LOUPE_SHOTS, `${name}.png`) });

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-src-'));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const CARD = `import { cn } from '@/lib/cn';

export function ProjectCard({ project, active }) {
  return (
    <article className="rounded-xl border border-stone-200 bg-white p-4">
      <h3 className="text-sm font-semibold tracking-tight">{project.name}</h3>
      <p className={cn('text-xs text-stone-500', active && 'text-stone-900')}>Updated this week</p>
      <button type="button" aria-label="Open project">Open</button>
    </article>
  );
}
`;
const PAGE = `export default function Page() {
  return <main className="mx-auto max-w-3xl"><h1 className="text-3xl font-semibold">Projects</h1></main>;
}
`;

test('locates an element by its class string, text and tag', () => {
  const idx = new SourceIndex(repo({ 'src/components/ProjectCard.tsx': CARD, 'src/app/page.tsx': PAGE, 'node_modules/x/index.js': 'export const a = "Projects";' }));
  const r = idx.locate({ tag: 'h1', text: 'Projects', classes: 'text-3xl font-semibold', attrs: {} });
  assert.equal(r.candidates[0].file, 'src/app/page.tsx');
  assert.equal(r.candidates[0].line, 2);
  assert.ok(r.confident);
  assert.ok(!r.candidates.some((c) => c.file.includes('node_modules')));
});

test('classes assembled with cn() still locate by their distinctive classes', () => {
  const idx = new SourceIndex(repo({ 'src/components/ProjectCard.tsx': CARD }));
  const r = idx.locate({ tag: 'p', text: 'Updated this week', classes: 'text-xs text-stone-500 text-stone-900', attrs: {} });
  assert.equal(r.candidates[0].line, 7);
});

test('React call sites and component names pick the right file among lookalikes', () => {
  const twin = CARD.replace('ProjectCard', 'ArchivedCard');
  const idx = new SourceIndex(repo({ 'src/components/ProjectCard.tsx': CARD, 'src/components/ArchivedCard.tsx': twin }));
  const r = idx.locate({
    tag: 'button', text: 'Open', classes: '', attrs: { 'aria-label': 'Open project', type: 'button' },
    react: { components: ['ArchivedCard'], sites: [{ file: 'webpack-internal:///(app-pages-browser)/./src/components/ArchivedCard.tsx', line: 20 }] },
  });
  assert.equal(r.candidates[0].file, 'src/components/ArchivedCard.tsx');
  assert.equal(r.candidates[0].line, 8);
});

test('CSS-module classes find their component line and rule; text passed as a prop finds its caller; tests are ignored', () => {
  const idx = new SourceIndex(repo({
    'src/states/State.tsx': `import styles from "./states.module.css";
const icons = {};

export function WholePageState({ title, as: Heading = "h1" }) {
  const Icon = icons.x;
  return <section className={styles.state}>
    <Heading className={styles.title}>{title}</Heading>
  </section>;
}
`,
    'src/states/states.module.css': `.state { display: grid; }
.title { font-size: 20px; }
`,
    'src/app/page.tsx': `export default function Page() {
  return <WholePageState title="Not open yet" />;
}
`,
    'src/__tests__/state.test.tsx': `expect(html).toContain("<h1>Not open yet</h1>");`,
  }));
  const r = idx.locate({ tag: 'h1', text: 'Not open yet', classes: 'states-module__-Fo1nq__title', attrs: {}, react: { components: ['LinkLike', 'WholePageState', 'Page'], sites: [] } });
  assert.deepEqual([r.candidates[0].file, r.candidates[0].line], ['src/states/State.tsx', 7]);
  assert.deepEqual([r.text[0].file, r.text[0].line], ['src/app/page.tsx', 2]);
  assert.deepEqual(r.css.map((c) => [c.file, c.line, c.rule]), [['src/states/states.module.css', 2, '.title']]);
  assert.ok(![...r.candidates, ...r.text].some((c) => c.file.includes('__tests__')));
});

test('stack URLs from webpack, vite and file map to repo files', () => {
  const idx = new SourceIndex(repo({ 'apps/web/src/app/page.tsx': PAGE }));
  assert.equal(idx.fileForSite('webpack-internal:///(app-pages-browser)/./src/app/page.tsx'), 'apps/web/src/app/page.tsx');
  assert.equal(idx.fileForSite('http://localhost:5173/src/app/page.tsx?t=1700000000'), 'apps/web/src/app/page.tsx');
  assert.equal(idx.fileForSite('/nope/elsewhere.tsx'), null);
});

test('edits replace an exact string near the line, and refuse anything ambiguous or outside the repo', () => {
  const dir = repo({ 'src/components/ProjectCard.tsx': CARD });
  const idx = new SourceIndex(dir);
  const file = 'src/components/ProjectCard.tsx';
  const r = idx.edit({ file, line: 6, from: 'text-sm font-semibold tracking-tight', to: 'text-base font-semibold tracking-tight' });
  assert.equal(r.line, 6);
  assert.match(fs.readFileSync(path.join(dir, file), 'utf8'), /<h3 className="text-base font-semibold tracking-tight">/);
  idx.edit(r.undo);
  assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), CARD);
  // Two "text-stone" strings near line 7: refuse rather than guess.
  assert.throws(() => idx.edit({ file, line: 7, from: 'text-stone', to: 'text-zinc' }), /2 times/);
  assert.throws(() => idx.edit({ file, line: 3, from: 'Nowhere', to: 'x' }), /Couldn't find/);
  assert.throws(() => idx.edit({ file: '../outside.tsx', line: 1, from: 'a', to: 'b' }), /isn't a source file/);
  assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), CARD);
});

// ---------- end to end: the canvas Edit tool and the MCP route ----------
let s;
let browser;
let page;
let root;
let frame;
before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-src-e2e-'));
  for (const x of ['server.mjs', 'tokens.css']) fs.copyFileSync(path.join(HERE, '..', 'demo', x), path.join(root, x));
  s = await stack({ root, demoEnv: { DEMO_ROOT: root }, env: { LOUPE_CLAUDE: path.join(HERE, 'fixtures', 'fake-claude.mjs') } });
  ({ frames: [frame] } = await s.loupe.api('POST', '/api/frames', { frames: [{ name: 'Projects', path: '/projects', group: 'Projects' }] }));
  browser = await launchBrowser();
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await page.goto(s.loupe.url);
  await page.waitForSelector('.frame iframe');
});
after(async () => { await browser?.close(); await s?.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('agents find an element\'s source by selector', async () => {
  const r = await s.loupe.api('GET', `/api/source/${frame.id}?selector=h1`);
  assert.equal(r.element.text, 'Projects');
  assert.equal(r.candidates[0].file, 'server.mjs');
  assert.match(r.candidates[0].snippet, /<h1>Projects<\/h1>/);
});

const clickIn = (sel) => page.frameLocator(`iframe[name="${frame.id}"]`).locator(sel).first().evaluate((el) => {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5 }));
});

const DEMO_SRC = () => fs.readFileSync(path.join(HERE, '..', 'demo', 'server.mjs'), 'utf8');
const SRC = () => fs.readFileSync(path.join(root, 'server.mjs'), 'utf8');
const textField = () => page.locator('.elpanel label.field:has-text("Text") input');
const boardNow = async () => (await s.loupe.api('GET', '/api/board')).board;
let scratch;

test('click an element in the selected frame: its source line, and its text changed in the file', async () => {
  // A canvas action first, so ⌘Z below has something else it could wrongly undo.
  await page.click('#canvas', { position: { x: 5, y: 5 } });
  await page.keyboard.press('f');
  scratch = await until(async () => (await boardNow()).frames.find((f) => f.id !== frame.id && f.path === '/'));

  await page.click('.row:has-text("Projects")');
  await page.waitForTimeout(500);
  await clickIn('h1');
  await page.waitForSelector('.elpanel .drift code:has-text("server.mjs:")');
  const where = await page.locator('.elpanel .drift code').textContent();
  const line = Number(where.split(':')[1]);
  assert.match(SRC().split('\n')[line - 1], /<h1>Projects<\/h1>/);

  await textField().fill('All projects');
  await textField().press('Enter');
  await page.waitForFunction(() => document.querySelector('#toasts')?.textContent.includes('Saved to server.mjs'));
  assert.match(SRC(), /<h1>All projects<\/h1>/);
  assert.match(SRC(), /data-link>Projects<\/a>/, 'the nav link with the same word is untouched');
  assert.equal(await page.locator('.elpanel button:has-text("Undo last edit")').count(), 0, '⌘Z undoes it; no button');
  await shot('canvas-element-panel');
});

test('after a save the panel keeps the new text until the frame reloads (no re-read on a timer)', async () => {
  // The demo app never hot-reloads, so the frame still shows the old text. A re-read on a
  // timer puts "Projects" back in the field.
  await page.waitForTimeout(1600);
  assert.equal(await textField().inputValue(), 'All projects');
  assert.equal(await page.locator('.elpanel .drift code:has-text("server.mjs:")').count(), 1);
  assert.equal(await page.locator('.elpanel :text("No source line matches")').count(), 0);
});

test('⌘Z undoes the source edit, not the canvas action before it; ⇧⌘Z re-applies it', async () => {
  await page.locator('#canvas').focus();
  await page.keyboard.press('Meta+z');
  await until(async () => SRC() === DEMO_SRC());
  assert.ok((await boardNow()).frames.some((f) => f.id === scratch.id), 'the frame added before is still there');
  await until(async () => (await textField().inputValue()) === 'Projects');

  await page.keyboard.press('Meta+Shift+z');
  await until(async () => /<h1>All projects<\/h1>/.test(SRC()));
  await until(async () => (await textField().inputValue()) === 'All projects');
});

test('when the frame reloads, the panel reads the element again', async () => {
  // The demo serves the page it started with, so a reload shows the old text: proof it re-read.
  await page.frameLocator(`iframe[name="${frame.id}"]`).locator('body').evaluate(() => location.reload());
  await until(async () => (await textField().inputValue()) === 'Projects');

  await page.locator('#canvas').focus();
  await page.keyboard.press('Meta+z');
  await until(async () => SRC() === DEMO_SRC());
  // Agents' edits stay out of your history: the next ⌘Z would be the frame you added.
  const r = await s.loupe.api('POST', '/api/source/edit', { file: 'server.mjs', line: 1, from: 'A tiny SPA', to: 'A small SPA' });
  await s.loupe.api('POST', '/api/source/edit', r.undo);
  assert.equal(SRC(), DEMO_SRC());
  assert.equal(await page.evaluate(() => loupe.state.history.undo), 'Add frame');

  await page.keyboard.press('Escape');
  await page.waitForSelector('.elpanel', { state: 'detached' });
  assert.equal(await page.evaluate(() => loupe.state.sel), frame.id, 'Esc closes the panel and keeps the frame selected');
});

test('a bare container offers what\'s inside it', async () => {
  await clickIn('main');
  await page.waitForSelector('.elpanel .edgerow button:has-text("<h1>")');
  await page.click('.elpanel .edgerow button:has-text("<h1>")');
  await page.waitForSelector('.elpanel .elhead b:has-text("<h1>")');
  await page.waitForSelector('.elpanel .drift code:has-text("server.mjs:")');
  await page.keyboard.press('Escape');
});

test('asking an agent about an element leaves a note on it and starts an agent on that note', async () => {
  await clickIn('h1');
  await page.locator('.elpanel .ask textarea').fill('Make this heading say what you can do here');
  await page.click('.elpanel button:has-text("Ask agent")');
  const bd = await until(async () => { const b = (await s.loupe.api('GET', '/api/board')).board; return b.jobs.some((j) => j.kind === 'fix') && b; });
  const c = bd.comments.find((x) => x.text === 'Make this heading say what you can do here');
  assert.equal(c.element.tag, 'h1');
  assert.deepEqual(Object.keys(c.element).sort(), ['classes', 'rect', 'role', 'tag', 'text'], 'the note keeps only what it is about');
  assert.match(c.selector, /h1/);
  assert.equal(bd.jobs.find((j) => j.kind === 'fix').commentId, c.id);
  await page.waitForSelector('.elpanel', { state: 'detached' });
});

test('Alt-hover measures from the selected element to the hovered one, in CSS pixels', async () => {
  await page.click('.row:has-text("Projects")');
  const app = page.frameLocator(`iframe[name="${frame.id}"]`);
  await app.locator('h1').evaluate((el) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5 }));
  });
  const expected = await app.locator('.card').first().evaluate((card) => {
    const h1 = document.querySelector('h1').getBoundingClientRect();
    const r = card.getBoundingClientRect();
    card.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, altKey: true, clientX: r.left + 10, clientY: r.top + 10 }));
    return String(Math.round(r.top - h1.bottom));
  });
  assert.deepEqual(await app.locator('.loupe-measure').allTextContents(), [expected]);
  await app.locator('body').evaluate(() => dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' })));
  assert.equal(await app.locator('.loupe-measure').count(), 0, 'releasing Alt clears it');
  await page.keyboard.press('Escape');
});

test('a token declared in several apps of a monorepo maps to the one with the value the browser saw', () => {
  const idx = new SourceIndex(repo({
    'apps/site/globals.css': ':root {\n  --font-sans: ui-sans-serif, system-ui;\n}\n',
    'src/app/styles/app.css': ':root {\n  --font-sans: "Geist", system-ui;\n}\n.dark {\n  --bg: #000;\n}\n:root {\n  --bg: #fff;\n}\n',
  }));
  assert.equal(idx.tokenDef('--font-sans', ':root', '"Geist", system-ui').file, 'src/app/styles/app.css');
  assert.equal(idx.tokenDef('--bg', '.dark').line, 5);
  assert.equal(idx.tokenDef('--bg', ':root').line, 8);
});

test('a token whose browser value matches none of several declarations is not claimed', () => {
  const idx = new SourceIndex(repo({ 'a/x.css': ':root {\n  --f: a;\n}\n', 'b/y.css': ':root {\n  --f: b;\n}\n' }));
  assert.equal(idx.tokenDef('--f', ':root', 'ui-sans-serif'), null);
  assert.equal(idx.tokenDef('--g', ':root', 'x'), null, 'undeclared');
  const one = new SourceIndex(repo({ 'apps/site/g.css': ':root {\n  --font-sans: var(--font-body), sans-serif;\n}\n' }));
  assert.equal(one.tokenDef('--font-sans', ':root', 'ui-sans-serif, system-ui'), null, 'a single declaration with another value is someone else\'s');
  assert.equal(one.tokenDef('--font-sans', ':root', 'var(--font-body),  sans-serif').line, 2);
});

test('a bare container with nothing to match offers located elements inside it and its owning component', () => {
  const idx = new SourceIndex(repo({ 'src/components/ProjectCard.tsx': CARD, 'src/app/page.tsx': PAGE }));
  const r = idx.locate({
    tag: 'article', text: '', classes: '', attrs: {},
    react: { components: ['ProjectCard', 'Page'], sites: [] },
    nearby: [
      { selector: 'article > div', tag: 'div', text: 'Nowhere in the source', classes: '', attrs: {} },
      { selector: 'article > h3', tag: 'h3', text: '', classes: 'text-sm font-semibold tracking-tight', attrs: {} },
      { selector: 'article > button', tag: 'button', text: 'Open', classes: '', attrs: { 'aria-label': 'Open project', type: 'button' } },
    ],
  });
  assert.deepEqual(r.candidates, []);
  assert.deepEqual(r.owner, { name: 'ProjectCard', file: 'src/components/ProjectCard.tsx', line: 3 });
  assert.deepEqual(r.nearby.map((n) => [n.selector, n.file, n.line]), [
    ['article > h3', 'src/components/ProjectCard.tsx', 6],
    ['article > button', 'src/components/ProjectCard.tsx', 8],
  ], 'unlocatable entries are left out');
  assert.match(r.nearby[0].snippet, /<h3 className=/);
});

let home;
test('a click on <main> offers the heading inside it, with its line, over GET and POST', async () => {
  ({ frames: [home] } = await s.loupe.api('POST', '/api/frames', { frames: [{ name: 'Home', path: '/', group: 'Home' }] }));
  const r = await s.loupe.api('GET', `/api/source/${home.id}?selector=main`);
  assert.deepEqual(r.candidates, [], 'nothing of its own to match');
  const h1 = r.nearby.find((n) => n.text === 'Buffalo, building');
  assert.ok(h1, JSON.stringify(r.nearby));
  assert.equal(h1.file, 'server.mjs');
  assert.equal(h1.tag, 'h1');
  assert.match(fs.readFileSync(path.join(root, 'server.mjs'), 'utf8').split('\n')[h1.line - 1], /<h1>Buffalo, building<\/h1>/);
  const again = await s.loupe.api('GET', `/api/source/${home.id}?selector=${encodeURIComponent(h1.selector)}`);
  assert.equal(again.element.text, 'Buffalo, building', 'a nearby selector names that element');
  // The canvas posts the element info it got from the frame: same answer.
  const posted = await s.loupe.api('POST', '/api/source/locate', { element: r.element });
  assert.deepEqual(posted.nearby, r.nearby);
});

test('an element reports the tokens its styles use, with where each is declared', async () => {
  const r = await s.loupe.api('GET', `/api/source/${home.id}?selector=button`);
  const by = Object.fromEntries(r.tokens.map((t) => [t.name, t]));
  assert.deepEqual(by['--button-bg'], {
    prop: 'background', name: '--button-bg', value: '#141414', selector: ':root', declared: 'var(--accent)',
    source: { file: 'tokens.css', line: 5, selector: ':root', value: 'var(--accent)' },
  });
  assert.equal(by['--radius'].prop, 'border-radius');
  assert.equal(by['--radius'].value, '8px');
  assert.equal(by['--radius'].source.line, 3);
  assert.equal(new Set(r.tokens.map((t) => t.name)).size, r.tokens.length, 'deduped');
});
