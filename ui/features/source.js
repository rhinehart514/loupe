// Edit tool (E): click an element in a live frame, see the file and line that render it, and
// change its text or classes in place. The edit is written to the source; the frame
// hot-reloads. Agents do the same with loupe_source / loupe_edit_source.
import { h, icon } from '../dom.js';
import { state, on, api } from '../state.js';
import { registerFrameMessage, registerInspectorSection } from '../registry.js';
import { section, field, input, renderInspector } from '../inspector.js';
import { select } from '../selection.js';
import { postTo } from '../frames.js';
import { toast } from '../toast.js';

// { frameId, selector, element, located: { root, candidates, confident } | null, at: candidate index, error, undo }
let picked = null;

async function locate(p) {
  try {
    p.located = await api('POST', '/api/source/locate', { element: p.element });
    p.at = 0;
  } catch (e) { p.error = e.message; }
  if (picked === p) renderInspector(true);
}

registerFrameMessage('inspect', (m, f) => {
  const again = m.again && picked?.frameId === f.id;
  const p = { frameId: f.id, selector: m.selector, element: m.source, located: null, at: 0, undo: again ? picked.undo : null };
  picked = p;
  if (state.sel !== f.id) select(f.id);
  renderInspector(true);
  locate(p);
  return true;
});

on('tool', (t) => {
  if (t !== 'edit') picked = null;
  renderInspector(true);
});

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
    p.undo = { ...r.undo, key };
    c.line = r.line;
    toast(`Saved to ${c.file}:${r.line}`);
    // Once the dev server hot-reloads, read the element again.
    setTimeout(() => picked === p && postTo(p.frameId, { type: 'inspect-again', selector: p.selector }), 900);
  } catch (e) { p.element[key] = from; toast(e.message); }
  renderInspector(true);
}

async function undoEdit() {
  const p = picked;
  if (!p?.undo) return;
  const { key, ...undo } = p.undo;
  try {
    await api('POST', '/api/source/edit', undo);
    if (p.element) p.element[key] = undo.to;
    toast(`Reverted ${p.undo.file}:${p.undo.line}`);
    p.undo = null;
    setTimeout(() => picked === p && postTo(p.frameId, { type: 'inspect-again', selector: p.selector }), 900);
  } catch (e) { toast(e.message); }
  renderInspector(true);
}

const editorUrl = (root, c) => `vscode://file/${root}/${c.file}:${c.line}`;
// The file name and line are what you scan for; the full path is in the tooltip.
const at = (c) => `${c.file.split('/').pop()}:${c.line}`;

registerInspectorSection({
  id: 'frame.element', kinds: ['frame'], order: 150,
  render: (f) => {
    if (state.tool !== 'edit') return null;
    if (!picked || picked.frameId !== f.id) {
      return section('Element', h('p', { class: 'hint' }, 'Click any element in the frame to see where it lives in the code and edit it.'));
    }
    const { element: el, located, error } = picked;
    const comps = el?.react?.components ?? [];
    const head = ['Element', h('span', { class: 'aside' }, `<${el?.tag ?? '?'}>`)];
    const out = [];
    if (comps.length) out.push(h('p', { class: 'hint mono-line', title: comps.join(' ‹ ') }, comps.slice(0, 3).join(' ‹ ')));
    if (error) out.push(h('p', { class: 'hint' }, error));
    else if (!located) out.push(h('p', { class: 'hint' }, 'Finding the source…'));
    else if (!located.candidates.length) out.push(h('p', { class: 'hint' }, 'No source line matches this element. It may come from a library or data.'));
    else {
      const c = located.candidates[picked.at];
      out.push(h('div', { class: 'drift' },
        h('code', { title: `${c.file}:${c.line}\n${c.snippet}` }, at(c)),
        h('a', { class: 'link', href: editorUrl(located.root, c), title: 'Open in your editor' }, 'Open')));
      out.push(h('code', { class: 'snippet' }, c.snippet));
      if (!located.confident && located.candidates.length > 1) {
        out.push(h('p', { class: 'hint' }, 'Not sure. Other matches:'));
        out.push(h('div', { class: 'edgelist' }, located.candidates.map((x, i) => (i === picked.at ? null : h('div', { class: 'edgerow' },
          h('span', { class: 'via', title: `${x.file}:${x.line}\n${x.snippet}` }, at(x)),
          h('button', { class: 'link', onclick: () => { picked.at = i; renderInspector(true); } }, 'Use'))))));
      }
      if (el.text && located.text?.length) {
        const t = located.text[0];
        const elsewhere = t.file !== c.file || Math.abs(t.line - c.line) > 3;
        out.push(field('Text', input(el.text, (v) => edit('text', v))));
        if (elsewhere) out.push(h('div', { class: 'edgerow' }, h('span', { class: 'via', title: `${t.file}:${t.line}\n${t.snippet}` }, `Text is set in ${at(t)}`), h('a', { class: 'link', href: editorUrl(located.root, t) }, 'Open')));
      } else if (el.text) out.push(field('Text', h('span', { class: 'hint', title: 'Not a literal in the source: data, a variable or a translation' }, el.text)));
      const literalClasses = c.hits.includes('classes');
      if (el.classes && literalClasses) {
        const ta = h('textarea', { class: 'input mono', spellcheck: 'false', rows: 3 }, el.classes);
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
      if (picked.undo) out.push(h('div', { class: 'btns' }, h('button', { class: 'btn', onclick: undoEdit }, icon('reload'), 'Undo last edit')));
    }
    const style = Object.entries(el?.style ?? {});
    if (style.length) {
      out.push(h('details', { class: 'styles' }, h('summary', {}, 'Computed styles'),
        h('div', { class: 'keys' }, style.map(([k, v]) => h('div', {}, h('span', {}, k), h('code', { title: v }, v))))));
    }
    const node = section(head, ...out);
    node.classList.add('element');
    return node;
  },
});
