// Messages from the script injected into every frame (src/inject.js).
import { state, frameById, emit, originFor } from './state.js';
import { registry } from './registry.js';
import { toScreen, zoomAt } from './view.js';
import { els, frameIdForSource, postMode, postTo, markReady } from './frames.js';
import { recordStep, recordAction } from './recording.js';
import { player } from './player.js';
import { openComposer } from './comments.js';
import { handleKey } from './keys.js';
import { toast } from './toast.js';

window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m?.loupe) return;
  if (player && e.source === player.iframe?.contentWindow) {
    if (e.origin !== player.origin) return;
    // Keys pressed while focus is inside the playing app still drive the canvas (Esc closes).
    if (m.type === 'key') handleKey({ key: m.key, shiftKey: !!m.shiftKey, metaKey: !!m.mod, ctrlKey: false, preventDefault() {}, fromFrame: true });
    else player.onMessage(m);
    return;
  }
  const id = frameIdForSource(e.source);
  const f = id && frameById(id);
  if (!f || e.origin !== originFor(f)) return;
  const rec = els.get(id);
  for (const fn of registry.frameMessages.get(m.type) ?? []) {
    try { if (fn(m, f, rec) === true) return; } catch (err) { console.error(`[loupe] frame message ${m.type}`, err); }
  }
  switch (m.type) {
    case 'hello': {
      postMode(id);
      const base = (p) => p.split('#')[0];
      if (f.steps?.length && !rec.replayed && base(m.path) === base(f.path)) {
        rec.replayed = true;
        postTo(id, { type: 'replay', steps: f.steps });
      } else markReady(id);
    }
    // falls through
    case 'location': {
      if (state.rec?.frameId === id && m.path !== f.path) { recordStep(id, { path: m.path }); return; }
      const prev = state.locations.get(id);
      state.locations.set(id, m.path);
      if (prev !== m.path) emit('locations', id);
      break;
    }
    case 'replayed':
      markReady(id);
      if (!m.ok) toast(`${f.name}: couldn’t replay its steps (${m.error})`);
      break;
    case 'action':
      recordAction(id, m);
      break;
    case 'pick':
      openComposer(f, m);
      break;
    case 'key':
      handleKey({ key: m.key, shiftKey: !!m.shiftKey, metaKey: !!m.mod, ctrlKey: false, preventDefault() {}, fromFrame: true });
      break;
    case 'wheel': {
      const sc = toScreen(f.x + m.x, f.y + m.y);
      zoomAt(sc.x, sc.y, Math.exp(-m.deltaY * 0.01));
      break;
    }
    default:
  }
});
