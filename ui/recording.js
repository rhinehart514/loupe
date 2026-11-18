// Recording a flow. Every click and keystroke is a step. A new URL makes a new frame; ⌘S
// captures a state that has no URL (an open menu, a modal, a half-filled form) as a frame
// that replays its steps.
import { canvas, nameFromPath } from './dom.js';
import { state, on, emit, api, frameById } from './state.js';
import { select } from './selection.js';
import { setLiveFrame } from './tools.js';
import { toScreen, fitTo, animateTo } from './view.js';
import { reloadFrame, postModes } from './frames.js';
import { whenPresent } from './actions.js';
import { toast } from './toast.js';

function setRec(next) {
  const prev = state.rec?.frameId ?? null;
  state.rec = next;
  emit('rec', { prev, next: next?.frameId ?? null });
  postModes();
}

export function startRecording(id) {
  const f = id && frameById(id);
  if (!f) { toast('Select a frame to record from'); return; }
  if (state.tool !== 'move') { state.tool = 'move'; emit('tool', 'move'); }
  setLiveFrame(null);
  select(id);
  setRec({ frameId: id, actions: [], lastAction: null, steps: 0, busy: false });
  toast('Recording. Click through the app. New pages become frames; ⌘S captures a state.', true);
}

export function stopRecording(silent = false) {
  const rec = state.rec;
  if (!rec) return;
  setRec(null);
  if (!silent) toast(rec.steps ? `Recorded ${rec.steps} step${rec.steps === 1 ? '' : 's'}` : 'Stopped recording');
}
on('rec:stop', ({ silent } = {}) => stopRecording(silent));

export async function recordStep(fromId, { path, steps, name }) {
  const rec = state.rec;
  const from = frameById(fromId);
  if (!rec || !from || rec.busy) return;
  rec.busy = true;
  const action = rec.actions.slice();
  const via = rec.lastAction?.label ?? '';
  try {
    const { frames: [nf] } = await api('POST', '/api/frames', {
      after: fromId, path, steps, name: name ?? nameFromPath(path), target: from.target, width: from.width, height: from.height, via, action: action.length ? action : undefined,
    });
    await whenPresent(nf.id);
    if (state.rec !== rec) return;
    rec.actions = [];
    rec.lastAction = null;
    rec.steps += 1;
    const prev = rec.frameId;
    rec.frameId = nf.id;
    select(nf.id);
    emit('rec', { prev, next: nf.id });
    postModes();
    reloadFrame(fromId); // the frame you worked in goes back to its own state
    const sc = toScreen(nf.x + nf.width, nf.y + nf.height);
    if (sc.x > canvas.clientWidth - 40 || sc.y > canvas.clientHeight - 80) {
      const v = fitTo([from, nf], 80, state.view.z);
      if (v) animateTo(v);
    }
    toast(`Step ${rec.steps + 1}: ${nf.name}`, true);
  } catch (e) {
    toast(e.message);
  } finally {
    rec.busy = false;
  }
}

export function captureState() {
  const rec = state.rec;
  if (!rec) return toast('Start recording (R) first');
  const f = frameById(rec.frameId);
  if (!rec.actions.length) return toast('Do something in the frame first, then capture');
  const label = rec.lastAction?.label ?? 'state';
  recordStep(f.id, { path: f.path, steps: [...(f.steps ?? []), ...rec.actions], name: `${f.name} · ${label}` });
}

// From the injected script while recording.
export function recordAction(id, m) {
  if (state.rec?.frameId !== id) return;
  const acts = state.rec.actions;
  const prev = acts[acts.length - 1];
  if (m.step?.do === 'type' && prev?.do === 'type' && prev.selector === m.step.selector) acts[acts.length - 1] = m.step;
  else if (m.step) acts.push(m.step);
  state.rec.lastAction = { label: m.label, at: Date.now() };
}
