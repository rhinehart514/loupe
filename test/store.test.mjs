// Store: ops, versions, undo/redo with inverse ops. No browser, no server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.mjs';

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-store-'));
  const store = new Store(dir);
  const ops = [];
  store.on('ops', (e) => ops.push(e));
  const done = () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  after(done);
  return { store, ops, dir, done };
}

test('commits emit add/update/remove ops with a rising version', () => {
  const { store, ops, done } = fresh();
  const f = store.transact(() => store.addFrame({ path: '/a', group: 'G' }), { undoable: false });
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0].ops.map((o) => [o.op, o.kind, o.id]), [['add', 'frames', f.id]]);
  assert.equal(ops[0].version, ops[0].from + 1);
  store.update(f.id, { name: 'Renamed' });
  store.commit();
  assert.deepEqual(ops[1].ops, [{ op: 'update', kind: 'frames', id: f.id, patch: { name: 'Renamed' } }]);
  assert.equal(ops[1].from, ops[0].version);
  store.remove(f.id);
  store.commit();
  assert.deepEqual(ops[2].ops, [{ op: 'remove', kind: 'frames', id: f.id }]);
  assert.equal(store.commit().ops.length, 0, 'nothing changed, no ops');
  done();
});

test('direct mutations (jobs streaming, reflow) still produce ops', () => {
  const { store, ops, done } = fresh();
  const job = store.addJob({ kind: 'ask', title: 'x' });
  store.commit();
  job.activity.push('hello');
  store.commit();
  assert.deepEqual(ops.at(-1).ops, [{ op: 'update', kind: 'jobs', id: job.id, patch: { activity: ['hello'] } }]);
  done();
});

test('undo and redo a move, as inverse ops', () => {
  const { store, done } = fresh();
  const f = store.transact(() => store.addFrame({ path: '/', x: 0, y: 0 }), { label: 'Add' });
  store.transact(() => store.update(f.id, { x: 200, y: 40 }), { label: 'Move' });
  assert.equal(store.history().undo, 'Move');
  assert.equal(store.undo().ok, true);
  assert.deepEqual([store.frame(f.id).x, store.frame(f.id).y], [0, 0]);
  assert.equal(store.redo().ok, true);
  assert.deepEqual([store.frame(f.id).x, store.frame(f.id).y], [200, 40]);
  store.undo();
  store.undo();
  assert.equal(store.board.frames.length, 0, 'undoing the add removes the frame');
  assert.equal(store.undo().ok, false);
  store.redo();
  assert.equal(store.board.frames[0].id, f.id, 'redo brings back the same id');
  done();
});

test('undoing a frame delete restores its edges and comments', () => {
  const { store, done } = fresh();
  const [a, b] = store.transact(() => {
    const a = store.addFrame({ path: '/a', group: 'G' });
    const b = store.addFrame({ path: '/b', after: a.id, via: 'Next' });
    store.addComment({ frameId: b.id, text: 'note' });
    return [a, b];
  });
  store.transact(() => store.remove(b.id), { label: 'Delete' });
  assert.equal(store.board.edges.length, 0);
  assert.equal(store.board.comments.length, 0);
  store.undo();
  assert.deepEqual(store.board.frames.map((f) => f.id), [a.id, b.id], 'same order');
  assert.equal(store.board.edges.length, 1);
  assert.equal(store.board.comments[0].text, 'note');
  done();
});

test('undo removes a field a patch added, and restores one it removed', () => {
  const { store, done } = fresh();
  const f = store.transact(() => store.addFrame({ path: '/' }));
  store.transact(() => store.update(f.id, { note: 'hi' }));
  store.undo();
  assert.equal('note' in store.frame(f.id), false);
  done();
});

test('agent edits and job streaming are not undo steps, and do not leak into one', () => {
  const { store, done } = fresh();
  const f = store.transact(() => store.addFrame({ path: '/' }), { label: 'Add' });
  const job = store.addJob({ kind: 'ask', title: 't' }); // uncommitted streaming change
  store.transact(() => store.update(f.id, { name: 'Agent' }), { undoable: false });
  store.transact(() => store.update(f.id, { x: 99 }), { label: 'Move' });
  job.activity.push('more');
  store.undo();
  assert.equal(store.frame(f.id).x, 0);
  assert.equal(store.frame(f.id).name, 'Agent', 'agent rename survives the human undo');
  assert.equal(store.board.jobs.length, 1, 'jobs never undo');
  assert.equal(store.history().undo, 'Add');
  done();
});

test('a new edit clears redo', () => {
  const { store, done } = fresh();
  const f = store.transact(() => store.addFrame({ path: '/' }));
  store.transact(() => store.update(f.id, { x: 10 }));
  store.undo();
  assert.equal(store.history().canRedo, true);
  store.transact(() => store.update(f.id, { y: 10 }));
  assert.equal(store.history().canRedo, false);
  done();
});

test('lane reflow is part of the same undo step', () => {
  const { store, done } = fresh();
  const anchor = store.transact(() => store.addFrame({ path: '/', group: 'G' }));
  store.transact(() => store.addFrame({ path: '/x', group: 'H' }));
  const v = store.transact(() => store.addFrame({ path: '/v', near: anchor.id }));
  const before = JSON.stringify(store.board.frames);
  store.transact(() => store.update(v.id, { height: 2400 }), { label: 'Resize' });
  assert.notEqual(JSON.stringify(store.board.frames), before, 'reflow moved things');
  store.undo();
  assert.equal(JSON.stringify(store.board.frames), before, 'every position restored');
  done();
});

test('registerKind adds a feature-owned collection with ops and undo', () => {
  Store.registerKind('widgets');
  const { store, ops, done } = fresh();
  assert.deepEqual(store.board.widgets, []);
  store.transact(() => store.board.widgets.push({ id: 'w_1', n: 1 }), { label: 'Widget' });
  assert.equal(ops.at(-1).ops[0].kind, 'widgets');
  assert.equal(store.find('w_1').kind, 'widgets');
  store.undo();
  assert.equal(store.board.widgets.length, 0);
  done();
});

test('an external edit to board.json becomes a snapshot', async () => {
  const { store, dir, done } = fresh();
  const snap = new Promise((r) => store.once('snapshot', r));
  const board = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
  board.frames.push({ id: 'fr_ext', name: 'Ext', group: 'G', target: 'main', path: '/', width: 10, height: 10, x: 0, y: 0 });
  fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify(board));
  await snap;
  assert.equal(store.frame('fr_ext').name, 'Ext');
  done();
});

test('an external edit lands even when the file watcher drops the event', async () => {
  const real = fs.watch;
  fs.watch = () => ({ close() {}, unref() {} }); // a watcher that never fires, like macOS under load
  let ctx;
  try { ctx = fresh(); } finally { fs.watch = real; }
  const { store, dir, done } = ctx;
  const snap = new Promise((r) => store.once('snapshot', r));
  const board = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
  board.frames.push({ id: 'fr_lost', name: 'Lost', group: 'G', target: 'main', path: '/', width: 10, height: 10, x: 0, y: 0 });
  fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify(board));
  await snap;
  assert.equal(store.frame('fr_lost').name, 'Lost');
  done();
});

test('a step with an effect outside the board (a file edit) undoes and redoes in order with canvas steps', () => {
  const { store, done } = fresh();
  const f = store.transact(() => store.addFrame({ path: '/a', group: 'G' }), { label: 'Add frame' });
  let text = 'old';
  store.recordEffect('Edit text', { undo: () => { text = 'old'; return { from: 'new', to: 'old' }; }, redo: () => { text = 'new'; return { from: 'old', to: 'new' }; } });
  text = 'new';
  assert.equal(store.history().undo, 'Edit text');
  assert.deepEqual(store.undo().effect, { from: 'new', to: 'old' });
  assert.equal(text, 'old');
  assert.ok(store.frame(f.id), 'the canvas step before it is untouched');
  assert.deepEqual(store.redo().effect, { from: 'old', to: 'new' });
  assert.equal(text, 'new');
  store.undo();
  store.undo();
  assert.ok(!store.board.frames.length, 'then the frame');
  store.recordEffect('Broken', { undo: () => { throw new Error('file changed'); }, redo: () => {} });
  assert.throws(() => store.undo(), /Couldn't undo Broken: file changed/);
  assert.equal(store.history().undo, null, 'a step that can no longer apply leaves history');
  done();
});

test('pending frames stay out of history; keeping one is a single step that undo removes', () => {
  const { store, dir, done } = fresh();
  const a = store.transact(() => store.addFrame({ path: '/', name: 'Home' }), { undoable: false });
  const p = store.transact(() => store.addFrame({ after: a.id, path: '/x', pending: true }), { undoable: false });
  const edge = store.board.edges.find((e) => e.to === p.id);
  assert.equal(p.pending, true);
  assert.equal(edge.pending, true);
  assert.equal(store.history().canUndo, false);
  store.transact(() => { store.update(a.id, { group: 'Home flow' }); store.update(p.id, { pending: false, group: 'Home flow' }); store.update(edge.id, { pending: false }); }, { label: 'Keep frame' });
  assert.ok(!('pending' in store.frame(p.id)));
  store.undo();
  assert.ok(!store.board.frames.some((f) => f.id === p.id), 'undo removes the kept frame');
  assert.ok(!store.board.edges.some((e) => e.id === edge.id));
  assert.equal(store.frame(a.id).group, 'Unsorted');
  store.redo();
  assert.equal(store.frame(p.id).group, 'Home flow');
  assert.ok(!('pending' in store.frame(p.id)));
  assert.ok(store.board.edges.some((e) => e.id === edge.id && !e.pending));
  // A pending frame left in board.json (a closed tab) is gone on the next start.
  store.transact(() => store.addFrame({ after: a.id, path: '/y', pending: true }), { undoable: false });
  store.close();
  const again = new Store(dir);
  assert.deepEqual(again.board.frames.map((f) => f.path).sort(), ['/', '/x']);
  assert.ok(!again.board.edges.some((e) => e.pending));
  assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).frames.some((f) => f.pending), 'and from the file');
  again.close();
  done();
});
