// Keyboard. Registered shortcuts (registerKey) run before the built-ins.
import { canvas } from './dom.js';
import { state, emit, kindOf } from './state.js';
import { registry } from './registry.js';
import { zoomAt, fitAll, zoomToItems } from './view.js';
import { select, setSelection, selectedBoxes } from './selection.js';
import { setTool, setLiveFrame } from './tools.js';
import { addFrame, addVariant, removeItems, nudge, undo, redo } from './actions.js';
import { startRecording, stopRecording, captureState } from './recording.js';
import { playFlow, player, closePlayer } from './player.js';
import { closePop } from './comments.js';
import { setSpace, spaceDown } from './pointer.js';
import { itemById } from './state.js';
import { toast } from './toast.js';
import { SNAP } from './dom.js';

function registered(e) {
  const k = e.key.toLowerCase();
  const mod = !!(e.metaKey || e.ctrlKey);
  for (const r of registry.keys) {
    if (r.key.toLowerCase() !== k) continue;
    if (!!r.mod !== mod) continue;
    if (r.shift != null && !!r.shift !== !!e.shiftKey) continue;
    if (r.when && !r.when(e)) continue;
    e.preventDefault?.();
    r.run(e);
    return true;
  }
  return false;
}

export function handleKey(e) {
  const k = e.key;
  const mod = e.metaKey || e.ctrlKey;
  if (k === 'Escape') {
    if (player) return closePlayer();
    if (state.pop) return closePop();
    if (state.rec) return stopRecording();
    if (state.live) return setLiveFrame(null);
    if (state.tool !== 'move') return setTool('move');
    if (state.selection.size) return select(null);
    return;
  }
  if (registered(e)) return;
  if (mod && (k === 'z' || k === 'Z')) { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && (k === 'y' || k === 'Y')) { e.preventDefault(); return redo(); }
  if (mod && (k === 's' || k === 'S')) { e.preventDefault(); if (state.rec) captureState(); else toast('⌘S captures a state while recording (R)'); return; }
  if (mod && (k === 'd' || k === 'D')) { e.preventDefault(); if (state.sel && kindOf(state.sel) === 'frame') addVariant(state.sel); return; }
  if (mod && (k === 'a' || k === 'A')) { e.preventDefault(); return setSelection([...state.board.frames, ...state.board.refs, ...(state.board.shapes ?? [])].map((x) => x.id), state.sel); }
  if (mod && k === '0') { e.preventDefault(); return zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1 / state.view.z); }
  if (mod && (k === '=' || k === '+')) { e.preventDefault(); return zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.25); }
  if (mod && k === '-') { e.preventDefault(); return zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 0.8); }
  if (mod) return;
  if (e.shiftKey && (k === '!' || k === '1')) return fitAll();
  if (e.shiftKey && (k === '@' || k === '2')) {
    const boxes = selectedBoxes().map(itemById);
    return boxes.length && zoomToItems(boxes);
  }
  switch (k.toLowerCase()) {
    case 'v': return setTool('move');
    case 'h': return setTool('hand');
    case 'i': return setTool(state.tool === 'interact' ? 'move' : 'interact');
    case 'c': return setTool(state.tool === 'comment' ? 'move' : 'comment');
    case 'e': return setTool(state.tool === 'edit' ? 'move' : 'edit');
    case 'r': return state.rec ? stopRecording() : startRecording(state.sel);
    case 'f': return addFrame();
    case 'p': return playFlow(state.sel);
    case 'backspace':
    case 'delete':
      if (state.selection.size && !e.fromFrame) removeItems([...state.selection]);
      return;
    case 'arrowleft': case 'arrowright': case 'arrowup': case 'arrowdown': {
      const ids = selectedBoxes();
      if (!ids.length) return;
      e.preventDefault();
      const d = e.shiftKey ? 32 : SNAP;
      const dx = k === 'ArrowLeft' ? -d : k === 'ArrowRight' ? d : 0;
      const dy = k === 'ArrowUp' ? -d : k === 'ArrowDown' ? d : 0;
      nudge(ids, dx, dy);
      emit('nudge', ids);
      return;
    }
    default:
  }
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (e.key === ' ' && !spaceDown) { setSpace(true); e.preventDefault(); return; }
  handleKey(e);
});
document.addEventListener('keyup', (e) => {
  if (e.key === ' ') setSpace(false);
});
