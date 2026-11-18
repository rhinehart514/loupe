// Functions evaluated inside the page. They must be self-contained.

// A compact text outline of what's on screen: structure, boxes, type and color,
// plus a token fingerprint of the page. Cheaper and more precise than a screenshot.
export function OUTLINE({ selector, maxNodes }) {
  const root = selector ? document.querySelector(selector) : document.body;
  if (!root) return `No element matches ${selector}`;
  const lines = [];
  const tok = { fonts: new Map(), sizes: new Map(), colors: new Map(), bgs: new Map(), radii: new Map(), gaps: new Map() };
  const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  // Any CSS color (oklab, oklch, color-mix, named) to sRGB via a 1px canvas.
  const cvs = document.createElement('canvas'); cvs.width = cvs.height = 1;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  const memo = new Map();
  const toRGB = (c) => {
    if (memo.has(c)) return memo.get(c);
    let out = null;
    if (c && c !== 'transparent' && c !== 'rgba(0, 0, 0, 0)') {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000'; ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      out = { r, g, b, a: a / 255 };
    }
    memo.set(c, out);
    return out;
  };
  const hex = (c) => {
    const v = toRGB(c);
    if (!v) return 'none';
    const h = `#${[v.r, v.g, v.b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
    return v.a < 0.99 ? `${h}${Math.round(v.a * 255).toString(16).padStart(2, '0')}` : h;
  };
  const interactive = (el) => el.matches('a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[contenteditable=true]');
  const directText = (el) => { let t = ''; for (const n of el.childNodes) if (n.nodeType === 3) t += n.textContent; return t.replace(/\s+/g, ' ').trim(); };
  let count = 0;
  const walk = (el, depth, parentBg) => {
    if (count >= maxNodes) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.02) return;
    const r = el.getBoundingClientRect();
    const tiny = r.width < 1 || r.height < 1;
    if (tiny && !el.children.length) return;
    const bg = cs.backgroundColor;
    const hasBg = bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent' && bg !== parentBg;
    const border = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none';
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    const shadow = cs.boxShadow !== 'none';
    const text = directText(el);
    const inter = interactive(el);
    const media = el.matches('img,svg,video,canvas,picture');
    const layout = /flex|grid/.test(cs.display) && el.children.length > 1;
    const show = !tiny && (text || inter || media || hasBg || border || shadow || layout || el === root);
    let d = depth;
    if (show) {
      count += 1;
      const role = el.getAttribute('role');
      const parts = [`${'  '.repeat(depth)}${el.tagName.toLowerCase()}${role ? `[${role}]` : ''}`];
      const name = el.getAttribute('aria-label') || (inter ? (el.innerText || el.value || el.getAttribute('placeholder') || '') : text);
      if (name) parts.push(JSON.stringify(name.replace(/\s+/g, ' ').trim().slice(0, 80)));
      if (el.tagName === 'IMG') parts.push(el.hasAttribute('alt') ? `alt=${JSON.stringify(el.alt.slice(0, 40))}` : 'no-alt');
      parts.push(`@${Math.round(r.left)},${Math.round(r.top + scrollY)} ${Math.round(r.width)}×${Math.round(r.height)}`);
      const st = [];
      if (text || inter) {
        st.push(`${cs.fontSize}/${cs.fontWeight}`, hex(cs.color));
        bump(tok.sizes, cs.fontSize);
        bump(tok.fonts, cs.fontFamily.split(',')[0].replace(/["']/g, '').trim());
        bump(tok.colors, hex(cs.color));
      }
      if (hasBg) { st.push(`bg ${hex(bg)}`); bump(tok.bgs, hex(bg)); }
      if (border) st.push(`border ${cs.borderTopWidth} ${hex(cs.borderTopColor)}`);
      if (radius) { st.push(`r${Math.round(radius)}`); bump(tok.radii, `${Math.round(radius)}px`); }
      if (shadow) st.push('shadow');
      const pad = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat);
      if ((hasBg || border || inter) && pad.some(Boolean)) st.push(`pad ${pad.every((p) => p === pad[0]) ? pad[0] : pad.join('/')}`);
      if (layout) {
        const g = cs.gap && cs.gap !== 'normal' ? cs.gap : '';
        st.push(`${cs.display.replace('inline-', '')}${cs.flexDirection === 'column' ? ' col' : ''}${g ? ` gap ${g}` : ''}`);
        if (g) bump(tok.gaps, g);
      }
      if (st.length) parts.push(`| ${st.join(' ')}`);
      lines.push(parts.join(' '));
      d = depth + 1;
    }
    for (const c of el.children) walk(c, d, hasBg ? bg : parentBg);
  };
  walk(root, 0, null);
  const top = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k}×${v}`).join(', ') || '—';
  return [
    `${document.title} — ${location.pathname}${location.search}`,
    `viewport ${innerWidth}×${innerHeight}, page height ${document.documentElement.scrollHeight}`,
    `fonts: ${top(tok.fonts)}`,
    `text sizes: ${top(tok.sizes)}`,
    `text colors: ${top(tok.colors)}`,
    `backgrounds: ${top(tok.bgs)}`,
    `radii: ${top(tok.radii)}`,
    `gaps: ${top(tok.gaps)}`,
    '',
    ...lines,
    count >= maxNodes ? `… stopped at ${maxNodes} nodes; pass a selector to zoom in` : '',
  ].join('\n');
}

// Defects a machine can measure, in any style.
export function CHECK() {
  const issues = [];
  const seen = new Set();
  const short = (el) => {
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && n !== document.body && parts.length < 4) {
      if (n.id) { parts.unshift(`#${CSS.escape(n.id)}`); break; }
      const p = n.parentElement;
      const same = p ? [...p.children].filter((c) => c.tagName === n.tagName) : [];
      parts.unshift(n.tagName.toLowerCase() + (same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''));
      n = p;
    }
    return parts.join(' > ');
  };
  const add = (kind, el, detail) => {
    const s = el ? short(el) : null;
    const key = `${kind}|${s}`;
    if (seen.has(key) || issues.length >= 60) return;
    seen.add(key);
    const text = el ? (el.innerText || el.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    issues.push({ kind, selector: s, ...(text ? { text } : {}), detail });
  };
  // Any CSS color (oklab, oklch, color-mix, named) to sRGB via a 1px canvas.
  const cvs = document.createElement('canvas'); cvs.width = cvs.height = 1;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  const memo = new Map();
  const toRGB = (c) => {
    if (memo.has(c)) return memo.get(c);
    let out = null;
    if (c && c !== 'transparent' && c !== 'rgba(0, 0, 0, 0)') {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000'; ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      out = { r, g, b, a: a / 255 };
    }
    memo.set(c, out);
    return out;
  };
  const parse = (c) => toRGB(c);
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const bgOf = (el) => {
    for (let n = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage !== 'none') return null; // can't judge text over images
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0.95) return c;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const directText = (el) => { for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) return true; return false; };

  const doc = document.documentElement;
  if (doc.scrollWidth > innerWidth + 1) {
    const wide = [...document.body.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(-1)[0];
    add('horizontal-overflow', wide ?? null, `page is ${doc.scrollWidth}px wide in a ${innerWidth}px viewport`);
  }

  const all = [...document.body.querySelectorAll('*')].slice(0, 5000);
  for (const el of all) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    // Visually hidden (sr-only, skip links) is deliberate, not a defect.
    if (r.width <= 2 || r.height <= 2 || /rect\(0|inset\(50%/.test(cs.clip + cs.clipPath)) continue;
    const hasText = directText(el);

    if (hasText && /hidden|clip/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== 'ellipsis') add('clipped-text', el, `${el.scrollWidth}px of text in ${el.clientWidth}px`);
    if (hasText && /hidden|clip/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 2) add('clipped-text', el, `${el.scrollHeight}px tall text in ${el.clientHeight}px`);

    if (hasText && Number(cs.opacity) > 0.1) {
      const fg = parse(cs.color);
      const bg = bgOf(el);
      if (fg && bg) {
        const a = fg.a ?? 1;
        const mix = { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
        const [l1, l2] = [lum(mix), lum(bg)].sort((x, y) => y - x);
        const ratio = (l1 + 0.05) / (l2 + 0.05);
        const size = parseFloat(cs.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
        const min = large ? 3 : 4.5;
        if (ratio < min && !el.closest('[disabled],[aria-disabled=true]')) add('low-contrast', el, `${ratio.toFixed(2)}:1, needs ${min}:1 (${cs.fontSize})`);
      }
    }

    const inter = el.matches('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch]');
    if (inter) {
      const inlineLink = el.tagName === 'A' && cs.display === 'inline' && el.parentElement && /P|LI|SPAN|TD/.test(el.parentElement.tagName);
      if (!inlineLink && (r.width < 24 || r.height < 24)) add('small-target', el, `${Math.round(r.width)}×${Math.round(r.height)}, needs 24×24`);
      if (el.matches('a,button,[role=button],[role=link],[role=tab]')) {
        const name = (el.innerText || '').trim() || el.getAttribute('aria-label') || el.getAttribute('title') || el.querySelector('img[alt]:not([alt=""])')?.alt || (el.getAttribute('aria-labelledby') ? 'x' : '');
        if (!name) add('no-name', el, `${el.tagName.toLowerCase()} has no accessible name`);
      }
      if (el.matches('input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea')) {
        const labelled = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
        if (!labelled) add('no-label', el, 'form field has no label (placeholder is not a label)');
      }
    }
    if (el.tagName === 'IMG' && !el.hasAttribute('alt')) add('img-no-alt', el, 'image has no alt attribute');
  }
  return issues;
}
