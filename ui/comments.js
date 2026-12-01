// Notes: pins on the canvas, the Notes tab, and thread popovers. An agent's answer always lands
// in a note's thread, with what it changed (Keep / Revert) and a way to continue its session.
import { h, icon, ago, world, overlay, canvas, $ } from './dom.js';
import { state, on, api, frameById, commentById } from './state.js';
import { registerLeftTab } from './registry.js';
import { toScreen, zoomToItems } from './view.js';
import { patch, runJob } from './actions.js';
import { toast } from './toast.js';

const pins = new Map(); // commentId -> button
let filter = 'open'; // open | running | done

const jobs = () => state.board.jobs ?? [];
// The newest job on a note (jobs are newest first).
const jobOf = (c) => jobs().find((j) => j.commentId === c.id) ?? null;
const running = (c) => jobOf(c)?.status === 'running';
// An agent answered and you haven't opened the thread since.
const unread = (c) => c.seen === false;

const pinned = (c) => c.status === 'open' || unread(c) || filter === 'done';

export function renderPins() {
  const open = state.board.comments.filter((c) => c.status === 'open');
  const alive = new Set();
  for (const c of state.board.comments) {
    if (!pinned(c)) continue;
    const f = frameById(c.frameId);
    if (!f) continue;
    alive.add(c.id);
    const n = open.indexOf(c) + 1;
    let pin = pins.get(c.id);
    if (!pin) {
      pin = h('button', { 'data-comment': c.id });
      world.append(pin);
      pins.set(c.id, pin);
    }
    const pos = state.dragging?.has(f.id) ? state.dragging.pos(f) : f;
    const cls = `pin${c.author === 'agent' ? ' agent' : ''}${c.status === 'resolved' ? ' resolved' : ''}${running(c) ? ' working' : ''}${unread(c) ? ' unread' : ''}`;
    if (pin.className !== cls) pin.className = cls;
    pin.title = unread(c) ? `New answer: ${c.text}` : c.text;
    const label = n > 0 ? String(n) : '✓';
    if (pin.textContent !== label) pin.textContent = label;
    pin.style.left = `${pos.x + c.dx}px`;
    pin.style.top = `${pos.y + c.dy}px`;
  }
  for (const [id, pin] of pins) if (!alive.has(id)) { pin.remove(); pins.delete(id); }
}

// ---------- what a job changed, and its session ----------
const filesOpen = new Set(); // jobIds whose file list is expanded
const diffs = new Map(); // jobId -> patch text, once fetched

const shellQuote = (s) => (/^[\w./~-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

function continueButton(job) {
  if (!job.sessionId || job.status === 'running') return null;
  const cmd = `cd ${shellQuote(job.cwd)} && claude --resume ${job.sessionId}`;
  return h('button', { class: 'link', title: cmd, onclick: (e) => {
    e.stopPropagation();
    navigator.clipboard.writeText(cmd).then(() => toast('Copied'), (err) => toast(`Couldn't copy: ${err.message}`));
  } }, 'Continue in terminal');
}

// "Changed N files", expandable to the names and then the diff; Keep and Revert.
function changes(job) {
  if (job.status === 'running') return null;
  if (job.reviewError) return h('p', { class: 'jerror' }, job.reviewError);
  if (!job.files) return null; // not a git repo, or a job that doesn't edit code
  if (!job.files.length) return h('div', { class: 'changes' }, h('span', { class: 'muted' }, 'No files changed'));
  const n = job.files.length;
  const expanded = filesOpen.has(job.id);
  const diff = diffs.get(job.id);
  const showDiff = async () => {
    try {
      const res = await fetch(`/api/jobs/${job.id}/patch`);
      if (!res.ok) throw new Error((await res.json()).error ?? `HTTP ${res.status}`);
      diffs.set(job.id, await res.text());
    } catch (e) { toast(e.message); return; }
    rerender();
  };
  const keep = () => api('PATCH', `/api/items/${job.id}`, { kept: true }, { human: false }).catch((e) => toast(e.message));
  const revert = () => api('POST', `/api/jobs/${job.id}/revert`, {}, { human: false }).then(() => toast('Reverted'), (e) => toast(e.message));
  return h('div', { class: `changes${job.reverted ? ' reverted' : ''}` },
    h('button', { class: 'chead', 'aria-expanded': String(expanded), onclick: (e) => { e.stopPropagation(); expanded ? filesOpen.delete(job.id) : filesOpen.add(job.id); rerender(); } },
      icon('caret'), h('span', {}, `${job.reverted ? 'Reverted' : 'Changed'} ${n} file${n === 1 ? '' : 's'}`)),
    expanded ? [
      h('ul', { class: 'cfiles' }, job.files.map((f) => h('li', { title: f }, f))),
      diff != null ? h('pre', { class: 'cdiff' }, diff) : h('button', { class: 'link', onclick: (e) => { e.stopPropagation(); showDiff(); } }, 'Show diff'),
      h('p', { class: 'hint' }, 'Includes any edits made to these files while it ran.'),
    ] : null,
    job.reverted ? null : h('div', { class: 'btns' },
      job.kept ? h('span', { class: 'muted' }, 'Kept') : h('button', { class: 'btn', onclick: (e) => { e.stopPropagation(); keep(); } }, 'Keep'),
      h('button', { class: 'btn', onclick: (e) => { e.stopPropagation(); revert(); } }, 'Revert')));
}

function rerender() {
  renderPanel();
  if (state.pop?.commentId) openThread(state.pop.commentId, true);
}

// ---------- the Notes tab ----------
let panel;
const word = (j) => (j.status === 'running' ? ago(j.startedAt) : j.status);
const frameName = (id) => frameById(id)?.name ?? (id ? 'Deleted frame' : 'No frame');

function noteRow(c) {
  const f = frameById(c.frameId);
  const job = jobOf(c);
  const working = job?.status === 'running';
  return h('div', { class: `citem ${c.status}${unread(c) ? ' unread' : ''}` },
    h('button', { class: 'cmain', onclick: () => { if (f) zoomToItems([f]); setTimeout(() => openThread(c.id), 260); } },
      h('div', { class: 'meta' },
        unread(c) ? h('span', { class: 'udot', title: 'New answer' }) : null,
        h('b', {}, c.author === 'agent' ? 'Agent' : 'You'), h('span', {}, f?.name ?? 'Deleted frame'), h('span', {}, ago(c.createdAt)),
        c.replies.length ? h('span', {}, `${c.replies.length} repl${c.replies.length === 1 ? 'y' : 'ies'}`) : null),
      h('p', {}, c.text),
      working ? h('div', { class: 'cwork' }, h('span', { class: 'jdot' }), h('span', { 'data-activity': job.id }, job.activity?.at(-1) ?? 'Agent working…')) : null),
    job ? continueButton(job) : null);
}

// A job with no note (Mobbin, 21st.dev, a frame-less ask, a variation) keeps its own row.
function jobRow(j) {
  const f = frameById(j.frameId);
  const last = j.activity?.at(-1);
  return h('div', { class: `job ${j.status}`, 'data-job': j.id },
    h('button', { class: 'jhead', onclick: () => { if (f) zoomToItems([f]); } },
      h('span', { class: 'jdot' }), h('span', { class: 'jtitle' }, j.title), h('span', { class: 'jmeta' }, word(j))),
    h('div', { class: 'jframe' }, frameName(j.frameId)),
    j.status === 'running' ? h('div', { class: 'jlast', 'data-activity': j.id }, last ?? 'Starting…') : (j.result ? h('p', { class: 'jresult clamp' }, j.result) : null),
    j.error ? h('p', { class: 'jerror' }, j.error) : null,
    j.status === 'running' ? h('button', { class: 'link', onclick: () => api('POST', `/api/jobs/${j.id}/cancel`, {}, { human: false }).catch((e) => toast(e.message)) }, 'Cancel') : null,
    h('div', { class: 'jextra' }, changes(j), continueButton(j)));
}

const FILTERS = {
  open: { label: 'Open', note: (c) => c.status === 'open', job: (j) => j.status === 'running' },
  running: { label: 'Running', note: running, job: (j) => j.status === 'running' },
  done: { label: 'Done', note: (c) => c.status === 'resolved', job: (j) => j.status !== 'running' },
};

function renderPanel() {
  const open = state.board.comments.filter((c) => c.status === 'open');
  const count = $('#comments-count');
  if (count) count.textContent = open.length ? String(open.length) : '';
  if (!panel) return;
  const loose = jobs().filter((j) => !j.commentId || !commentById(j.commentId));
  const rows = (k) => [
    ...state.board.comments.filter(FILTERS[k].note).map((c) => ({ at: c.createdAt, el: () => noteRow(c) })),
    ...loose.filter(FILTERS[k].job).map((j) => ({ at: j.startedAt, el: () => jobRow(j) })),
  ];
  const list = rows(filter).sort((a, b) => (a.at < b.at ? 1 : -1)).map((r) => r.el());
  const empty = {
    open: 'Select a frame, click anything inside it and comment on that exact element, or ask an agent. Its answer lands in the note. Agents read notes over MCP.',
    running: 'No agents running.',
    done: 'Resolved notes and finished agent runs show up here.',
  }[filter];
  panel.replaceChildren(
    h('div', { class: 'nfilter', role: 'group', 'aria-label': 'Show' }, Object.entries(FILTERS).map(([k, f]) => {
      const n = rows(k).length;
      return h('button', { 'aria-pressed': String(filter === k), onclick: () => { filter = k; renderPanel(); renderPins(); } }, f.label, n ? h('span', { class: 'n' }, String(n)) : null);
    })),
    h('div', { class: 'clist' }, list.length ? list : h('p', { class: 'hint', style: 'padding:8px' }, empty)),
  );
}

registerLeftTab({ id: 'comments', label: 'Notes', order: 200, mount: (el) => { panel = el; renderPanel(); } });

// ---------- popovers ----------
export function placePop() {
  if (!state.pop) return;
  const s = toScreen(state.pop.wx, state.pop.wy);
  const el = state.pop.el;
  const w = el.offsetWidth || 288;
  const left = Math.min(Math.max(8, s.x + 16), canvas.clientWidth - w - 8);
  const top = Math.min(Math.max(8, s.y - 12), canvas.clientHeight - el.offsetHeight - 72);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

export function closePop() {
  const pop = state.pop;
  pop?.el.remove();
  state.pop = null;
  pop?.onClose?.();
}

export function openThread(commentId, refresh = false) {
  const c = commentById(commentId);
  const f = c && frameById(c.frameId);
  if (!c || !f) return;
  // Don't pull the reply box out from under you while you type.
  if (refresh && state.pop?.el.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
  const draft = refresh ? state.pop?.el.querySelector('textarea')?.value : '';
  const scroll = refresh ? state.pop?.el.querySelector('.cdiff')?.scrollTop : 0;
  closePop();
  // Opening the thread reads the answer. Not an undo step.
  if (unread(c) && !refresh) api('PATCH', `/api/items/${c.id}`, { seen: true }, { human: false }).catch((e) => toast(e.message));
  const ta = h('textarea', { class: 'input', placeholder: 'Reply', rows: '2' });
  if (draft) ta.value = draft;
  const reply = async () => {
    const text = ta.value.trim();
    if (!text) return;
    await api('POST', `/api/comments/${c.id}/reply`, { text, author: 'you' }).catch((e) => toast(e.message));
  };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); reply(); }
    if (e.key === 'Escape') closePop();
  });
  const job = jobOf(c);
  const working = job?.status === 'running';
  const msg = (who, text, at) => h('div', { class: 'msg' }, h('div', { class: 'who' }, h('b', {}, who === 'agent' ? 'Agent' : 'You'), ` · ${ago(at)}`), h('p', {}, text));
  const el = h('div', { class: 'pop', role: 'dialog', 'aria-label': 'Note' },
    c.element ? h('div', { class: 'el', title: c.selector ?? '' }, `${c.element.tag}${c.element.text ? ` · “${c.element.text.slice(0, 48)}”` : ''}`) : null,
    h('div', { class: 'thread' }, msg(c.author, c.text, c.createdAt), c.replies.map((r) => msg(r.author, r.text, r.at))),
    working ? h('div', { class: 'working' }, h('span', { class: 'jdot' }), h('span', { 'data-activity': job.id }, job.activity?.at(-1) ?? 'Agent working…'),
      h('button', { class: 'link', onclick: () => api('POST', `/api/jobs/${job.id}/cancel`, {}, { human: false }).catch((e) => toast(e.message)) }, 'Cancel')) : null,
    job && !working ? changes(job) : null,
    job && !working ? continueButton(job) : null,
    ta,
    c.status === 'open' && !working ? h('div', { class: 'btns' },
      h('button', { class: 'btn', onclick: () => { runJob({ kind: 'fix', frameId: c.frameId, commentId: c.id }); closePop(); } }, icon('spark'), 'Fix with agent'),
      h('button', { class: 'btn', onclick: () => { runJob({ kind: '21st', frameId: c.frameId, commentId: c.id }); closePop(); } }, icon('blocks'), '21st.dev options')) : null,
    h('div', { class: 'row2' },
      h('button', { class: 'link', onclick: () => api('DELETE', `/api/items/${c.id}`).then(closePop) }, 'Delete'),
      h('div', { class: 'btns' },
        h('button', { class: 'btn', onclick: () => patch(c.id, { status: c.status === 'open' ? 'resolved' : 'open' }).then(closePop) }, c.status === 'open' ? 'Resolve' : 'Reopen'),
        h('button', { class: 'btn primary', onclick: reply }, 'Reply'))));
  overlay.append(el);
  if (scroll) { const d = el.querySelector('.cdiff'); if (d) d.scrollTop = scroll; }
  state.pop = { el, wx: f.x + c.dx, wy: f.y + c.dy, commentId: c.id };
  placePop();
}

const showThread = (c) => {
  const f = frameById(c.frameId);
  if (f) zoomToItems([f]);
  setTimeout(() => openThread(c.id), 260);
};

// ---------- a toast when an agent finishes ----------
let lastStatus = new Map();
function notify() {
  for (const j of jobs()) {
    if (lastStatus.get(j.id) !== 'running' || j.status === 'running') continue;
    const c = j.commentId && commentById(j.commentId);
    const what = `${j.title}: ${j.status}`;
    toast(c ? [`${what} — `, h('button', { class: 'link', onclick: () => showThread(c) }, 'Show')] : what, j.status === 'done' ? 'ok' : j.status === 'failed' ? 'err' : null);
  }
  lastStatus = new Map(jobs().map((j) => [j.id, j.status]));
}

on('snapshot', () => { renderPins(); renderPanel(); notify(); });
// Everything about a job the list and threads show, except its streamed activity: that only
// rewrites its own line, so a streaming agent never rebuilds a row under your cursor.
const JOB_FIELDS = ['status', 'title', 'commentId', 'files', 'reverted', 'kept', 'sessionId', 'result', 'error', 'reviewError'];
function streamActivity(ids) {
  for (const id of ids) {
    const j = jobs().find((x) => x.id === id);
    const line = j?.activity?.at(-1);
    if (!line) continue;
    for (const el of document.querySelectorAll(`[data-activity="${id}"]`)) if (el.textContent !== line) el.textContent = line;
  }
}

on('ops', (ch) => {
  const comments = ch.has('comments');
  const jobState = ch.structural('jobs', JOB_FIELDS);
  const frames = ch.structural('frames', ['x', 'y', 'name']);
  if (comments || jobState || frames) renderPins();
  if (comments || jobState || ch.structural('frames', ['name'])) renderPanel();
  if (state.pop?.commentId && (ch.touches(state.pop.commentId) || jobState)) {
    if (!commentById(state.pop.commentId)) closePop();
    else openThread(state.pop.commentId, true);
  }
  if (ch.has('jobs')) { streamActivity(ch.ids('jobs')); notify(); }
});
on('view', () => placePop());
on('pop:close', closePop);
// The "2m" ages tick for running jobs.
setInterval(() => { if (jobs().some((j) => j.status === 'running')) renderPanel(); }, 30000);
