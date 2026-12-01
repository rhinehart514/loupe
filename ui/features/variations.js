// Variations section of the frame inspector: start a set (each in its own worktree and dev
// server), follow it, use one (applied to your checkout) or discard them all.
import { h, icon } from '../dom.js';
import { state, on, api, frameById } from '../state.js';
import { registerInspectorSection, registerFrameBadge } from '../registry.js';
import { section, renderInspector } from '../inspector.js';
import { renderFrameLabel } from '../frames.js';
import { select } from '../selection.js';
import { toast } from '../toast.js';

const sets = () => state.board.variations ?? [];
const setFor = (frameId) => sets().find((v) => v.frameId === frameId || v.items.some((i) => i.frameId === frameId));
const STATUS = { queued: 'Queued', worktree: 'Making worktree', installing: 'Installing', starting: 'Starting app', working: 'Agent working', failed: 'Failed' };
let draft = { prompt: '', mode: 'creative', count: 3 };
let busy = false;

async function act(fn, ok) {
  if (busy) return;
  busy = true;
  renderInspector(true);
  try { toast(ok(await fn())); } catch (e) { toast(e.message); }
  busy = false;
  renderInspector(true);
}

function itemRow(v, it) {
  const job = it.jobId ? (state.board.jobs ?? []).find((j) => j.id === it.jobId) : null;
  const status = job ? (job.status === 'running' ? 'Agent working' : job.status === 'done' ? 'Ready' : job.status === 'failed' ? `Agent failed: ${job.error ?? ''}` : job.status) : STATUS[it.status] ?? it.status;
  const f = it.frameId && frameById(it.frameId);
  return h('div', { class: 'edgerow', title: it.error ?? job?.result ?? '' },
    h('b', {}, `${it.n}`),
    h('span', { class: 'via' }, it.error ? `Failed: ${it.error}` : status),
    f ? h('button', { class: 'link', onclick: () => select(f.id) }, 'Show') : null,
    h('button', { class: 'link', disabled: busy || !it.frameId, onclick: () => act(() => api('POST', `/api/variations/${v.id}/use`, { n: it.n }), (r) => `Applied variation ${r.used} to your checkout: ${r.files.length} file${r.files.length === 1 ? '' : 's'}, uncommitted`) }, 'Use'));
}

registerInspectorSection({
  id: 'frame.variations', kinds: ['frame'], order: 450,
  render: (f) => {
    const v = setFor(f.id);
    if (v) {
      return section(['Variations', h('span', { class: 'aside' }, v.mode)],
        h('p', { class: 'hint' }, v.prompt),
        v.dirty ? h('p', { class: 'hint' }, 'They start from your last commit; uncommitted changes aren’t in them.') : null,
        h('div', { class: 'edgelist' }, v.items.map((it) => itemRow(v, it))),
        h('div', { class: 'btns' }, h('button', { class: 'btn danger', disabled: busy, onclick: () => act(() => api('POST', `/api/variations/${v.id}/discard`, {}), () => 'Discarded the variations') }, 'Discard all')));
    }
    const ta = h('textarea', { class: 'input', rows: 2, placeholder: 'What should they explore? e.g. make the empty state lead to a first action', spellcheck: 'true' }, draft.prompt);
    ta.addEventListener('input', () => { draft.prompt = ta.value; });
    ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) start(); });
    const seg = (key, opts) => h('div', { class: `seg seg${opts.length}`, role: 'group' }, opts.map(([label, val]) =>
      h('button', { 'aria-pressed': String(draft[key] === val), onclick: () => { draft[key] = val; renderInspector(true); } }, label)));
    const start = () => act(() => api('POST', '/api/variations', { frameId: f.id, ...draft }), (r) => `Starting ${r.items.length} variations in their own worktrees`).then(() => { draft.prompt = ''; });
    return section('Variations',
      ta,
      seg('mode', [['Layout', 'layout'], ['Style', 'style'], ['Creative', 'creative']]),
      seg('count', [['2', 2], ['3', 3], ['4', 4]]),
      h('div', { class: 'btns' }, h('button', { class: 'btn primary', disabled: busy, onclick: start }, icon('spark'), 'Explore variations')),
      h('p', { class: 'hint' }, 'Each runs in its own git worktree and dev server and lands below. Use one to apply it to your checkout.'));
  },
});

registerFrameBadge({
  id: 'variation', order: 300,
  render: (f) => {
    const v = setFor(f.id);
    const it = v?.items.find((i) => i.frameId === f.id);
    return it ? h('span', { class: 'tgt' }, `Variation ${it.n}`) : null;
  },
});

on('ops', (ch) => {
  const b = ch.kind('variations');
  const jobsChanged = ch.kind('jobs');
  if (!b && !jobsChanged) return;
  if (b) for (const v of sets()) for (const it of v.items) { const f = it.frameId && frameById(it.frameId); if (f) renderFrameLabel(f); }
  if (state.sel && setFor(state.sel)) renderInspector();
});
