// The current tool (move, hand, interact, comment, edit).
import { state, emit } from './state.js';

export function setTool(tool) {
  if (state.rec && tool !== 'record') emit('rec:stop', { silent: true });
  state.tool = tool;
  if (tool !== 'move' && state.live) {
    const prev = state.live;
    state.live = null;
    emit('live', { prev, next: null });
  }
  emit('pop:close');
  emit('tool', tool);
}

export function setLiveFrame(id) {
  const prev = state.live;
  if (prev === id) return;
  state.live = id;
  emit('live', { prev, next: id });
}
