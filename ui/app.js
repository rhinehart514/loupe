// Loupe canvas. Vanilla ES modules, no build. The board comes from the server over SSE as
// ops; every mutation goes through the JSON API, so agents (MCP) and you edit the same
// board live. This file only wires the modules together; see ARCHITECTURE.md.
import { h, $, canvas, world, overlay } from './dom.js';
import { state, on, connect } from './state.js';
import { registry } from './registry.js';
import { applyView, fitAll } from './view.js';
import './frames.js';
import './lod.js';
import './edges.js';
import './comments.js';
import './layers.js';
import './agents-panel.js';
import './inspector.js';
import './toolbar.js';
import './recording.js';
import './player.js';
import './pointer.js';
import './keys.js';
import './messages.js';
import './features.js';
import { renderToolbar } from './toolbar.js';
import { renderInspector } from './inspector.js';
import { els } from './frames.js';

// ---------- left tabs ----------
function buildTabs() {
  const nav = $('#tabs');
  const host = $('#tabpanels');
  const show = (id) => {
    state.tab = id;
    for (const b of nav.children) b.setAttribute('aria-selected', String(b.dataset.tab === id));
    for (const p of host.children) p.hidden = p.id !== id;
  };
  for (const t of registry.tabs) {
    nav.append(h('button', { role: 'tab', 'data-tab': t.id, 'aria-selected': 'false', 'aria-controls': t.id, onclick: () => show(t.id) },
      t.label, h('span', { id: `${t.id}-count`, class: 'count' })));
    const panel = h('div', { id: t.id, class: 'scroll', role: 'tabpanel', hidden: true });
    host.append(panel);
    t.mount(panel);
  }
  show(registry.tabs[0]?.id);
}

// ---------- overlays ----------
function mountOverlays() {
  for (const o of registry.overlays) {
    const el = h('div', { class: `layer layer-${o.space}`, 'data-overlay': o.id });
    (o.space === 'screen' ? overlay : world).append(el);
    o.mount(el);
  }
}

// ---------- header ----------
function renderTargets() {
  $('#project').textContent = state.project;
  $('#targets').replaceChildren(...Object.entries(state.targets).map(([name, t]) =>
    h('div', { class: 'target', 'data-up': String(!!t.up), title: t.up ? 'Connected' : 'Not reachable' },
      h('span', { class: 'dot' }), h('b', {}, name), h('code', {}, t.url.replace(/^https?:\/\//, '')))));
}
on('targets', renderTargets);
on('snapshot', (data) => {
  renderTargets();
  if (!state.loaded) {
    state.loaded = true;
    document.title = `${data.project} — Loupe`;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(`loupe:view:${data.project}`)); } catch { /* none */ }
    if (saved?.z > 0) { state.view = saved; applyView({ interactive: false }); } else requestAnimationFrame(fitAll);
  }
});
on('tool', () => { canvas.dataset.tool = state.tool; });

buildTabs();
mountOverlays();
canvas.dataset.tool = state.tool;
window.addEventListener('resize', () => applyView({ interactive: false }));
applyView({ interactive: false });
renderToolbar();
renderInspector();
connect();

// A handle for tests and the devtools console. Not an API.
window.loupe = { state, registry, els };

// While space is held, shields stay up so dragging pans instead of clicking into the app.
document.head.append(h('style', {}, 'body.space .frame .shield{display:block!important}'));
