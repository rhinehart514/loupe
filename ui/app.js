// Loupe canvas. Vanilla ES modules, no build. The board comes from the server over SSE as
// ops; every mutation goes through the JSON API, so agents (MCP) and you edit the same
// board live. This file only wires the modules together; see ARCHITECTURE.md.
import { h, $, icon, canvas, world, overlay } from './dom.js';
import { state, on, connect, api } from './state.js';
import { toast } from './toast.js';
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
let switchingTo = null; // the product being opened, while the server restarts on it
// A dev server Loupe started shows starting / up / crashed; crashed keeps its last log lines
// in the tooltip and offers Restart. Servers you started yourself show reachable or not.
function targetRow(name, t) {
  const status = t.owned?.status ?? (t.up ? 'up' : 'down');
  const title = status === 'crashed' ? `${t.owned.error ?? 'Crashed'}\n\n${t.owned.log || 'No output'}`
    : status === 'starting' ? `Starting: ${t.owned.cmd}`
      : t.up ? 'Connected' : 'Not reachable';
  const restart = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.textContent = 'Restarting…';
    try { await api('POST', `/api/targets/${encodeURIComponent(name)}/restart`); } catch (err) { toast(err.message); b.disabled = false; b.textContent = 'Restart'; }
  };
  return h('div', { class: 'target', 'data-up': String(!!t.up), 'data-status': status, title },
    h('span', { class: 'dot' }), h('b', {}, name),
    status === 'starting' ? h('span', { class: 'tstate' }, 'Starting…')
      : status === 'crashed' ? h('span', { class: 'tstate' }, 'Crashed')
        : h('code', {}, t.url.replace(/^https?:\/\//, '')),
    status === 'crashed' ? h('button', { class: 'btn tbtn', onclick: restart }, 'Restart') : null);
}
function renderTargets() {
  if (!switchingTo) $('#project').textContent = state.project;
  $('#targets').replaceChildren(...Object.entries(state.targets).map(([name, t]) => targetRow(name, t)));
}

// The product menu: your products with a repo on this machine. Picking one restarts Loupe on
// that repo (same port); the page reloads once it answers.
async function mountProducts() {
  let products;
  try { ({ products } = await api('GET', '/api/products', null, { human: false })); } catch (e) { toast(`Product list: ${e.message}`); return; }
  if (!products.some((p) => !p.current)) return;
  const name = $('#project');
  const btn = h('button', { class: 'doc-switch', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'Switch product' });
  name.replaceWith(btn);
  btn.append(name, icon('caret', 14, 16));
  const menu = h('div', { class: 'pmenu', role: 'menu', hidden: true });
  btn.closest('.panel-head').append(menu);
  const home = (dir) => dir.replace(/^\/(Users|home)\/[^/]+/, '~');
  const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  const pick = async (p) => {
    close();
    if (p.current) return;
    btn.disabled = true;
    switchingTo = p;
    name.textContent = `Opening ${p.name}…`;
    try { await api('POST', '/api/products/switch', { id: p.id }); } catch (e) {
      toast(e.message);
      btn.disabled = false;
      switchingTo = null;
      renderTargets();
      return;
    }
    // The server goes away, then comes back on the other repo (or this one, if that couldn't open).
    let wentDown = false;
    for (const t0 = Date.now(); Date.now() - t0 < 180000;) {
      await new Promise((r) => setTimeout(r, 400));
      let now;
      try { ({ products: now } = await api('GET', '/api/products', null, { human: false })); } catch { wentDown = true; continue; }
      if (now.find((x) => x.id === p.id)?.current) return location.reload();
      if (wentDown) {
        toast(`Couldn't open ${p.name}. The terminal running Loupe says why.`);
        return setTimeout(() => location.reload(), 3000);
      }
    }
    toast(`${p.name} didn't open within 3 minutes. Check the terminal running Loupe.`);
  };
  menu.append(...products.map((p) => h('button', { class: 'prow', role: 'menuitemradio', 'aria-checked': String(p.current), onclick: () => pick(p) },
    h('span', { class: 'pname' }, p.name), h('code', {}, home(p.root)))));
  btn.addEventListener('click', () => {
    if (!menu.hidden) return close();
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    (menu.querySelector('[aria-checked="true"]') ?? menu.firstChild).focus();
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.children];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { close(); btn.focus(); } else if (e.key === 'ArrowDown') items[(i + 1) % items.length].focus();
    else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length].focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) close(); });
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
mountProducts();

// A handle for tests and the devtools console. Not an API.
window.loupe = { state, registry, els };

// While space is held, shields stay up so dragging pans instead of clicking into the app.
document.head.append(h('style', {}, 'body.space .frame .shield{display:block!important}'));
