// The extension seam. A feature module calls these at import time, and is added to the
// canvas with one line in ui/features.js. Core panels use the same calls.
// Everything else a feature needs it imports directly: state.js (state, on, api, lookups),
// view.js, selection.js, actions.js, frames.js, dom.js, toast.js.
export const registry = {
  inspector: [], // { id, kinds, order, render(item, { kind }) -> Node | Node[] | null }
  toolbar: [], // { id, order, render() -> Node, update?() }
  overlays: [], // { id, space: 'world' | 'screen', order, mount(el) }
  tabs: [], // { id, label, order, mount(el), count?() -> string }
  keys: [], // { key, mod?, shift?, label?, hint?, when?(e), run(e) }
  frameMessages: new Map(), // type -> [handler(msg, frame, rec)]
  frameBadges: [], // { id, order, render(frame) -> Node | null }
  frameDecorators: [], // { id, update(frame, rec) }
  sse: new Map(), // event type -> [handler(data)]
  frameSrc: [], // (frame, url) -> url | undefined
  liveFilters: [], // (frame) -> false to keep a frame a still
  canvasTools: new Map(), // tool id -> { down(e, { rect, drag, world }) }
};

const byOrder = (list) => list.sort((a, b) => (a.order ?? 500) - (b.order ?? 500));
const replace = (list, entry) => {
  const i = list.findIndex((x) => x.id && x.id === entry.id);
  if (i >= 0) list.splice(i, 1, entry); else list.push(entry);
  byOrder(list);
  return entry;
};

// A section of the right panel. kinds: ['frame'] | ['ref'] | ['edge'] | ['board'] | ['multi'] | ['comment'] | ...
// 'board' renders when nothing is selected, 'multi' when several things are.
export const registerInspectorSection = (s) => replace(registry.inspector, { kinds: ['frame'], ...s });
// A control in the bottom toolbar. render() is called whenever tools/recording change.
export const registerToolbarItem = (t) => replace(registry.toolbar, t);
// A layer over the canvas. 'world' layers pan and zoom with frames (use world coords);
// 'screen' layers sit above, in canvas pixels. mount(el) once; subscribe to events yourself.
export const registerOverlay = (o) => replace(registry.overlays, { space: 'world', ...o });
// A tab in the left panel.
export const registerLeftTab = (t) => replace(registry.tabs, t);
// A keyboard shortcut. key is KeyboardEvent.key (case-insensitive). Runs before built-ins.
export const registerKey = (k) => { registry.keys.push(k); return k; };
// Messages posted by the injected script inside frames ({ loupe: true, type, ... }).
export function registerFrameMessage(type, handler) {
  if (!registry.frameMessages.has(type)) registry.frameMessages.set(type, []);
  registry.frameMessages.get(type).push(handler);
}
// A tag in a frame's label (next to Live / REC / Agent).
export const registerFrameBadge = (b) => replace(registry.frameBadges, b);
// Called after a frame renders, with its element record { root, body, still, iframe, label }.
export const registerFrameDecorator = (d) => replace(registry.frameDecorators, d);
// A server-sent event your server feature emits with ctx.sendEvent(type, data).
export function registerSSE(type, handler) {
  if (!registry.sse.has(type)) registry.sse.set(type, []);
  registry.sse.get(type).push(handler);
}
// Where a frame loads from. Each transform gets the URL so far and may return another
// (a per-frame origin, a draft file). Message origins follow automatically.
export const registerFrameSrc = (fn) => { registry.frameSrc.push(fn); return fn; };
// A canvas tool that handles pointer-down itself when it's the current tool (drawing tools).
// down(e, { rect, drag(e, { move, up }), world: { x, y } }).
export const registerCanvasTool = (t) => { registry.canvasTools.set(t.id, t); return t; };
// Veto running a frame live (semantic zoom, say). Return false to keep it a still.
export const registerLiveFilter = (fn) => { registry.liveFilters.push(fn); return fn; };
