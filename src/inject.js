// Injected into every HTML page served through a Loupe target proxy.
// Inert unless the page is a frame on the Loupe canvas. Talks to the canvas over postMessage.
(() => {
  const cfg = window.__LOUPE__;
  if (!cfg || window.parent === window || window.__loupeLoaded) return;
  window.__loupeLoaded = true;

  const UI = cfg.ui;
  const frameId = () => window.name || null;
  let mode = 'idle';
  const send = (msg) => window.parent.postMessage({ loupe: true, frameId: frameId(), ...msg }, UI);
  const here = () => location.pathname + location.search + location.hash;

  // ---------- location ----------
  let lastPath = null;
  const reportLocation = () => {
    const p = here();
    if (p === lastPath) return;
    lastPath = p;
    send({ type: 'location', path: p, title: document.title });
  };
  for (const fn of ['pushState', 'replaceState']) {
    const orig = history[fn];
    history[fn] = function (...args) {
      const r = orig.apply(this, args);
      queueMicrotask(reportLocation);
      return r;
    };
  }
  addEventListener('popstate', reportLocation);
  addEventListener('hashchange', reportLocation);
  // Frameworks sometimes swap the URL without history calls we can see first; poll cheaply.
  setInterval(reportLocation, 400);

  // ---------- describing elements ----------
  const looksGenerated = (s) => /\d{3,}|^[a-z]{1,3}-[a-z0-9]{4,}|^:r|^radix-|^headlessui-/i.test(s);
  function selectorFor(el) {
    if (!(el instanceof Element)) return null;
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement && parts.length < 6) {
      const tag = node.tagName.toLowerCase();
      if (node.id && !looksGenerated(node.id)) { parts.unshift(`#${CSS.escape(node.id)}`); break; }
      const test = node.getAttribute('data-testid') || node.getAttribute('data-test');
      if (test) { parts.unshift(`[data-testid="${CSS.escape(test)}"]`); break; }
      const aria = node.getAttribute('aria-label');
      let part = tag;
      if (aria && aria.length < 60) part += `[aria-label="${aria.replace(/"/g, '\\"')}"]`;
      else {
        const parent = node.parentElement;
        if (parent) {
          const same = [...parent.children].filter((c) => c.tagName === node.tagName);
          if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  function labelFor(el) {
    const target = el.closest('a,button,[role="button"],[role="link"],[role="tab"],[role="menuitem"],input,select,summary,label') || el;
    return clean(target.getAttribute('aria-label') || target.innerText || target.value || target.title || target.alt || target.tagName.toLowerCase()).slice(0, 48);
  }
  function describe(el) {
    const r = el.getBoundingClientRect();
    return {
      selector: selectorFor(el),
      element: {
        tag: el.tagName.toLowerCase(),
        text: clean(el.innerText).slice(0, 140),
        role: el.getAttribute('role'),
        classes: clean(typeof el.className === 'string' ? el.className : '').slice(0, 160),
        rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      },
    };
  }

  // ---------- pick overlay (comment mode) ----------
  let box, tagEl;
  function ensureOverlay() {
    if (box) return;
    box = document.createElement('div');
    tagEl = document.createElement('div');
    const base = 'position:fixed;pointer-events:none;z-index:2147483647;';
    box.style.cssText = base + 'border:1.5px solid #3b82f6;background:rgba(59,130,246,.06);border-radius:2px;transition:all 60ms ease-out;display:none';
    tagEl.style.cssText = base + 'font:500 11px/16px -apple-system,BlinkMacSystemFont,Inter,sans-serif;color:#fff;background:#3b82f6;padding:0 5px;border-radius:3px;display:none;white-space:nowrap';
    document.documentElement.append(box, tagEl);
  }
  function highlight(el) {
    ensureOverlay();
    if (!el) { box.style.display = tagEl.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    tagEl.textContent = `${el.tagName.toLowerCase()}  ${Math.round(r.width)} × ${Math.round(r.height)}`;
    Object.assign(tagEl.style, { display: 'block', left: `${r.left}px`, top: `${Math.max(0, r.top - 20)}px` });
  }

  addEventListener('mousemove', (e) => {
    if (mode !== 'pick') return;
    highlight(document.elementFromPoint(e.clientX, e.clientY));
  }, true);

  const swallow = (e) => {
    if (mode !== 'pick') return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick']) addEventListener(t, swallow, true);

  addEventListener('click', (e) => {
    if (mode === 'pick') {
      swallow(e);
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el) return;
      send({ type: 'pick', path: here(), point: { x: e.clientX, y: e.clientY }, scrollY: scrollY, ...describe(el) });
      return;
    }
    if (mode === 'record') {
      const el = e.target instanceof Element ? e.target : null;
      if (!el) return;
      send({ type: 'action', label: labelFor(el), path: here(), ...describe(el) });
    }
  }, true);

  // ---------- keys and pinch forwarded to the canvas ----------
  addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName));
    const shortcut = /^[vhcrif]$/i.test(e.key) || (e.shiftKey && /^(Digit1|Digit2)$/.test(e.code));
    if (e.key === 'Escape' || (!typing && !e.metaKey && !e.ctrlKey && shortcut)) {
      if (e.key !== 'Escape') e.preventDefault();
      send({ type: 'key', key: e.key, shiftKey: e.shiftKey });
    }
  }, true);
  addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    send({ type: 'wheel', deltaX: e.deltaX, deltaY: e.deltaY, ctrlKey: true, x: e.clientX, y: e.clientY });
  }, { passive: false, capture: true });

  // ---------- commands from the canvas ----------
  addEventListener('message', (e) => {
    if (e.origin !== UI || !e.data?.loupe) return;
    const m = e.data;
    if (m.type === 'mode') {
      mode = m.mode;
      document.documentElement.style.cursor = mode === 'pick' ? 'crosshair' : '';
      if (mode !== 'pick') highlight(null);
    } else if (m.type === 'hello?') {
      lastPath = null;
      reportLocation();
    }
  });

  addEventListener('mouseleave', () => mode === 'pick' && highlight(null));
  send({ type: 'hello', path: here(), title: document.title });
  lastPath = here();
})();
