// Tokens tab: the app's CSS custom properties as the selected frame renders them. Typing a
// value previews it in every live frame of that target; Enter writes the declaration in the
// repo's CSS (the frames then hot-reload from the real file). Esc drops the preview.
import { h } from '../dom.js';
import { state, on, api, frameById, kindOf } from '../state.js';
import { registerLeftTab } from '../registry.js';
import { els, postTo } from '../frames.js';
import { toast } from '../toast.js';

let host = null;
let data = null; // { frameId, root, tokens, error }
let query = '';
let loading = null;

const sourceFrame = () => (state.sel && kindOf(state.sel) === 'frame' ? frameById(state.sel) : state.board.frames[0]) ?? null;

async function load(force = false) {
  const f = sourceFrame();
  if (!f) { data = null; return render(); }
  if (!force && (data?.frameId === f.id || loading === f.id)) return;
  loading = f.id;
  render();
  try {
    const r = await api('GET', `/api/tokens/${f.id}`);
    data = { frameId: f.id, ...r };
  } catch (e) { data = { frameId: f.id, tokens: [], error: e.message }; }
  loading = null;
  render();
}

// Preview in every live frame that shows the same app.
function preview(name, value) {
  const f = frameById(data?.frameId);
  if (!f) return;
  for (const [id, rec] of els) {
    const g = frameById(id);
    if (rec.iframe && g?.target === f.target) postTo(id, { type: 'token', name, value });
  }
}

async function commit(t, value) {
  value = value.trim();
  const pname = (t.alias ?? t).name;
  if (!value || value === t.value) { preview(pname, null); return; }
  try {
    const to = t.alias ?? t; // aliases are edited where the value lives
    const r = await api('POST', '/api/tokens', { name: to.name, value, selector: to.source?.selector ?? to.selector, declared: to.source?.value ?? to.declared });
    toast(`${to.name} → ${value} in ${r.file.split('/').pop()}:${r.line}`);
    // Every row that shows this declaration now has the new value (the token itself and aliases).
    for (const u of data?.tokens ?? []) {
      if (u.name === to.name) { u.value = value; if (u.source) u.source.value = value; }
      if (u.alias?.name === to.name && u.alias.source) u.alias.source.value = value;
    }
    t.value = value;
    // The file change hot-reloads; then the preview override can go.
    // No reload here: it would replace an input you may be typing in. Values update in place.
    setTimeout(() => preview(pname, null), 1200);
  } catch (e) {
    preview(pname, null);
    toast(e.message);
  }
}

const toHex = (rgb) => {
  const m = String(rgb).match(/\d+(\.\d+)?/g);
  if (!m || m.length < 3) return '#000000';
  return `#${m.slice(0, 3).map((x) => Math.round(Number(x)).toString(16).padStart(2, '0')).join('')}`;
};

function row(t) {
  const pname = (t.alias ?? t).name; // previews go where the edit will
  const editable = !!t.source;
  const inp = h('input', { class: 'input mono', value: t.value, spellcheck: 'false', disabled: !editable, 'aria-label': t.name });
  inp.addEventListener('input', () => preview(pname, inp.value));
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') inp.blur();
    if (e.key === 'Escape') { inp.value = t.value; preview(pname, null); inp.blur(); }
  });
  inp.addEventListener('blur', () => commit(t, inp.value));
  let swatch = null;
  if (t.kind === 'color') {
    swatch = h('label', { class: 'tok-swatch', style: `background:${t.resolved}`, title: editable ? 'Pick a color' : t.resolved });
    if (editable) {
      const pick = h('input', { type: 'color', value: toHex(t.resolved), 'aria-label': `Pick ${t.name}` });
      pick.addEventListener('input', () => { inp.value = pick.value; swatch.style.background = pick.value; preview(pname, pick.value); });
      pick.addEventListener('change', () => commit(t, pick.value));
      swatch.append(pick);
    }
  }
  const s = t.alias?.source ?? t.source;
  const where = s ? `${t.alias ? `${t.name} → ${t.alias.name}\n` : ''}${s.file}:${s.line}${s.selector ? ` (${s.selector})` : ''}` : 'Not declared in this repo\'s CSS (a library or set at run time)';
  return h('div', { class: 'tok', title: where },
    swatch ?? h('span', { class: 'tok-kind' }, t.kind === 'size' ? 'px' : t.kind === 'number' ? '#' : '··'),
    h('span', { class: 'tok-name' }, t.name.replace(/^--/, '')),
    inp);
}

const GROUPS = [['color', 'Colors'], ['size', 'Sizes'], ['number', 'Numbers'], ['other', 'Other']];

function render() {
  if (!host) return;
  const f = sourceFrame();
  if (!f) return host.replaceChildren(h('p', { class: 'hint pad' }, 'Add a frame to read its tokens.'));
  const head = h('div', { class: 'tok-head' },
    h('input', { class: 'input', placeholder: 'Filter tokens', value: query, spellcheck: 'false', 'aria-label': 'Filter tokens',
      oninput: (e) => { query = e.target.value.toLowerCase(); renderList(); },
      onkeydown: (e) => e.stopPropagation() }),
    h('p', { class: 'hint' }, `From ${f.name}`, loading ? ' · reading…' : ''));
  const list = h('div', { class: 'tok-list' });
  host.replaceChildren(head, list);
  function renderList() {
    if (data?.error) return list.replaceChildren(h('p', { class: 'hint pad' }, data.error));
    if (!data || data.frameId !== f.id) return list.replaceChildren();
    const shown = data.tokens.filter((t) => !query || t.name.toLowerCase().includes(query) || t.value.toLowerCase().includes(query));
    if (!data.tokens.length) return list.replaceChildren(h('p', { class: 'hint pad' }, 'This app declares no CSS custom properties on :root.'));
    list.replaceChildren(...GROUPS.map(([kind, label]) => {
      const ts = shown.filter((t) => t.kind === kind);
      return ts.length ? h('div', { class: 'tok-group' }, h('h4', {}, label, h('span', {}, String(ts.length))), ts.map(row)) : null;
    }).filter(Boolean));
  }
  renderList();
}

registerLeftTab({ id: 'tokens', label: 'Tokens', order: 250, mount: (el) => { host = el; render(); } });

// Read when the tab opens or the frame it reads from changes.
document.addEventListener('click', (e) => { if (e.target.closest?.('[data-tab="tokens"]')) load(); });
on('select', () => { if (state.tab === 'tokens') load(); });
on('snapshot', () => { if (state.tab === 'tokens') load(); });
