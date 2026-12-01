// Mutations the canvas makes. Every one goes through the API (marked human, so it's an
// undo step); the server streams the resulting ops back to every canvas.
import { canvas, snap, VIEWPORTS } from './dom.js';
import { state, api, emit, frameById, itemById } from './state.js';
import { toWorld, zoomToItems } from './view.js';
import { select } from './selection.js';
import { toast } from './toast.js';
import { setTool } from './tools.js';

export const patch = (id, body) => api('PATCH', `/api/items/${id}`, body).catch((e) => toast(e.message));

// One undo step for many edits: [{ op: 'update', id, patch } | { op: 'remove', id }].
export const batch = (ops, label) => (ops.length ? api('POST', '/api/batch', { ops, label }).catch((e) => toast(e.message)) : Promise.resolve());

export function moveItems(moves, label = 'Move') {
  return batch(moves.map(({ id, x, y }) => ({ op: 'update', id, patch: { x, y } })), label);
}

export function nudge(ids, dx, dy) {
  const moves = ids.map(itemById).filter(Boolean).map((it) => ({ id: it.id, x: it.x + dx, y: it.y + dy }));
  for (const m of moves) Object.assign(itemById(m.id), { x: m.x, y: m.y }); // optimistic
  return moveItems(moves, 'Nudge');
}

export async function removeItems(ids) {
  if (!ids.length) return;
  if (state.rec && ids.includes(state.rec.frameId)) emit('rec:stop');
  select(null);
  await batch(ids.map((id) => ({ op: 'remove', id })), ids.length > 1 ? `Delete ${ids.length}` : 'Delete');
}
export const removeItem = (id) => removeItems([id]);

// A step can be a file edit (source, token): `effect` is what it wrote, for panels showing it.
async function travel(dir) {
  try {
    const r = await api('POST', `/api/${dir}`, {});
    if (!r.ok) toast(`Nothing to ${dir}`);
    else if (r.effect) emit('effect', r.effect);
  } catch (e) { toast(e.message); }
}
export const undo = () => travel('undo');
export const redo = () => travel('redo');

export async function runJob(body) {
  try {
    const job = await api('POST', '/api/jobs', body, { human: false });
    toast(`Agent started: ${job.title}`);
    return job;
  } catch (e) { toast(e.message); return null; }
}

// Wait until the board mirror has an item the server just created.
export function whenPresent(id, ms = 3000) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const check = () => {
      if (itemById(id) || performance.now() - t0 > ms) return resolve(itemById(id));
      requestAnimationFrame(check);
    };
    check();
  });
}

// With a path (⌘P "New frame at /settings"), the frame goes at the end of the selected
// frame's row and the view goes to it; without one, at the center, path field focused.
export async function addFrame({ path } = {}) {
  const sel = state.sel && frameById(state.sel);
  const [w, hh] = sel ? [sel.width, sel.height] : VIEWPORTS.Desktop;
  const c = toWorld(canvas.clientWidth / 2, canvas.clientHeight / 2);
  const at = path && sel ? {} : { x: snap(c.x - w / 2), y: snap(c.y - hh / 2) };
  try {
    const { frames: [f] } = await api('POST', '/api/frames', {
      path: path ?? sel?.path ?? '/',
      target: sel?.target ?? 'main',
      group: sel?.group,
      width: w,
      height: hh,
      ...at,
    });
    await whenPresent(f.id);
    setTool('move');
    select(f.id);
    if (path) return zoomToItems([frameById(f.id)]);
    requestAnimationFrame(() => {
      const path = document.querySelector('#inspector .input.mono');
      path?.focus();
      path?.select();
    });
  } catch (e) { toast(e.message); }
}

export async function addVariant(id) {
  const f = frameById(id);
  if (!f) return;
  try {
    const { frames: [v] } = await api('POST', '/api/frames', { near: f.id, path: f.path, target: f.target, group: f.group, width: f.width, height: f.height, name: `${f.name} · variant` });
    await whenPresent(v.id);
    select(v.id);
    toast('Variant added below. Point it at another target (a worktree) or path.');
  } catch (e) { toast(e.message); }
}
