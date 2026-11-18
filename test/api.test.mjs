// The HTTP API and event stream against a real demo app and Loupe on free ports.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { stack } from './harness.mjs';

let s;
let api;
before(async () => { s = await stack(); api = s.loupe.api; });
after(async () => { await s?.close(); });

const human = (method, path, body) => fetch(s.loupe.url + path, {
  method, headers: { 'content-type': 'application/json', 'x-loupe-actor': 'human' }, body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => { const out = await r.json(); if (!r.ok) throw new Error(out.error); return out; });

// Read the SSE stream as parsed events.
async function events(url, onEvent) {
  const ctrl = new AbortController();
  const res = await fetch(`${url}/events`, { signal: ctrl.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const type = chunk.match(/^event: (.+)$/m)?.[1] ?? 'message';
          const data = chunk.match(/^data: (.+)$/m)?.[1];
          if (data) onEvent(type, JSON.parse(data));
        }
      }
    } catch { /* aborted */ }
  })();
  return () => ctrl.abort();
}

const waitFor = async (fn, ms = 5000) => {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
};

test('the stream sends a snapshot, then ops with consecutive versions', async () => {
  const seen = [];
  const stop = await events(s.loupe.url, (type, data) => seen.push({ type, data }));
  const snap = await waitFor(() => seen.find((e) => e.type === 'snapshot'));
  assert.ok(Array.isArray(snap.data.board.frames));
  assert.equal(typeof snap.data.version, 'number');
  const { frames: [f] } = await api('POST', '/api/frames', { path: '/', name: 'Stream' });
  await api('PATCH', `/api/items/${f.id}`, { name: 'Stream 2' });
  const ops = await waitFor(() => { const o = seen.filter((e) => e.type === 'ops'); return o.length >= 2 && o; });
  assert.equal(ops[0].data.from, snap.data.version);
  assert.equal(ops[1].data.from, ops[0].data.version);
  assert.deepEqual(ops[0].data.ops.map((o) => [o.op, o.kind]), [['add', 'frames']]);
  assert.deepEqual(ops[1].data.ops, [{ op: 'update', kind: 'frames', id: f.id, patch: { name: 'Stream 2' } }]);
  assert.ok(!seen.some((e) => e.type === 'message'), 'no whole-board broadcasts');
  stop();
});

test('human edits undo and redo; agent edits are not in the history', async () => {
  const { frames: [f] } = await human('POST', '/api/frames', { path: '/profile', name: 'Undo me', x: 0, y: 4000 });
  await human('PATCH', `/api/items/${f.id}`, { x: 320 });
  await api('PATCH', `/api/items/${f.id}`, { note: 'from an agent' });
  assert.equal((await api('GET', '/api/history')).undo, 'Edit');
  await api('POST', '/api/undo');
  let b = (await api('GET', '/api/board')).board;
  assert.equal(b.frames.find((x) => x.id === f.id).x, 0);
  assert.equal(b.frames.find((x) => x.id === f.id).note, 'from an agent');
  await api('POST', '/api/redo');
  b = (await api('GET', '/api/board')).board;
  assert.equal(b.frames.find((x) => x.id === f.id).x, 320);
});

test('a batch is one undo step', async () => {
  const { frames } = await api('POST', '/api/frames', { frames: [{ path: '/', name: 'B1', x: 0, y: 8000 }, { path: '/', name: 'B2', x: 2000, y: 8000 }] });
  await human('POST', '/api/batch', { label: 'Move 2', ops: frames.map((f) => ({ op: 'update', id: f.id, patch: { y: 9000 } })) });
  await human('POST', '/api/batch', { label: 'Delete 2', ops: frames.map((f) => ({ op: 'remove', id: f.id })) });
  let b = (await api('GET', '/api/board')).board;
  assert.equal(b.frames.filter((x) => x.name.startsWith('B')).length, 0);
  await api('POST', '/api/undo');
  b = (await api('GET', '/api/board')).board;
  assert.deepEqual(b.frames.filter((x) => /^B\d$/.test(x.name)).map((x) => x.y), [9000, 9000]);
  await api('POST', '/api/undo');
  b = (await api('GET', '/api/board')).board;
  assert.deepEqual(b.frames.filter((x) => /^B\d$/.test(x.name)).map((x) => x.y), [8000, 8000]);
});

// Width of a JPEG from its SOF marker.
function jpegWidth(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return buf.readUInt16BE(i + 7);
    i += 2 + len;
  }
  return null;
}

test('stills come in 320, 960 and full width', async () => {
  const { frames: [f] } = await api('POST', '/api/frames', { path: '/projects', name: 'Still', viewport: 'desktop' });
  const full = await api('GET', `/api/snap/${f.id}`);
  assert.equal(jpegWidth(full), 1440);
  const small = await api('GET', `/api/snap/${f.id}?w=320`);
  const mid = await api('GET', `/api/snap/${f.id}?w=900`);
  assert.equal(jpegWidth(small), 320);
  assert.equal(jpegWidth(mid), 960);
  assert.ok(small.length < full.length / 4, `320px still is small (${small.length} vs ${full.length} bytes)`);
  const { frames: [m] } = await api('POST', '/api/frames', { path: '/profile', name: 'Mobile still', viewport: 'mobile' });
  assert.equal(jpegWidth(await api('GET', `/api/snap/${m.id}?w=960`)), 390, 'never upscales: a 390px frame serves full');
  assert.equal(jpegWidth(await api('GET', `/api/snap/${m.id}?w=300`)), 320);
});

test('unknown routes 404 and bad input 400', async () => {
  await assert.rejects(api('GET', '/api/nope'), /No route/);
  await assert.rejects(api('PATCH', '/api/items/fr_missing', { x: 1 }), /No item/);
});
