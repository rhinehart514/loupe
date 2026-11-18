// MCP server: a thin client over the running Loupe server's API, so agents and the canvas
// edit the same board and every agent change shows up live on screen.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE = process.env.LOUPE_URL ?? 'http://localhost:4400';

async function call(method, path, body) {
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

const text = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const wrap = (fn) => async (args) => {
  try { return await fn(args); } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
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

server.registerTool('loupe_board', {
  title: 'Read the board',
  description: 'Frames (with path, target, size, flow), edges, open comments and references currently on the canvas, plus the dev-server targets.',
  inputSchema: {},
}, wrap(async () => {
  const { board, targets, project } = await call('GET', '/api/board');
  const open = board.comments.filter((c) => c.status === 'open');
  return text({
    project,
    targets,
    flows: [...new Set(board.frames.map((f) => f.group))].map((g) => ({
      flow: g,
      frames: board.frames.filter((f) => f.group === g).sort((a, b) => a.y - b.y || a.x - b.x)
        .map(({ id, name, path, target, width, height, note }) => ({ id, name, path, target, size: `${width}x${height}`, note, openComments: open.filter((c) => c.frameId === id).length })),
    })),
    edges: board.edges.map(({ id, from, to, label }) => ({ id, from, to, label })),
    refs: board.refs.map(({ id, caption, source, group }) => ({ id, caption, source, flow: group })),
    openComments: open.length,
  });
}));

const frameShape = z.object({
  name: z.string().optional().describe('Human name of the state, e.g. "Profile — empty, first visit"'),
  path: z.string().describe('Route plus query on the target, e.g. "/profile?fixture=empty"'),
  group: z.string().optional().describe('Flow / surface this frame belongs to; frames in a flow share a row'),
  target: z.string().optional().describe('Target name (default "main"); add worktrees with loupe_add_target'),
  viewport: z.enum(['desktop', 'laptop', 'tablet', 'mobile']).optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  after: z.string().optional().describe('Place right of this frame id and link to it. "#0" refers to the first frame in this same call'),
  via: z.string().optional().describe('Label for the edge from `after`: the action, e.g. "Click Add project"'),
  near: z.string().optional().describe('Place in a lane under this frame id (variants)'),
  note: z.string().optional().describe('When this state happens / what it is for'),
  steps: z.array(z.record(z.string(), z.any())).optional().describe('Replayed after load to reach a state with no URL; same format as loupe_act steps'),
});

const stepShape = z.object({
  do: z.enum(['click', 'type', 'press', 'hover', 'scroll', 'wait', 'goto']),
  selector: z.string().optional().describe('CSS selector (Playwright selectors like text=Save also work)'),
  text: z.string().optional().describe('For type'),
  key: z.string().optional().describe('For press, e.g. Enter, Escape'),
  y: z.number().optional().describe('For scroll without selector'),
  ms: z.number().optional().describe('For wait (max 5000)'),
  path: z.string().optional().describe('For goto'),
  label: z.string().optional().describe('Human words for this step, shown on the flow edge, e.g. "Open filters"'),
});

server.registerTool('loupe_add_frames', {
  title: 'Add frames',
  description: 'Add live frames of the running app. Lay out a flow by chaining `after` + `via`. Each frame is a real route/state, so prefer fixture or query-param routes that force a specific state (empty, loading, error, heavy data).',
  inputSchema: { frames: z.array(frameShape).min(1) },
}, wrap(async ({ frames }) => text(await call('POST', '/api/frames', { frames }))));

server.registerTool('loupe_update', {
  title: 'Update an item',
  description: 'Patch any frame, edge, comment or reference by id (e.g. {path}, {name}, {group}, {x,y}, {width,height}, {label}, {target}).',
  inputSchema: { id: z.string(), patch: z.record(z.string(), z.any()) },
}, wrap(async ({ id, patch }) => text(await call('PATCH', `/api/items/${id}`, patch))));

server.registerTool('loupe_remove', {
  title: 'Remove items',
  description: 'Remove frames, edges, comments or references by id.',
  inputSchema: { ids: z.array(z.string()).min(1) },
}, wrap(async ({ ids }) => {
  for (const id of ids) await call('DELETE', `/api/items/${id}`);
  return text({ removed: ids });
}));

server.registerTool('loupe_link', {
  title: 'Connect two frames',
  description: 'Draw a flow edge from one frame to another, labelled with the action that moves between them.',
  inputSchema: { from: z.string(), to: z.string(), label: z.string().optional(), action: z.array(stepShape).optional().describe('Steps that move from `from` to `to`, so the flow can be played') },
}, wrap(async (a) => text(await call('POST', '/api/edges', a))));

server.registerTool('loupe_comments', {
  title: 'Read comments',
  description: 'Notes the human pinned to exact elements in frames. Each has the frame path, a CSS selector, the element tag/text/classes and rect. Fix the code, then reply with what changed and resolve.',
  inputSchema: { status: z.enum(['open', 'resolved', 'all']).optional() },
}, wrap(async ({ status = 'open' }) => {
  const { board } = await call('GET', '/api/board');
  const frames = Object.fromEntries(board.frames.map((f) => [f.id, f]));
  return text(board.comments.filter((c) => status === 'all' || c.status === status).map((c) => ({
    id: c.id,
    status: c.status,
    text: c.text,
    frame: frames[c.frameId] ? { id: c.frameId, name: frames[c.frameId].name, flow: frames[c.frameId].group, target: frames[c.frameId].target } : null,
    path: c.path,
    selector: c.selector,
    element: c.element,
    replies: c.replies,
  })));
}));

server.registerTool('loupe_reply', {
  title: 'Reply to a comment',
  description: 'Reply on a comment thread; set resolve=true once the change is in the code and visible in the frame.',
  inputSchema: { id: z.string(), text: z.string().optional(), resolve: z.boolean().optional() },
}, wrap(async ({ id, text: t, resolve }) => text(await call('POST', `/api/comments/${id}/reply`, { text: t, resolve, author: 'agent' }))));

server.registerTool('loupe_add_refs', {
  title: 'Add references',
  description: 'Put reference images on the canvas, e.g. Mobbin screens (from the mobbin MCP: search_flows / search_screens) or 21st.dev component previews. Images are copied into .loupe/refs. Use `near` with a frame id to lay a reference row under the flow it informs, in step order.',
  inputSchema: {
    refs: z.array(z.object({
      url: z.string().optional().describe('Image URL'),
      path: z.string().optional().describe('Local image file'),
      caption: z.string().optional().describe('e.g. "Linear — create issue, step 2"'),
      source: z.string().optional().describe('e.g. "Mobbin", "21st.dev"'),
      sourceUrl: z.string().optional(),
      near: z.string().optional().describe('Frame id to sit under (use the first frame of a flow for flow references)'),
      row: z.string().optional().describe('Lane under `near`, e.g. the app name. Each row is one line of references in step order'),
      step: z.number().int().optional().describe('Position in the reference flow'),
      component: z.object({ id: z.number(), name: z.string().optional(), install: z.string().optional() }).optional().describe('21st.dev component metadata, so the canvas can offer "Use this"'),
      group: z.string().optional(),
      width: z.number().int().optional().describe('Display width on the canvas; height follows the image'),
    })).min(1),
  },
}, wrap(async ({ refs }) => text(await call('POST', '/api/refs', { refs }))));

server.registerTool('loupe_add_target', {
  title: 'Add a target',
  description: 'Register another running dev server (e.g. a git worktree with a variant) so frames can point at it with target=<name>.',
  inputSchema: { name: z.string(), url: z.string() },
}, wrap(async (a) => text(await call('POST', '/api/targets', a))));

server.registerTool('loupe_add_frame_note', {
  title: 'Leave a note on a frame',
  description: 'Pin an agent note to a frame (optionally at a point), e.g. findings from a review. Shows as a dark pin on the canvas.',
  inputSchema: { frameId: z.string(), text: z.string(), dx: z.number().optional(), dy: z.number().optional() },
}, wrap(async (a) => text(await call('POST', '/api/comments', { ...a, author: 'agent' }))));

server.registerTool('loupe_view_image', {
  title: 'Look at an image',
  description: 'Fetch an image by URL (e.g. a 21st.dev previewUrl) and return it so you can judge it visually before choosing. Up to 6 per call.',
  inputSchema: { urls: z.array(z.string()).min(1).max(6) },
}, wrap(async ({ urls }) => {
  const content = [];
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = (res.headers.get('content-type') ?? 'image/png').split(';')[0];
      if (!type.startsWith('image/')) throw new Error(`not an image (${type})`);
      content.push({ type: 'text', text: url }, { type: 'image', data: Buffer.from(await res.arrayBuffer()).toString('base64'), mimeType: type });
    } catch (e) {
      content.push({ type: 'text', text: `${url}: ${e.message}` });
    }
  }
  return { content };
}));

server.registerTool('loupe_inspect', {
  title: 'Inspect a frame',
  description: 'Text outline of a frame as rendered: element tree with names, positions, sizes, font size/weight, colors, backgrounds, borders, radii, padding, flex/grid and gaps, headed by a token fingerprint (fonts, sizes, colors, radii, gaps in use). Fast (warm page). Pass a selector to zoom into one region.',
  inputSchema: { id: z.string(), selector: z.string().optional(), maxNodes: z.number().int().optional() },
}, wrap(async ({ id, selector, maxNodes }) => {
  const q = new URLSearchParams({ ...(selector ? { selector } : {}), ...(maxNodes ? { max: String(maxNodes) } : {}) });
  return text((await call('GET', `/api/inspect/${id}?${q}`)).outline);
}));

server.registerTool('loupe_check', {
  title: 'Check a frame for defects',
  description: 'Measurable defects in any style: low contrast (with ratio), clipped text, horizontal overflow, targets under 24px, buttons/links without names, unlabeled fields, images without alt, console errors. Each has a selector. Empty list means clean.',
  inputSchema: { id: z.string() },
}, wrap(async ({ id }) => {
  const { issues } = await call('GET', `/api/check/${id}`);
  return text(issues.length ? issues : 'No measurable defects.');
}));

server.registerTool('loupe_act', {
  title: 'Act in a frame',
  description: 'Run steps (click, type, press, hover, scroll, wait, goto) against the frame\'s live state in a headless page and get a screenshot of where you end up. With capture, that state becomes a new frame on the canvas (its path plus replayable steps), linked from this frame by an edge that replays the steps, so flows can be played back.',
  inputSchema: {
    id: z.string(),
    steps: z.array(stepShape).min(1),
    capture: z.union([z.boolean(), z.object({
      name: z.string().optional().describe('e.g. "Filters — open"'),
      group: z.string().optional(),
      via: z.string().optional().describe('Edge label; defaults to the last step label'),
      near: z.string().optional().describe('Put it in a lane under this frame instead of to the right'),
      note: z.string().optional(),
    })]).optional(),
  },
}, wrap(async ({ id, steps, capture }) => {
  const r = await call('POST', `/api/act/${id}`, { steps, capture });
  return {
    content: [
      { type: 'text', text: JSON.stringify({ path: r.path, navigated: r.navigated, log: r.log, errors: r.errors, captured: r.frame ? { id: r.frame.id, name: r.frame.name, path: r.frame.path, steps: r.frame.steps ?? [] } : null }, null, 2) },
      { type: 'image', data: r.png, mimeType: 'image/png' },
    ],
  };
}));

server.registerTool('loupe_screenshot', {
  title: 'Screenshot a frame',
  description: 'Render a frame exactly as it appears (real app, its viewport, 2x). Use it to look at your work before handing back.',
  inputSchema: { id: z.string(), fullPage: z.boolean().optional() },
}, wrap(async ({ id, fullPage }) => {
  const png = await call('GET', `/api/shot/${id}${fullPage ? '?full=1' : ''}`);
  return { content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }] };
}));

await server.connect(new StdioServerTransport());
