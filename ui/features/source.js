// The element panel. Click an element inside the selected frame and a panel opens next to it:
// the file and line that render it, its text and classes (edited in place, written to the
// source, the frame hot-reloads), the tokens it uses, and one box to comment or ask an agent
// about exactly this element. Agents do the same with loupe_source / loupe_edit_source.
import { h, overlay } from '../dom.js';
import { state, on, api, frameById } from '../state.js';
import { registerFrameMessage } from '../registry.js';
import { field, input } from '../inspector.js';
import { postTo } from '../frames.js';
import { closePop, placePop } from '../comments.js';
import { toast } from '../toast.js';
import { askBox } from './ask.js';

// { frameId, selector, path, point, element, located, at, error, expect }
let picked = null;

const isOpen = () => state.pop?.element && picked;

async function locate(p) {
  try {
    p.located = await api('POST', '/api/source/locate', { element: p.element });
    p.at = 0;
  } catch (e) { p.error = e.message; }
  if (picked === p) render();
}

registerFrameMessage('inspect', (m, f) => {
  const again = m.again && picked?.frameId === f.id && picked.selector === m.selector;
  // After a save, a re-read that still shows the old value is the frame before hot reload.
  const x = again && picked.expect;
  if (x && m.source?.[x.key] !== x.value) return true;
  const p = {
    frameId: f.id, selector: m.selector, path: m.path, point: again ? picked.point : m.point,
    element: { ...m.source, rect: m.element?.rect, role: m.element?.role }, located: null, at: 0,
  };
  picked = p;
  open(f);
  locate(p);
  return true;
});

// After a save, read the element again once the frame shows the change: when it reloads
// (its hello), or, for hot reload that keeps the page, when a re-read finds the new value.
function rereadWhenShown(p, key, value) {
  p.expect = { key, value };
  const t0 = Date.now();
  const poll = () => {
    if (picked !== p || Date.now() - t0 > 10000) return;
    postTo(p.frameId, { type: 'inspect-again', selector: p.selector });
    setTimeout(poll, 700);
  };
  setTimeout(poll, 700);
}
registerFrameMessage('hello', (_m, f) => {
  if (picked?.frameId !== f.id) return;
  picked.expect = null;
  // After core handling, which tells the new page its mode.
  setTimeout(() => picked?.frameId === f.id && postTo(f.id, { type: 'inspect-again', selector: picked.selector }));
});

// ⌘Z / ⇧⌘Z of a source edit: show the text or classes it put back.
on('effect', (e) => {
  const p = picked;
  if (!isOpen() || e.from == null || e.name) return;
  const key = ['text', 'classes'].find((k) => p.element?.[k] === e.from);
  if (!key) return;
  p.element[key] = e.to;
  rereadWhenShown(p, key, e.to);
  render(true);
});

function open(f) {
  if (!state.pop?.element) {
    closePop();
    const el = h('div', { class: 'pop elpanel', role: 'dialog', 'aria-label': 'Element' });
    overlay.append(el);
    state.pop = { el, element: true, onClose: unpick };
  }
  const r = picked.element.rect;
  // Below the element when there's room, at its left edge.
  state.pop.wx = f.x + (r ? r.x : picked.point?.x ?? 0) - 16;
  state.pop.wy = f.y + (r ? r.y + r.height : picked.point?.y ?? 0) + 12;
  render(true);
}

// Closing the panel drops the outline in the frame too.
function unpick() {
  if (picked) postTo(picked.frameId, { type: 'inspect-again', selector: null });
  picked = null;
}

// The selection or tool moving on closes the panel.
on('select', () => { if (isOpen() && state.sel !== picked.frameId) closePop(); });
on('tool', () => { if (isOpen()) closePop(); });
on('live', () => { if (isOpen()) closePop(); });

// key is 'text' or 'classes'. The element's value updates before the request, so a second
// commit of the same field (Enter, then blur) is a no-op instead of a second edit.
// Where each field's literal lives: text often sits at a call site passing it as a prop;
// classes sit on the element's own line.
const whereFor = (p, key) => (key === 'text' ? p?.located?.text?.[0] : p?.located?.candidates[p.at]);

async function edit(key, to) {
  const p = picked;
  const c = whereFor(p, key);
  const from = p?.element?.[key];
  if (!c || !from || from === to) return;
  p.element[key] = to;
  try {
    const r = await api('POST', '/api/source/edit', { file: c.file, line: c.line, from, to });
    c.line = r.line;
    toast(`Saved to ${c.file}:${r.line}`);
    rereadWhenShown(p, key, to);
  } catch (e) { p.element[key] = from; toast(e.message); }
  if (picked === p) render(true);
}

// A token the element uses: preview in the frame while typing, Enter writes the declaration.
async function setToken(t, value) {
  value = value.trim();
  const p = picked;
  if (!value || value === t.value) { postTo(p.frameId, { type: 'token', name: t.name, value: null }); return; }
  try {
    const r = await api('POST', '/api/tokens', { name: t.name, value, selector: t.source.selector, declared: t.source.value });
    toast(`${t.name} → ${value} in ${r.file.split('/').pop()}:${r.line}`);
    t.value = value;
    t.source.value = value;
    setTimeout(() => postTo(p.frameId, { type: 'token', name: t.name, value: null }), 1200);
  } catch (e) {
    postTo(p.frameId, { type: 'token', name: t.name, value: null });
    toast(e.message);
  }
}

function tokenRow(t) {
  const editable = !!t.source;
  const inp = h('input', { class: 'input mono', value: t.value, spellcheck: 'false', disabled: !editable, 'aria-label': t.name });
  inp.addEventListener('input', () => postTo(picked.frameId, { type: 'token', name: t.name, value: inp.value }));
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') inp.blur();
    if (e.key === 'Escape') { inp.value = t.value; postTo(picked.frameId, { type: 'token', name: t.name, value: null }); inp.blur(); }
  });
  inp.addEventListener('blur', () => setToken(t, inp.value));
  const where = t.source ? `${t.source.file}:${t.source.line}${t.source.selector ? ` (${t.source.selector})` : ''}` : 'Not declared in this repo’s CSS';
  return h('div', { class: 'tok', title: `${t.prop}: var(${t.name})\n${where}` },
    /^(#|rgb|hsl|oklch|lab|color\()/.test(t.value) ? h('span', { class: 'tok-swatch', style: `background:${t.value}` }) : h('span', { class: 'tok-kind' }, '··'),
    h('span', { class: 'tok-name' }, t.name.replace(/^--/, '')),
    inp);
}

const editorUrl = (root, c) => `vscode://file/${root}/${c.file}:${c.line}`;
// The file name and line are what you scan for; the full path is in the tooltip.
const at = (c) => `${c.file.split('/').pop()}:${c.line}`;
const reinspect = (selector) => postTo(picked.frameId, { type: 'inspect-again', selector });

function body() {
  const { element: el, located, error } = picked;
  const comps = el?.react?.components ?? [];
  const out = [];
  out.push(h('div', { class: 'elhead' },
    h('b', {}, `<${el?.tag ?? '?'}>`),
    h('span', { class: 'el', title: picked.selector }, el?.text ? `“${el.text.slice(0, 60)}”` : picked.selector),
    h('button', { class: 'link', 'aria-label': 'Close', onclick: closePop }, '✕')));
  if (comps.length) out.push(h('p', { class: 'hint mono-line', title: comps.join(' ‹ ') }, comps.slice(0, 3).join(' ‹ ')));
  if (error) out.push(h('p', { class: 'hint' }, error));
  else if (!located) out.push(h('p', { class: 'hint' }, 'Finding the source…'));
  else if (!located.candidates.length) {
    // A container with nothing of its own: offer what's inside it, and its component.
    const near = located.nearby ?? [];
    out.push(h('p', { class: 'hint' }, near.length || located.owner ? 'Nothing of its own to edit. Inside it:' : 'No source line matches this element. It may come from a library or data.'));
    if (near.length) {
      out.push(h('div', { class: 'edgelist' }, near.map((n) => h('div', { class: 'edgerow' },
        h('button', { class: 'link', onclick: () => reinspect(n.selector), title: n.selector }, `<${n.tag}>${n.text ? ` ${n.text.slice(0, 32)}` : ''}`),
        h('span', { class: 'via', title: `${n.file}:${n.line}\n${n.snippet ?? ''}` }, at(n))))));
    }
    if (located.owner) {
      out.push(h('div', { class: 'edgerow' },
        h('span', { class: 'via', title: `${located.owner.file}:${located.owner.line}` }, `${located.owner.name} in ${at(located.owner)}`),
        h('a', { class: 'link', href: editorUrl(located.root, located.owner) }, 'Open')));
    }
  } else {
    const c = located.candidates[picked.at];
    out.push(h('div', { class: 'drift' },
      h('code', { title: `${c.file}:${c.line}\n${c.snippet}` }, at(c)),
      h('a', { class: 'link', href: editorUrl(located.root, c), title: 'Open in your editor' }, 'Open')));
    if (!located.confident && located.candidates.length > 1) {
      out.push(h('div', { class: 'edgelist' }, h('span', { class: 'hint' }, 'Not sure. Other matches:'), located.candidates.map((x, i) => (i === picked.at ? null : h('div', { class: 'edgerow' },
        h('span', { class: 'via', title: `${x.file}:${x.line}\n${x.snippet}` }, at(x)),
        h('button', { class: 'link', onclick: () => { picked.at = i; render(true); } }, 'Use'))))));
    }
    if (el.text && located.text?.length) {
      const t = located.text[0];
      const elsewhere = t.file !== c.file || Math.abs(t.line - c.line) > 3;
      out.push(field('Text', input(el.text, (v) => edit('text', v))));
      if (elsewhere) out.push(h('div', { class: 'edgerow' }, h('span', { class: 'via', title: `${t.file}:${t.line}\n${t.snippet}` }, `Text is set in ${at(t)}`), h('a', { class: 'link', href: editorUrl(located.root, t) }, 'Open')));
    } else if (el.text) out.push(field('Text', h('span', { class: 'hint', title: 'Not a literal in the source: data, a variable or a translation' }, el.text.slice(0, 120))));
    if (el.classes && c.hits.includes('classes')) {
      const ta = h('textarea', { class: 'input mono', spellcheck: 'false', rows: 2 }, el.classes);
      ta.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ta.blur(); }
        if (e.key === 'Escape') { ta.value = el.classes; ta.blur(); }
      });
      ta.addEventListener('blur', () => { const v = ta.value.replace(/\s+/g, ' ').trim(); if (v !== el.classes) edit('classes', v); });
      out.push(field('Classes', ta));
    }
    for (const r of located.css ?? []) {
      out.push(h('div', { class: 'edgerow' },
        h('span', { class: 'via', title: `${r.file}:${r.line}\n${r.snippet}` }, `${r.rule} in ${at(r)}`),
        h('a', { class: 'link', href: editorUrl(located.root, r) }, 'Open')));
    }
  }
  const tokens = located?.tokens ?? [];
  if (tokens.length) out.push(h('div', { class: 'eltokens' }, h('span', { class: 'hint' }, 'Tokens'), tokens.map(tokenRow)));
  const f = frameById(picked.frameId);
  if (f) out.push(askBox({ frame: f, element: el, selector: picked.selector, path: picked.path, point: picked.point }, { onDone: closePop }));
  return out;
}

// Rebuilds the panel, unless you're typing in it (then only on force).
function render(force = false) {
  if (!isOpen()) return;
  const el = state.pop.el;
  if (!force && el.contains(document.activeElement) && document.activeElement.matches('input,textarea')) return;
  el.replaceChildren(...body().filter(Boolean));
  placePop();
}
