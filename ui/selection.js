// Selection: a set (multi-select) plus a primary item the inspector shows.
import { state, emit, kindOf } from './state.js';

function commit(next, primary) {
  const prev = new Set(state.selection);
  const prevSel = state.sel;
  state.selection = next;
  state.sel = primary && next.has(primary) ? primary : [...next].at(-1) ?? null;
  const prevLive = state.live;
  if (state.live && state.live !== state.sel) state.live = null;
  if (prevLive !== state.live) emit('live', { prev: prevLive, next: state.live });
  const same = prev.size === next.size && [...prev].every((x) => next.has(x));
  if (!same || prevSel !== state.sel) emit('select', { prev, next, primary: state.sel });
}

// select(id) replaces; select(id, { toggle: true }) adds/removes (shift-click); select(null) clears.
export function select(id, { toggle = false, add = false } = {}) {
  if (!id) return commit(new Set(), null);
  if (toggle || add) {
    const next = new Set(state.selection);
    if (toggle && next.has(id)) { next.delete(id); return commit(next, state.sel === id ? null : state.sel); }
    next.add(id);
    return commit(next, id);
  }
  commit(new Set([id]), id);
}

export const setSelection = (ids, primary) => commit(new Set(ids), primary);
export const isSelected = (id) => state.selection.has(id);
// Things you can move, nudge and delete together: frames, references and drawn shapes.
export const selectedBoxes = () => [...state.selection].filter((id) => ['frame', 'ref', 'shape'].includes(kindOf(id)));
