// The Agents tab. A job streaming activity re-renders only its own row.
import { h, ago, $ } from './dom.js';
import { state, on, api, frameById, runningJobs } from './state.js';
import { registerLeftTab } from './registry.js';
import { zoomToItems } from './view.js';
import { toast } from './toast.js';

let host;
const open = new Set();
const recs = new Map(); // jobId -> { el, sig }
let lastStatus = new Map();

function jobEl(j) {
  const f = j.frameId && frameById(j.frameId);
  const expanded = open.has(j.id) || j.status === 'running';
  const last = j.activity?.[j.activity.length - 1];
  return h('div', { class: `job ${j.status}`, 'data-job': j.id },
    h('button', { class: 'jhead', onclick: () => { open.has(j.id) ? open.delete(j.id) : open.add(j.id); renderJob(j, true); if (f) zoomToItems([f]); } },
      h('span', { class: 'jdot' }),
      h('span', { class: 'jtitle' }, j.title),
      h('span', { class: 'jmeta' }, j.status === 'running' ? ago(j.startedAt) : j.status)),
    f ? h('div', { class: 'jframe' }, f.name) : null,
    expanded && j.activity?.length ? h('ol', { class: 'jlog' }, (j.status === 'running' ? j.activity.slice(-5) : j.activity).map((a) => h('li', { class: a.startsWith('→') ? 'tool' : '' }, a))) : (!expanded && last ? h('div', { class: 'jlast' }, last) : null),
    expanded && j.result ? h('p', { class: 'jresult' }, j.result) : null,
    j.error ? h('p', { class: 'jerror' }, j.error) : null,
    j.status === 'running' ? h('button', { class: 'link', onclick: () => api('POST', `/api/jobs/${j.id}/cancel`, {}, { human: false }) }, 'Cancel') : null);
}

function renderJob(j, force = false) {
  const sig = JSON.stringify([j.status, j.title, j.activity, j.result, j.error, open.has(j.id), frameById(j.frameId)?.name]);
  const r = recs.get(j.id);
  if (r && r.sig === sig && !force) return r.el;
  const el = jobEl(j);
  if (r?.el.isConnected) r.el.replaceWith(el);
  recs.set(j.id, { el, sig });
  return el;
}

function renderCount() {
  const n = runningJobs().length;
  const el = $('#agents-count');
  if (el) el.textContent = n ? String(n) : '';
}

export function renderAgents() {
  renderCount();
  if (!host) return;
  const jobs = state.board.jobs ?? [];
  if (!jobs.length) {
    recs.clear();
    host.replaceChildren(h('p', { class: 'hint', style: 'padding:12px' }, 'Agents you start from a frame show up here: Mobbin flows, 21st.dev components, fixes and asks.'));
    return;
  }
  const list = host.querySelector('.jlist') ?? h('div', { class: 'jlist' });
  const kids = jobs.map((j) => renderJob(j));
  if (kids.length !== list.children.length || kids.some((k, i) => list.children[i] !== k)) list.replaceChildren(...kids);
  for (const id of [...recs.keys()]) if (!jobs.some((j) => j.id === id)) recs.delete(id);
  if (list.parentNode !== host) host.replaceChildren(list);
}

function notify() {
  for (const j of state.board.jobs ?? []) {
    const prev = lastStatus.get(j.id);
    if (prev === 'running' && j.status !== 'running') toast(`${j.title}: ${j.status === 'done' ? 'done' : j.status}`);
  }
  lastStatus = new Map((state.board.jobs ?? []).map((j) => [j.id, j.status]));
}

registerLeftTab({ id: 'agents', label: 'Agents', order: 300, mount: (el) => { host = el; renderAgents(); } });

on('snapshot', () => { renderAgents(); notify(); });
on('ops', (ch) => {
  if (!ch.has('jobs')) return;
  renderAgents();
  notify();
});
// The "2m" ages tick for running jobs.
setInterval(() => { for (const j of runningJobs()) renderJob(j, true); }, 30000);
