// Element -> source. Given what the injected script saw about an element (own text, classes,
// attributes, React component chain and JSX call sites), find the lines in the repo that
// render it, and make small exact edits there (text, classes). No build plugin: it reads the
// repo the way you would, so it works on any stack, best on React dev builds.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EXT = /\.(jsx?|tsx?|mjs|cjs|vue|svelte|astro|html?|mdx|css|scss|sass|less)$/i;
const STYLE = /\.(css|scss|sass|less)$/i;
const TESTS = /(^|\/)(__tests__|__mocks__|tests?|e2e|stories)\/|\.(test|spec|stories)\.[a-z]+$/i;
const SKIP = /(^|\/)(node_modules|\.git|\.next|\.loupe|dist|build|out|coverage|\.turbo|\.vercel)(\/|$)/;
const MAX_BYTES = 600_000;

const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A hashed CSS-module class back to its module and local name.
// Turbopack: states-module__-Fo1nq__title. Webpack (Next): page_title__x7d8f.
function cssModuleClass(c) {
  let m = c.match(/^(.+?)-module__[\w-]+?__([\w-]+)$/);
  if (m) return { mod: m[1], local: m[2] };
  m = c.match(/^([A-Za-z][\w-]*?)_([A-Za-z][\w-]*)__[\w-]{5}$/);
  if (m) return { mod: m[1], local: m[2] };
  return null;
}

export class SourceIndex {
  constructor(root) {
    this.root = path.resolve(root);
    this.list = null;
    this.listedAt = 0;
  }

  // Source files, root-relative. git when it can (respects .gitignore), a walk otherwise.
  files() {
    if (this.list && Date.now() - this.listedAt < 3000) return this.list;
    let out;
    try {
      out = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: this.root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n');
    } catch {
      out = [];
      const walk = (dir, rel) => {
        for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
          const r = rel ? `${rel}/${d.name}` : d.name;
          if (SKIP.test(r)) continue;
          if (d.isDirectory()) walk(path.join(dir, d.name), r);
          else out.push(r);
        }
      };
      walk(this.root, '');
    }
    this.list = out.filter((f) => f && EXT.test(f) && !SKIP.test(f));
    this.listedAt = Date.now();
    return this.list;
  }

  abs(file) {
    const abs = path.resolve(this.root, file);
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) throw new Error(`${file} is outside the repo`);
    return abs;
  }

  read(file) {
    const abs = this.abs(file);
    const st = fs.statSync(abs);
    if (st.size > MAX_BYTES) return null;
    return fs.readFileSync(abs, 'utf8');
  }

  // A stack-frame URL (webpack-internal:///(app-pages-browser)/./src/x.tsx, http://host/src/x.tsx?t=1,
  // file:///abs/x.tsx) to a repo file, by longest matching path suffix.
  fileForSite(url) {
    let p = String(url).replace(/[?#].*$/, '')
      .replace(/^webpack-internal:\/\/\//, '').replace(/^file:\/\//, '').replace(/^https?:\/\/[^/]+/, '')
      .replace(/^\([^)]*\)\//, '').replace(/^\[project\]\//, '').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!p) return null;
    const parts = p.split('/');
    for (let i = 0; i < parts.length; i += 1) {
      const suffix = parts.slice(i).join('/');
      const hit = this.files().find((f) => f === suffix || f.endsWith(`/${suffix}`));
      if (hit) return hit;
    }
    return null;
  }

  // Where an element comes from. Returns
  //   candidates: lines that render the element (its tag and classes), best first
  //   text:       lines holding its text literal (often a call site passing a prop)
  //   css:        CSS-module rules behind hashed class names
  //   confident:  the top element candidate clearly wins
  //   owner:      the nearest React component defined in the repo, { name, file, line }, or null
  //   nearby:     when nothing matches the element itself (a bare container), located elements
  //               inside it, { selector, tag, text, file, line, snippet }, at most 5
  //   tokens:     the custom properties it uses, passed through, each with `source`: where it is
  //               declared in the repo ({ file, line, selector, value }) or null
  locate(info) {
    if (!info) throw new Error('No element info');
    const files = this.files().filter((f) => !TESTS.test(f));
    const code = new Map();
    for (const file of files) {
      if (STYLE.test(file)) continue;
      try { const src = this.read(file); if (src) code.set(file, src); } catch { /* unreadable */ }
    }
    const own = this.#locate(info, files, code);
    // Nearby entries are read once; a strong top candidate is worth offering.
    const nearby = [];
    if (!own.candidates.length) {
      const seen = new Set();
      for (const n of info.nearby ?? []) {
        if (nearby.length >= 5) break;
        const r = this.#locate(n, files, code);
        const [top] = r.candidates;
        if (!top || !(r.confident || top.score >= 12) || seen.has(`${top.file}:${top.line}`)) continue;
        seen.add(`${top.file}:${top.line}`);
        nearby.push({ selector: n.selector, tag: n.tag, text: n.text, file: top.file, line: top.line, snippet: top.snippet });
      }
    }
    let defs = null;
    const tokens = (info.tokens ?? []).map((t) => {
      defs ??= this.tokenDefs();
      const d = defs.has(t.name) ? this.tokenDef(t.name, t.selector ?? '', t.declared) : null;
      return { ...t, source: d ? { file: d.file, line: d.line, selector: d.selector, value: d.value } : null };
    });
    return { ...own, nearby, tokens };
  }

  #locate(info, files, code) {
    const needles = [];
    const add = (s, weight, kind) => {
      s = String(s ?? '').trim();
      if (s.length < 2 || needles.some((n) => n.s === s)) return;
      needles.push({ s, weight, kind });
    };
    const classes = String(info.classes ?? '').split(/\s+/).filter(Boolean);
    const modules = classes.map(cssModuleClass).filter(Boolean);
    const plain = classes.filter((c) => !cssModuleClass(c));
    if (plain.length) add(plain.join(' '), 12, 'classes');
    add(info.text, 6, 'text');
    for (const [k, v] of Object.entries(info.attrs ?? {})) {
      if (k === 'role' || k === 'type') continue;
      if (k === 'id' && /^(:r|radix-|headlessui-)|\d{3,}/.test(v)) continue;
      add(v, 6, k);
    }
    // When classes are assembled (cn(), clsx()), the whole string is never in the source; single
    // distinctive classes still are.
    const tokens = plain.filter((c) => c.length >= 5 && /[-:[]/.test(c));
    const tag = info.tag ? new RegExp(`<${info.tag}[\\s>/]`, 'i') : null;

    const siteFiles = new Map(); // file -> [lines]
    for (const s of info.react?.sites ?? []) {
      const f = this.fileForSite(s.file);
      if (f) siteFiles.set(f, [...(siteFiles.get(f) ?? []), s.line]);
    }
    // The nearest component defined in this repo renders the element (skip Link, Slot and
    // other library components); the ones above it get a smaller nudge.
    const defs = (info.react?.components ?? []).slice(0, 6).map((c) => new RegExp(`(function|const|let|class)\\s+${escapeRe(c)}\\b`));
    const names = (info.react?.components ?? []).slice(0, 6);
    const inRepo = defs.map((re, i) => ({ re, name: names[i] })).filter(({ re }) => [...code.values()].some((src) => re.test(src))).slice(0, 3);
    const defines = inRepo.map(({ re }, i) => ({ re, bonus: i === 0 ? 5 : 2 }));
    const primary = inRepo[0]?.name;
    let owner = null;
    if (primary) {
      for (const [file, src] of code) {
        const i = src.split('\n').findIndex((l) => inRepo[0].re.test(l));
        if (i >= 0) { owner = { name: primary, file, line: i + 1 }; break; }
      }
    }

    const results = [];
    const textLines = [];
    for (const [file, src] of code) {
      // CSS modules: in a file importing x.module.css, `.title` / ['title'] is the class.
      const modHere = modules.filter((m) => src.includes(`${m.mod}.module.`) || src.includes(`/${m.mod}.module`));
      const modRes = modHere.map((m) => new RegExp(`\\.${escapeRe(m.local)}\\b|\\[['"]${escapeRe(m.local)}['"]\\]`));
      const strong = modRes.length || needles.some((n) => src.includes(n.s)) || tokens.some((t) => src.includes(t));
      if (!strong) continue;
      const lines = src.split('\n');
      const hits = lines.map((l) => needles.filter((n) => l.includes(n.s)));
      // Which component each line sits in (the nearest top-level definition above it).
      let owner = null;
      const owners = primary ? lines.map((l) => { const m = l.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|class)\s+([A-Z]\w*)/); if (m) owner = m[1]; return owner; }) : [];
      let fileBonus = 0;
      for (const d of defines) if (d.re.test(src)) fileBonus += d.bonus;
      const sites = siteFiles.get(file);
      if (sites) fileBonus += 8;
      for (let i = 0; i < lines.length; i += 1) {
        const own = hits[i];
        const tokenHits = tokens.filter((t) => lines[i].includes(t)).length;
        const modHits = modRes.filter((re) => re.test(lines[i])).length;
        if (info.text && lines[i].includes(info.text)) textLines.push({ file, line: i + 1, snippet: lines[i].trim().slice(0, 200), bonus: fileBonus });
        if (!own.length && tokenHits < 2 && !modHits) continue;
        let score = own.reduce((acc, n) => acc + n.weight, 0) + Math.min(tokenHits, 6) + modHits * 8;
        // Multi-line JSX: needles a few lines away count for half.
        const near = new Set();
        for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 3); j += 1) if (j !== i) for (const n of hits[j]) if (!own.includes(n)) near.add(n);
        for (const n of near) score += n.weight / 2;
        if (tag && tag.test(lines[i])) score += 3;
        if (primary && owners[i] === primary) score += 4;
        score += fileBonus;
        if (sites?.some((l) => Math.abs(l - (i + 1)) <= 12)) score += 4;
        results.push({ file, line: i + 1, score, snippet: lines[i].trim().slice(0, 200), hits: [...own.map((n) => n.kind), ...(tokenHits ? [`${tokenHits} classes`] : []), ...(modHits ? ['css module'] : [])] });
      }
    }
    results.sort((x, y) => y.score - x.score);
    const candidates = results.slice(0, 5);
    const [a, b] = candidates;
    const confident = !!a && a.score >= 8 && (!b || a.score >= b.score * 1.25 || (a.file === b.file && Math.abs(a.line - b.line) <= 3));

    // The text literal: the element's own line when it's there, else the component's caller.
    const rank = (t) => t.bonus + (a && t.file === a.file ? 3 : 0) + (a && t.file === a.file && Math.abs(t.line - a.line) <= 3 ? 20 : 0);
    const text = textLines.sort((x, y) => rank(y) - rank(x)).slice(0, 5).map(({ bonus, ...t }) => t);

    const css = [];
    for (const m of modules) {
      for (const file of files.filter((f) => STYLE.test(f) && path.basename(f).startsWith(`${m.mod}.module.`))) {
        const lines = (this.read(file) ?? '').split('\n');
        const re = new RegExp(`\\.${escapeRe(m.local)}(?![\\w-])`);
        const i = lines.findIndex((l) => re.test(l));
        if (i >= 0) css.push({ file, line: i + 1, rule: `.${m.local}`, snippet: lines[i].trim().slice(0, 200) });
      }
    }
    return { candidates, text, css, confident, components: info.react?.components ?? [], owner };
  }

  // Custom-property declarations in the repo's stylesheets: name -> [{ file, line, selector, value }].
  // A light parse: the selector is whatever opened the enclosing block.
  tokenDefs() {
    const defs = new Map();
    for (const file of this.files().filter((f) => STYLE.test(f) && !TESTS.test(f))) {
      let src;
      try { src = this.read(file); } catch { continue; }
      if (!src) continue;
      const stack = [];
      src.split('\n').forEach((line, i) => {
        const decl = line.match(/^\s*(--[\w-]+)\s*:\s*([^;{}]+?)\s*;/);
        if (decl) {
          const list = defs.get(decl[1]) ?? [];
          list.push({ file, line: i + 1, selector: stack.at(-1) ?? '', value: decl[2] });
          defs.set(decl[1], list);
        }
        for (const m of line.matchAll(/([^{}]*)\{|\}/g)) {
          if (m[0] === '}') stack.pop(); else stack.push(m[1].trim() || stack.at(-1) || '');
        }
      });
    }
    return defs;
  }

  // Which declaration a token in the running app comes from: the only one; else those with the
  // value the browser saw (custom properties keep their text, so none matching means it comes
  // from elsewhere, like a library default or another app in a monorepo), then the one whose
  // block matches the selector it was on (light vs dark).
  tokenDef(name, selector = '', declared = null) {
    let list = this.tokenDefs().get(name) ?? [];
    const norm = (x) => x.replace(/[\s'"]+/g, '').toLowerCase();
    if (declared) {
      const same = list.filter((d) => norm(d.value) === norm(declared));
      if (same.length === 1) return same[0];
      if (!same.length) return null; // the page's value comes from elsewhere (a library default)
      list = same;
    }
    if (list.length <= 1) return list[0] ?? null;
    const sel = norm(selector);
    return list.find((d) => norm(d.selector) === sel)
      ?? list.find((d) => sel && (norm(d.selector).includes(sel) || sel.includes(norm(d.selector))))
      ?? list.find((d) => /dark/i.test(d.selector) === /dark/i.test(selector))
      ?? list[0];
  }

  // Rewrite one custom-property declaration's value. Returns the edit and its inverse.
  setToken(name, value, selector, declared) {
    const d = this.tokenDef(name, selector, declared);
    if (!d) throw new Error(`${name} isn't declared in any stylesheet in this repo (it may come from a library or be set at run time)`);
    const abs = this.abs(d.file);
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    const re = new RegExp(`^(\\s*${escapeRe(name)}\\s*:\\s*)([^;{}]+?)(\\s*;)`);
    if (!re.test(lines[d.line - 1])) throw new Error(`${d.file}:${d.line} changed since it was read`);
    lines[d.line - 1] = lines[d.line - 1].replace(re, (_, a, _v, c) => `${a}${value}${c}`);
    fs.writeFileSync(abs, lines.join('\n'));
    return { name, file: d.file, line: d.line, from: d.value, to: value, undo: { name, value: d.value, selector: d.selector } };
  }

  // Replace `from` with `to` at or near file:line. The match has to be unambiguous: on the line
  // itself first, then within a few lines. Returns the edit and its inverse.
  edit({ file, line, from, to }) {
    if (typeof from !== 'string' || !from) throw new Error('from is required');
    if (typeof to !== 'string') throw new Error('to is required');
    if (from === to) return { file, line, unchanged: true };
    if (!this.files().includes(file)) throw new Error(`${file} isn't a source file in this repo`);
    const abs = this.abs(file);
    const text = fs.readFileSync(abs, 'utf8');
    const lines = text.split('\n');
    const at = Math.min(Math.max(1, Number(line) || 1), lines.length) - 1;
    const count = (s) => s.split(from).length - 1;
    let hitLine = -1;
    if (count(lines[at]) === 1) hitLine = at;
    else if (count(lines[at]) > 1) throw new Error(`"${from}" appears ${count(lines[at])} times on ${file}:${at + 1}. Edit it in your editor or ask an agent.`);
    else {
      const lo = Math.max(0, at - 4);
      const hi = Math.min(lines.length - 1, at + 6);
      const found = [];
      for (let i = lo; i <= hi; i += 1) for (let k = 0; k < count(lines[i]); k += 1) found.push(i);
      if (!found.length) throw new Error(`Couldn't find "${from.slice(0, 80)}" near ${file}:${at + 1}. It may be built at run time (cn(), a variable, a translation).`);
      if (found.length > 1) throw new Error(`"${from.slice(0, 80)}" appears ${found.length} times near ${file}:${at + 1}. Edit it in your editor or ask an agent.`);
      [hitLine] = found;
    }
    lines[hitLine] = lines[hitLine].replace(from, () => to);
    fs.writeFileSync(abs, lines.join('\n')); // in place, so dev-server watchers see the same file
    return { file, line: hitLine + 1, from, to, undo: { file, line: hitLine + 1, from: to, to: from } };
  }
}
