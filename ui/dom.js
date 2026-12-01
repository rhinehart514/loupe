// Tiny DOM helpers and icons. No framework.
export const $ = (s, el = document) => el.querySelector(s);

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

export const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));

export const ICON = {
  move: '<path d="M5 3.5 18.5 9.6l-5.9 1.7-2 5.7z"/>',
  hand: '<path d="M8 11V5.5a1.5 1.5 0 0 1 3 0V10m0-.5V4a1.5 1.5 0 0 1 3 0v6m0-4.5a1.5 1.5 0 0 1 3 0V13a6 6 0 0 1-6 6h-.6a6 6 0 0 1-4.6-2.2L3.6 14a1.5 1.5 0 0 1 2.3-1.9L8 14"/>',
  interact: '<path d="M9 9l10.5 3.8-4.6 1.7-1.7 4.6z"/><path d="M5 5.5 3.5 4M9 3V1.2M5 9H3"/>',
  edit: '<path d="M13.5 4.5l4 4L8 18H4v-4z"/><path d="M11.5 6.5l4 4"/>',
  comment: '<path d="M4 18.5V7.5a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H8z"/>',
  record: '<circle cx="11" cy="11" r="7.5"/><circle cx="11" cy="11" r="3" fill="currentColor" stroke="none"/>',
  frame: '<path d="M6 2.5v17M16 2.5v17M2.5 6h17M2.5 16h17"/>',
  desktop: '<rect x="1.5" y="2.5" width="11" height="7.5" rx="1"/><path d="M5 12.5h4"/>',
  mobile: '<rect x="4" y="1.5" width="6" height="11" rx="1.2"/>',
  image: '<rect x="1.5" y="2" width="11" height="10" rx="1.2"/><circle cx="5" cy="5.5" r="1"/><path d="m2 11 3.5-3.5 2.5 2.5 1.5-1.5 3 3"/>',
  caret: '<path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  open: '<path d="M6 3H3v8h8V8M8 2.5h3.5V6M11.5 2.5 6.5 7.5"/>',
  reload: '<path d="M11.5 7A4.5 4.5 0 1 1 10 3.6M11.5 1.5v3h-3"/>',
  camera: '<path d="M2 4.5h2.5l1-1.5h3l1 1.5H12v7H2z"/><circle cx="7" cy="7.8" r="2"/>',
  plus: '<path d="M7 2.5v9M2.5 7h9"/>',
  arrow: '<path d="M2 7h10M8.5 3.5 12 7l-3.5 3.5"/>',
  play: '<path d="M4 2.5v9l7.5-4.5z" fill="currentColor" stroke="none"/>',
  spark: '<path d="M7 1.5v3M7 9.5v3M1.5 7h3M9.5 7h3M3.2 3.2l1.6 1.6M9.2 9.2l1.6 1.6M3.2 10.8l1.6-1.6M9.2 4.8l1.6-1.6"/>',
  mobbin: '<rect x="2" y="1.5" width="10" height="11" rx="2"/><path d="M4.5 4.5h5M4.5 7h5M4.5 9.5h3"/>',
  blocks: '<rect x="1.5" y="1.5" width="4.5" height="4.5" rx="1"/><rect x="8" y="1.5" width="4.5" height="4.5" rx="1"/><rect x="1.5" y="8" width="4.5" height="4.5" rx="1"/><rect x="8" y="8" width="4.5" height="4.5" rx="1"/>',
};

export const icon = (name, size = 14, vb = 14) => h('span', { html: `<svg viewBox="0 0 ${vb} ${vb}" width="${size}" height="${size}" aria-hidden="true">${ICON[name]}</svg>` }).firstChild;

export function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function nameFromPath(p) {
  const clean = p.split(/[?#]/)[0].replace(/^\/|\/$/g, '');
  if (!clean) return 'Home';
  const s = clean.split('/').join(' / ').replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const SNAP = 8;
export const snap = (n) => Math.round(n / SNAP) * SNAP;
export const VIEWPORTS = {
  Desktop: [1440, 900],
  Laptop: [1280, 800],
  Tablet: [834, 1112],
  Mobile: [390, 844],
};

export const canvas = $('#canvas');
export const world = $('#world');
export const overlay = $('#overlay');

// Remove an iframe safely. If it holds keyboard focus, focus moves to the canvas first and
// the iframe goes on the next turn: removing a focused frame mid-keystroke leaves the
// browser delivering the key-up to a frame that no longer exists.
export function dropIframe(iframe) {
  if (!iframe) return;
  if (document.activeElement === iframe) {
    canvas.focus({ preventScroll: true });
    iframe.style.visibility = 'hidden';
    setTimeout(() => iframe.remove(), 150);
  } else iframe.remove();
}
