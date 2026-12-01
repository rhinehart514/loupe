// Injected into every HTML page served through a Loupe target proxy.
// Inert unless the page is a frame on the Loupe canvas. Talks to the canvas over postMessage.
(() => {
  const cfg = window.__LOUPE__;
  if (!cfg) return;

  // ---------- where an element comes from (canvas Edit tool, loupe_source) ----------
  // What a source search needs: the element's own text, classes and stable attributes, and
  // in a React dev build the component chain and the call site of its JSX.
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
  const STACK_SKIP = /node_modules|react-dom|react-server|jsx-dev-runtime|jsx-runtime|next\/dist|<anonymous>|\/_next\/static\/chunks\/(?!app|pages)/;
  function reactInfo(el) {
    let node = el;
    let key;
    while (node && !(key = Object.keys(node).find((k) => k.startsWith('__reactFiber$')))) node = node.parentElement;
    if (!key) return null;
    const fiber = node[key];
    const components = [];
    for (let f = fiber; f && components.length < 8; f = f.return) {
      const t = f.type;
      const name = typeof t === 'function' ? t.displayName || t.name : t?.displayName || t?.render?.displayName || t?.render?.name;
      if (name && /^[A-Z]/.test(name) && !components.includes(name)) components.push(name);
    }
    const sites = [];
    for (let f = fiber; f && sites.length < 4; f = f._debugOwner ?? f.return) {
      const stack = f._debugStack?.stack ?? (typeof f._debugSource === 'object' && f._debugSource ? `at x (${f._debugSource.fileName}:${f._debugSource.lineNumber}:1)` : '');
      for (const line of String(stack).split('\n')) {
        const m = line.match(/\(?((?:webpack-internal|file|https?|\/)[^()\s]*?):(\d+):(\d+)\)?\s*$/);
        if (!m || STACK_SKIP.test(m[1])) continue;
        sites.push({ file: m[1], line: Number(m[2]) });
        break;
      }
    }
    return { components, sites, exact: node === el };
  }
  function sourceInfo(el) {
    if (!(el instanceof Element)) return null;
    const attrs = {};
    for (const a of ['id', 'href', 'src', 'alt', 'placeholder', 'aria-label', 'title', 'name', 'data-testid', 'type', 'role']) {
      const v = el.getAttribute(a);
      if (v && v.length < 200) attrs[a] = v;
    }
    const cs = getComputedStyle(el);
    const pick = ['display', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color', 'background-color', 'padding', 'margin', 'gap', 'border', 'border-radius', 'box-shadow', 'width', 'height', 'flex-direction', 'align-items', 'justify-content'];
    const style = {};
    for (const k of pick) { const v = cs.getPropertyValue(k); if (v && !/^(none|normal|auto|0px|rgba\(0, 0, 0, 0\)|0px none.*)$/.test(v)) style[k] = v; }
    return {
      tag: el.tagName.toLowerCase(),
      text: ownText(el).slice(0, 300),
      classes: (typeof el.getAttribute('class') === 'string' ? el.getAttribute('class') : '').trim().slice(0, 600),
      attrs,
      style,
      react: reactInfo(el),
    };
  }
  // A bad selector throws, so agents see why (page.evaluate passes the error on).
  window.__loupeSource = (sel) => sourceInfo(typeof sel === 'string' ? document.querySelector(sel) : sel);

  if (window.parent === window || window.__loupeLoaded) return;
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

  const picking = () => mode === 'pick' || mode === 'inspect';
  // The element being edited stays outlined while the Edit tool is on.
  let picked = null;
  let pickedBox = null;
  function outlinePicked() {
    if (!pickedBox) {
      pickedBox = document.createElement('div');
      pickedBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #3b82f6;border-radius:2px;display:none';
      document.documentElement.append(pickedBox);
    }
    if (mode !== 'inspect' || !picked?.isConnected) { pickedBox.style.display = 'none'; return; }
    const r = picked.getBoundingClientRect();
    Object.assign(pickedBox.style, { display: 'block', left: `${r.left - 1}px`, top: `${r.top - 1}px`, width: `${r.width + 2}px`, height: `${r.height + 2}px` });
  }
  addEventListener('scroll', () => picked && outlinePicked(), true);
  addEventListener('resize', () => picked && outlinePicked());

  addEventListener('mousemove', (e) => {
    if (!picking()) return;
    highlight(document.elementFromPoint(e.clientX, e.clientY));
  }, true);

  const swallow = (e) => {
    if (!picking()) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick']) addEventListener(t, swallow, true);

  addEventListener('click', (e) => {
    if (picking()) {
      swallow(e);
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el) return;
      if (mode === 'inspect') {
        picked = el;
        outlinePicked();
        send({ type: 'inspect', path: here(), ...describe(el), source: sourceInfo(el) });
        return;
      }
      send({ type: 'pick', path: here(), point: { x: e.clientX, y: e.clientY }, scrollY: scrollY, ...describe(el) });
      return;
    }
    if (mode === 'record') {
      const el = e.target instanceof Element ? e.target : null;
      if (!el || el.matches('input,textarea,select')) return;
      const target = el.closest('a,button,[role="button"],[role="link"],[role="tab"],[role="menuitem"],summary,label') || el;
      const label = labelFor(el);
      send({ type: 'action', label, path: here(), step: { do: 'click', selector: selectorFor(target), label }, ...describe(target) });
    }
  }, true);

  // Typing while recording becomes a type step (debounced per field).
  const typeTimers = new Map();
  addEventListener('input', (e) => {
    if (mode !== 'record') return;
    const el = e.target;
    if (!(el instanceof Element) || !el.matches('input,textarea,[contenteditable]')) return;
    clearTimeout(typeTimers.get(el));
    typeTimers.set(el, setTimeout(() => {
      const name = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || 'field';
      send({ type: 'action', label: `Type in ${name}`, path: here(), step: { do: 'type', selector: selectorFor(el), text: el.value ?? el.textContent, label: `Type in ${name}` } });
    }, 400));
  }, true);

  // ---------- keys and pinch forwarded to the canvas ----------
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      send({ type: 'key', key: 's', mod: true });
      return;
    }
    const t = e.target;
    const typing = t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName));
    // Command palette and find on the canvas, unless you're editing text in the app.
    if ((e.metaKey || e.ctrlKey) && /^[pf]$/i.test(e.key) && !typing) {
      e.preventDefault();
      send({ type: 'key', key: e.key.toLowerCase(), mod: true });
      return;
    }
    // Undo / redo the canvas, unless you're editing text in the app.
    if ((e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key) && !typing) {
      e.preventDefault();
      send({ type: 'key', key: e.key, mod: true, shiftKey: e.shiftKey });
      return;
    }
    const shortcut = /^[vhcrifpe]$/i.test(e.key) || (e.shiftKey && /^(Digit1|Digit2)$/.test(e.code));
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

  // ---------- running steps in the page (replay a state, play a flow) ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function query(sel) {
    if (!sel) return null;
    const m = sel.match(/^text=(.+)$/);
    if (m) {
      const want = m[1].replace(/^["']|["']$/g, '').trim().toLowerCase();
      const cands = [...document.querySelectorAll('a,button,[role],label,summary,h1,h2,h3,li,span,div,p')];
      return cands.find((c) => clean(c.innerText).toLowerCase() === want) || cands.find((c) => clean(c.innerText).toLowerCase().includes(want)) || null;
    }
    try { return document.querySelector(sel); } catch { return null; }
  }
  async function waitFor(sel, ms = 4000) {
    const t0 = Date.now();
    for (;;) {
      const el = query(sel);
      if (el && el.getBoundingClientRect().width > 0) return el;
      if (Date.now() - t0 > ms) return null;
      await sleep(80);
    }
  }
  function setValue(el, text) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus();
    if (el.isContentEditable) el.textContent = text; else if (setter) setter.call(el, text); else el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  let cursor;
  let cursorAt = { x: innerWidth / 2, y: innerHeight * 0.6 };
  function ensureCursor() {
    if (cursor) return;
    cursor = document.createElement('div');
    cursor.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M4 2.5 17.5 9l-6 1.8-2.2 6z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    cursor.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform 520ms cubic-bezier(.3,.7,.2,1);filter:drop-shadow(0 2px 4px rgba(0,0,0,.25))';
    document.documentElement.append(cursor);
    cursor.style.transform = `translate(${cursorAt.x}px,${cursorAt.y}px)`;
  }
  async function moveTo(el) {
    ensureCursor();
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(60);
    const r = el.getBoundingClientRect();
    cursorAt = { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 };
    cursor.style.transform = `translate(${cursorAt.x}px,${cursorAt.y}px)`;
    await sleep(560);
    const ring = document.createElement('div');
    ring.style.cssText = `position:fixed;left:${cursorAt.x - 14}px;top:${cursorAt.y - 14}px;width:28px;height:28px;border-radius:50%;border:2px solid #2f6bff;z-index:2147483646;pointer-events:none;transition:all 380ms ease-out;opacity:.9`;
    document.documentElement.append(ring);
    requestAnimationFrame(() => { ring.style.transform = 'scale(1.8)'; ring.style.opacity = '0'; });
    setTimeout(() => ring.remove(), 420);
  }

  async function runSteps(steps, { visible = false } = {}) {
    for (const s of steps) {
      const el = s.selector ? await waitFor(s.selector) : null;
      if (s.selector && !el) return { ok: false, error: `Not found: ${s.selector}` };
      if (visible && el) await moveTo(el);
      switch (s.do) {
        case 'click': el.click(); break;
        case 'hover': ['pointerover', 'mouseover', 'mouseenter'].forEach((t) => el.dispatchEvent(new MouseEvent(t, { bubbles: t !== 'mouseenter' }))); break;
        case 'type':
          if (visible) { for (let i = 1; i <= (s.text ?? '').length; i += 1) { setValue(el, s.text.slice(0, i)); await sleep(28); } } else setValue(el, s.text ?? '');
          break;
        case 'press': {
          const t = el || document.activeElement || document.body;
          for (const type of ['keydown', 'keyup']) t.dispatchEvent(new KeyboardEvent(type, { key: s.key, bubbles: true }));
          if (s.key === 'Enter' && t.form) t.form.requestSubmit?.();
          break;
        }
        case 'scroll': if (el) el.scrollIntoView({ block: 'center' }); else scrollTo({ top: s.y ?? 0, behavior: visible ? 'smooth' : 'instant' }); break;
        case 'wait': await sleep(Math.min(s.ms ?? 300, 5000)); break;
        case 'goto': location.assign(s.path); return { ok: true, navigating: true };
        default:
      }
      await sleep(visible ? 380 : 120);
    }
    return { ok: true };
  }

  // ---------- commands from the canvas ----------
  addEventListener('message', (e) => {
    if (e.origin !== UI || !e.data?.loupe) return;
    const m = e.data;
    if (m.type === 'mode') {
      mode = m.mode;
      document.documentElement.style.cursor = picking() ? 'crosshair' : '';
      if (!picking()) highlight(null);
      if (mode !== 'inspect') picked = null;
      if (pickedBox) outlinePicked();
    } else if (m.type === 'inspect-again') {
      // After a source edit hot-reloads, find the element again and send fresh info.
      const el = m.selector && document.querySelector(m.selector);
      picked = el || null;
      outlinePicked();
      if (el) send({ type: 'inspect', path: here(), again: true, ...describe(el), source: sourceInfo(el) });
    } else if (m.type === 'hello?') {
      lastPath = null;
      reportLocation();
    } else if (m.type === 'replay' || m.type === 'perform') {
      runSteps(m.steps ?? [], { visible: m.type === 'perform' }).then((r) => send({ type: m.type === 'replay' ? 'replayed' : 'performed', token: m.token, ...r }));
    }
  });

  addEventListener('mouseleave', () => picking() && highlight(null));
  send({ type: 'hello', path: here(), title: document.title });
  lastPath = here();
})();
