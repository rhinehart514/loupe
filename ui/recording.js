// Using a frame live records the flow. Every click and keystroke is a step. A new URL makes
// the next frame to the right, linked by what you clicked; ⌘S captures a state that has no
// URL (an open menu, a modal, a half-filled form) as a frame that replays its steps.
// Those frames are pending (faint, with Keep) until you keep one or click it. When you stop
// using frames live, the ones you didn't keep are removed. Only Keep is an undo step.
import { canvas, nameFromPath } from './dom.js';
import { state, on, emit, api, frameById } from './state.js';
import { select } from './selection.js';
import { setLiveFrame } from './tools.js';
import { toScreen, fitTo, animateTo } from './view.js';
import { reloadFrame, postModes } from './frames.js';
import { batch, whenPresent } from './actions.js';
import { toast } from './toast.js';

const PENDING_MAX = 8;
const pendingFrames = () => state.board.frames.filter((f) => f.pending);
const using = () => !!state.live || state.tool === 'interact';

// The frame you're working in. Starts with live use, follows each new step.
function setRec(next) {
  const prev = state.rec?.frameId ?? null;
  state.rec = next;
  emit('rec', { prev, next: next?.frameId ?? null });
  postModes();
}
function follow(id) {
  if (state.rec?.frameId === id) return;
  setRec({ frameId: id, actions: [], lastAction: null, busy: false });
}

// Leaving live use: drop what wasn't kept. Not an undo step (it never was one).
async function stop() {
  if (state.rec) setRec(null);
  const drop = pendingFrames();
  if (!drop.length) return;
  for (const f of drop) f.pending = 'dropping'; // a late Keep can't save it
  try {
    await api('POST', '/api/batch', { ops: drop.map((f) => ({ op: 'remove', id: f.id })), label: 'Discard pending' }, { human: false });
  } catch (e) { toast(e.message); }
}

on('live', ({ next }) => { if (next) follow(next); else if (!using()) stop(); });
on('tool', () => { if (!using()) stop(); });
on('rec:stop', () => { if (state.live) setLiveFrame(null); else stop(); });

// Keep a pending frame and every pending frame before it in the flow, as one undo step.
// A flow that starts in Unsorted gets its own group, named after where it starts.
export function keep(id) {
  const chain = [];
  let f = frameById(id);
  while (f?.pending === true) {
    chain.push(f);
    const e = state.board.edges.find((x) => x.to === f.id);
    f = e && frameById(e.from);
  }
  if (!chain.length) return Promise.resolve();
  const root = f;
  const group = root?.group === 'Unsorted' ? `${root.name} flow` : root?.group ?? chain.at(-1).group;
  const ids = new Set(chain.map((x) => x.id));
  for (const x of chain) x.pending = false; // so leaving live use right after doesn't drop it
  const ops = [
    ...(root && root.group !== group ? [{ op: 'update', id: root.id, patch: { group } }] : []),
    ...chain.map((x) => ({ op: 'update', id: x.id, patch: { pending: false, group } })),
    ...state.board.edges.filter((e) => e.pending && ids.has(e.to)).map((e) => ({ op: 'update', id: e.id, patch: { pending: false } })),
  ];
  return batch(ops, chain.length > 1 ? `Keep ${chain.length} frames` : 'Keep frame');
}
on('keep', keep);

export async function recordStep(fromId, { path, steps, name }) {
  const rec = state.rec;
  const from = frameById(fromId);
  if (!rec || !from || rec.busy) return;
  if (pendingFrames().length >= PENDING_MAX) { toast(`${PENDING_MAX} frames waiting: keep the ones you want, or press Esc`); return; }
  rec.busy = true;
  const action = rec.actions.slice();
  const via = rec.lastAction?.label ?? '';
  try {
    // Not an undo step: Keep is.
    const { frames: [nf] } = await api('POST', '/api/frames', {
      after: fromId, path, steps, name: name ?? nameFromPath(path), target: from.target, width: from.width, height: from.height, via, action: action.length ? action : undefined, pending: true,
    }, { human: false });
    await whenPresent(nf.id);
    if (state.rec !== rec) return;
    rec.actions = [];
    rec.lastAction = null;
    const prev = rec.frameId;
    rec.frameId = nf.id;
    if (state.live) setLiveFrame(nf.id); // before selecting, so live use carries on there
    select(nf.id);
    emit('rec', { prev, next: nf.id });
    postModes();
    reloadFrame(fromId); // the frame you worked in goes back to its own state
    const sc = toScreen(nf.x + nf.width, nf.y + nf.height);
    if (sc.x > canvas.clientWidth - 40 || sc.y > canvas.clientHeight - 80) {
      const v = fitTo([from, nf], 80, state.view.z);
      if (v) animateTo(v);
    }
  } catch (e) {
    toast(e.message);
  } finally {
    rec.busy = false;
  }
}

export function captureState() {
  const rec = state.rec;
  if (!rec) return toast('Use a frame live (double-click it) first');
  const f = frameById(rec.frameId);
  if (!rec.actions.length) return toast('Do something in the frame first, then capture');
  const label = rec.lastAction?.label ?? 'state';
  recordStep(f.id, { path: f.path, steps: [...(f.steps ?? []), ...rec.actions], name: `${f.name} · ${label}` });
}

// From the injected script, in any frame you're using live.
export function recordAction(id, m) {
  if (!using()) return;
  follow(id);
  const acts = state.rec.actions;
  const prev = acts[acts.length - 1];
  if (m.step?.do === 'type' && prev?.do === 'type' && prev.selector === m.step.selector) acts[acts.length - 1] = m.step;
  else if (m.step) acts.push(m.step);
  state.rec.lastAction = { label: m.label, at: Date.now() };
}
