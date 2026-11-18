// Drives the MCP server over stdio like an agent would.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const client = new Client({ name: 'test', version: '0' });
await client.connect(new StdioClientTransport({ command: 'node', args: ['bin/loupe-mcp.mjs'] }));
console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '));
const t = (r) => r.content[0].text ?? `[${r.content[0].type} ${r.content[0].data?.length} b64 chars]`;
const board = JSON.parse(t(await client.callTool({ name: 'loupe_board', arguments: {} })));
const prof = board.flows.find((f) => f.flow === 'Profile').frames[0];
console.log('board flows:', board.flows.map((f) => `${f.flow}(${f.frames.length})`).join(' '));
const cm = JSON.parse(t(await client.callTool({ name: 'loupe_comments', arguments: {} })));
console.log('comment for agent:', cm[0].selector, '|', cm[0].text);
console.log(t(await client.callTool({ name: 'loupe_reply', arguments: { id: cm[0].id, text: 'Added a "Add your first project" action under the heading.', resolve: true } })).slice(0, 80));
const added = JSON.parse(t(await client.callTool({ name: 'loupe_add_frames', arguments: { frames: [
  { name: 'Profile — empty (variant)', path: '/profile?v=b', near: prof.id, viewport: 'mobile' },
] } })));
console.log('variant at', added.frames[0].x, added.frames[0].y);
console.log(t(await client.callTool({ name: 'loupe_add_refs', arguments: { refs: [
  { path: process.argv[2], caption: 'Reference — empty state', source: 'Mobbin', near: prof.id, width: 600 },
] } })).slice(0, 120));
console.log('shot:', t(await client.callTool({ name: 'loupe_screenshot', arguments: { id: prof.id } })));
await client.close();
