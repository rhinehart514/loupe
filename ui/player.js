// Play a flow. Runs the real flow in one frame: a cursor performs each recorded action,
// pages change for real, and states without URLs replay their steps. Transitions are the
// product's own.
import { h, canvas, dropIframe } from './dom.js';
import { state, frameById, srcFor, originFor } from './state.js';
import { toast } from './toast.js';

export let player = null;
let tokens = 0; // unique across players, so a stale run can never drive a newer one

export function flowChain(startId) {
  let head = frameById(startId);
  const seen = new Set();
  for (;;) {
    const inc = state.board.edges.find((e) => e.to === head.id && !seen.has(e.from));
    if (!inc) break;
    seen.add(head.id);
    head = frameById(inc.from);
  }
  const chain = [{ frame: head }];
  const visited = new Set([head.id]);
  for (;;) {
    const cur = chain[chain.length - 1].frame;
    const out = state.board.edges.find((e) => e.from === cur.id && !visited.has(e.to));
    if (!out) break;
    const next = frameById(out.to);
    visited.add(next.id);
    chain.push({ frame: next, edge: out });
  }
  return chain;
}

export function playFlow(id) {
  const f = id && frameById(id);
  if (!f) return toast('Select a frame in a flow to play it');
  const chain = flowChain(id);
  if (chain.length < 2) return toast('This frame has no flow to play yet. Double-click it to use it live; each new screen you reach lands to the right.');
  closePlayer();
  const first = chain[0].frame;
  const iframe = h('iframe', { title: 'Flow player' });
  const caption = h('div', { class: 'pcap' });
  const dots = h('div', { class: 'pdots' }, chain.map(() => h('span')));
  const stage = h('div', { class: 'pstage' }, iframe);
  const playBtn = h('button', { class: 'btn', onclick: () => (player.paused ? resume() : pause()) }, 'Pause');
  const root = h('div', { id: 'player', role: 'dialog', 'aria-label': 'Play flow' },
    h('div', { class: 'ptop' }, h('b', {}, first.group), h('span', { class: 'hint' }, `${chain.length} steps`), h('div', { class: 'btns' },
      h('button', { class: 'btn', onclick: () => start() }, 'Restart'), playBtn, h('button', { class: 'btn', onclick: closePlayer }, 'Close'))),
    stage,
    h('div', { class: 'pbottom' }, dots, caption));
  canvas.append(root);
  const fit = () => {
    const cur = chain[Math.min(player.i, chain.length - 1)].frame;
    const W = canvas.clientWidth - 96;
    const H = canvas.clientHeight - 170;
    const k = Math.min(1, W / cur.width, H / cur.height);
    iframe.style.width = `${cur.width}px`;
    iframe.style.height = `${cur.height}px`;
    stage.style.width = `${cur.width * k}px`;
    stage.style.height = `${cur.height * k}px`;
    iframe.style.transform = `scale(${k})`;
  };
  player = { root, iframe, chain, i: 0, paused: false, waiting: null, fit, token: 0, origin: originFor(first) };
  const setCaption = (txt) => {
    caption.textContent = txt;
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i <= player.i));
  };
  const wait = (types, ms) => new Promise((resolve) => {
    const t = setTimeout(() => { if (player) player.waiting = null; resolve(null); }, ms);
    player.waiting = { types, resolve: (m) => { clearTimeout(t); player.waiting = null; resolve(m); } };
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const send = (msg) => iframe.contentWindow?.postMessage({ loupe: true, ...msg }, player.origin);
  player.onMessage = (m) => { if (player.waiting?.types.includes(m.type)) player.waiting.resolve(m); };

  async function loadState(fr) {
    player.origin = originFor(fr);
    iframe.classList.add('fade');
    iframe.src = srcFor(fr);
    await wait(['hello'], 15000);
    if (fr.steps?.length) { send({ type: 'replay', steps: fr.steps }); await wait(['replayed'], 15000); }
    iframe.classList.remove('fade');
  }
  async function run(token) {
    player.i = 0;
    fit();
    setCaption(`1/${chain.length} · ${first.name}`);
    await loadState(first);
    for (let i = 1; i < chain.length; i += 1) {
      if (token !== player?.token) return;
      while (player?.paused) await sleep(150);
      await sleep(900);
      if (token !== player?.token) return;
      const { frame, edge } = chain[i];
      player.i = i;
      setCaption(`${i + 1}/${chain.length} · ${edge.label ? `${edge.label} → ` : ''}${frame.name}`);
      if (edge.action?.length) {
        send({ type: 'perform', steps: edge.action });
        await wait(['performed', 'hello'], 15000);
        await sleep(400);
      } else {
        fit();
        await loadState(frame);
      }
      fit();
    }
    if (token === player?.token) setCaption(`Done · ${chain.length} steps`);
  }
  function start() { player.token = ++tokens; player.paused = false; playBtn.textContent = 'Pause'; run(player.token); }
  function pause() { player.paused = true; playBtn.textContent = 'Play'; }
  function resume() { player.paused = false; playBtn.textContent = 'Pause'; }
  start();
}

export function closePlayer() {
  if (!player) return;
  player.token = ++tokens;
  const { root, iframe } = player;
  if (document.activeElement === iframe) {
    dropIframe(iframe); // focus to the canvas first, then the frame goes
    root.style.display = 'none';
    setTimeout(() => root.remove(), 200);
  } else root.remove();
  player = null;
}
