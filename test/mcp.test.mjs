// Drives the MCP server over stdio like an agent would, against a real Loupe.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { stack } from './harness.mjs';

let s;
let client;
let prof;
let comment;
const t = (r) => r.content[0].text ?? `[${r.content[0].type} ${r.content[0].data?.length} b64 chars]`;
const callTool = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  assert.ok(!r.isError, `${name} failed: ${r.content?.[0]?.text}`);
  return r;
};

before(async () => {
  s = await stack();
  const { frames } = await s.loupe.api('POST', '/api/frames', { frames: [
    { name: 'Home', path: '/', group: 'Home' },
    { name: 'Profile', path: '/profile', group: 'Profile', viewport: 'mobile' },
  ] });
  prof = frames[1];
  comment = await s.loupe.api('POST', '/api/comments', { frameId: prof.id, path: '/profile', selector: 'main#m > h1', element: { tag: 'h1', text: 'Profile' }, text: 'Empty profile needs a first action, not "Nothing here yet."' });
  client = new Client({ name: 'test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['bin/loupe-mcp.mjs'], env: { ...process.env, LOUPE_URL: s.loupe.url } }));
});
after(async () => { await client?.close(); await s?.close(); });

test('lists every tool', async () => {
  const names = (await client.listTools()).tools.map((x) => x.name);
  for (const n of ['loupe_board', 'loupe_add_frames', 'loupe_update', 'loupe_remove', 'loupe_link', 'loupe_comments', 'loupe_reply', 'loupe_add_refs', 'loupe_add_target', 'loupe_add_frame_note', 'loupe_view_image', 'loupe_inspect', 'loupe_check', 'loupe_act', 'loupe_screenshot', 'loupe_source', 'loupe_edit_source', 'loupe_tokens', 'loupe_set_token', 'loupe_variations', 'loupe_use_variation', 'loupe_discard_variations', 'loupe_draw']) {
    assert.ok(names.includes(n), `missing ${n}`);
  }
});

test('board groups frames into flows', async () => {
  const board = JSON.parse(t(await callTool('loupe_board')));
  const flow = board.flows.find((f) => f.flow === 'Profile');
  assert.equal(flow.frames[0].id, prof.id);
  assert.equal(flow.frames[0].openComments, 1);
});

test('reads, replies to and resolves a comment', async () => {
  const cm = JSON.parse(t(await callTool('loupe_comments')));
  assert.equal(cm[0].id, comment.id);
  assert.equal(cm[0].selector, 'main#m > h1');
  assert.match(cm[0].text, /first action/);
  const r = JSON.parse(t(await callTool('loupe_reply', { id: comment.id, text: 'Added a "Add your first project" action under the heading.', resolve: true })));
  assert.equal(r.status, 'resolved');
  assert.equal(r.replies.at(-1).author, 'agent');
  assert.equal(JSON.parse(t(await callTool('loupe_comments'))).length, 0, 'no open comments left');
});

test('adds a variant frame in a lane under its anchor', async () => {
  const added = JSON.parse(t(await callTool('loupe_add_frames', { frames: [{ name: 'Profile — empty (variant)', path: '/profile?v=b', near: prof.id, viewport: 'mobile' }] })));
  const v = added.frames[0];
  assert.equal(v.x, prof.x);
  assert.ok(v.y > prof.y + prof.height, 'below the anchor');
  assert.match(v.lane, new RegExp(prof.id));
});

test('screenshots a frame, then puts the image on the canvas as a reference', async () => {
  const shot = await callTool('loupe_screenshot', { id: prof.id });
  assert.equal(shot.content[0].type, 'image');
  assert.ok(shot.content[0].data.length > 1000);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'loupe-mcp-')), 'shot.png');
  fs.writeFileSync(file, Buffer.from(shot.content[0].data, 'base64'));
  const out = JSON.parse(t(await callTool('loupe_add_refs', { refs: [{ path: file, caption: 'Reference — empty state', source: 'Mobbin', near: prof.id, width: 600 }] })));
  assert.equal(out.refs.length, 1);
  assert.equal(out.refs[0].caption, 'Reference — empty state');
  assert.ok(!out.failed);
});

test('finds the source line of an element (read-only: the root here is the real demo)', async () => {
  const r = JSON.parse(t(await callTool('loupe_source', { id: prof.id, selector: 'h1' })));
  assert.equal(r.element.text, 'Profile');
  assert.equal(r.candidates[0].file, 'server.mjs');
  assert.match(r.candidates[0].snippet, /<h1>Profile<\/h1>/);
});

test('agents pin a note to an element, and can resolve and reopen it', async () => {
  const c = JSON.parse(t(await callTool('loupe_add_frame_note', { frameId: prof.id, selector: 'h1', text: 'Heading reads as a label, not a title.' })));
  assert.equal(c.element.tag, 'h1');
  assert.equal(c.selector, 'h1');
  assert.equal(c.status, 'open');
  assert.equal(JSON.parse(t(await callTool('loupe_reply', { id: c.id, text: 'Bumped to 32px.', resolve: true }))).status, 'resolved');
  const back = JSON.parse(t(await callTool('loupe_reply', { id: c.id, text: 'Still small on mobile.', reopen: true })));
  assert.equal(back.status, 'open');
  assert.equal(back.replies.length, 2);
  await assert.rejects(callTool('loupe_add_frame_note', { frameId: prof.id, selector: '.nope', text: 'x' }), /No element matches \.nope/);
});

test('inspect, check and act see the live page', async () => {
  const outline = t(await callTool('loupe_inspect', { id: prof.id }));
  assert.match(outline, /Profile/);
  await callTool('loupe_check', { id: prof.id });
  const r = await callTool('loupe_act', { id: prof.id, steps: [{ do: 'click', selector: 'a[href="/projects"]', label: 'Open projects' }], capture: { name: 'Projects via nav' } });
  const info = JSON.parse(r.content[0].text);
  assert.equal(info.path, '/projects');
  assert.equal(info.captured.name, 'Projects via nav');
  assert.equal(r.content[1].type, 'image');
});

test('removes items', async () => {
  const board = JSON.parse(t(await callTool('loupe_board')));
  const id = board.refs[0].id;
  assert.deepEqual(JSON.parse(t(await callTool('loupe_remove', { ids: [id] }))).removed, [id]);
});
