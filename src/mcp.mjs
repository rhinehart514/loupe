// MCP server: a thin client over the running Loupe server's API, so agents and the canvas
// edit the same board and every agent change shows up live on screen. Tools come from
// feature modules (src/features/*, each with an `mcp(ctx)` hook).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import features from './features/index.mjs';

const BASE = process.env.LOUPE_URL ?? 'http://localhost:4400';

export async function call(method, path, body) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(`Loupe isn't running at ${BASE}. Start it with: loupe --target <dev server url> --root <repo>`);
  }
  if ((res.headers.get('content-type') ?? '').startsWith('image/')) return Buffer.from(await res.arrayBuffer());
  const out = await res.json();
  if (!res.ok) throw new Error(out.error ?? `${method} ${path} failed`);
  return out;
}

export const text = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const wrap = (fn) => async (args) => {
  try { return await fn(args); } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
};

// Shared shapes tools reuse.
const schemas = {
  step: z.object({
    do: z.enum(['click', 'type', 'press', 'hover', 'scroll', 'wait', 'goto']),
    selector: z.string().optional().describe('CSS selector (Playwright selectors like text=Save also work)'),
    text: z.string().optional().describe('For type'),
    key: z.string().optional().describe('For press, e.g. Enter, Escape'),
    y: z.number().optional().describe('For scroll without selector'),
    ms: z.number().optional().describe('For wait (max 5000)'),
    path: z.string().optional().describe('For goto'),
    label: z.string().optional().describe('Human words for this step, shown on the flow edge, e.g. "Open filters"'),
  }),
};

const server = new McpServer({ name: 'loupe', version: '0.1.0' }, {
  instructions: [
    'Loupe is a design canvas whose frames are the live, running product (iframes of the dev server), not drawings.',
    'Flows are groups of frames joined by edges labelled with the action that moves between them.',
    'To design: change the real code; frames hot-reload. Use loupe_screenshot to see a frame exactly as it renders.',
    'Put references from Mobbin or 21st.dev next to the flow they inform with loupe_add_refs (near: a frame id).',
    'Read the human\'s notes with loupe_comments; each is pinned to a DOM selector on a path. Reply and resolve when fixed.',
    'Perceive cheaply first: loupe_inspect gives a text outline (structure, boxes, type, color, token fingerprint) in a few hundred ms from a warm page; loupe_check lists measurable defects; use loupe_screenshot when you need to judge the look.',
    'States that have no URL (open menus, modals, half-filled forms, errors) are frames too: reach them with loupe_act and capture them, so every UI state lives on the canvas and replays live.',
  ].join(' '),
});

const ctx = {
  server,
  z,
  call,
  text,
  schemas,
  base: BASE,
  tool: (name, def, fn) => server.registerTool(name, def, wrap(fn)),
};
for (const f of features) await f.mcp?.(ctx);

await server.connect(new StdioServerTransport());
