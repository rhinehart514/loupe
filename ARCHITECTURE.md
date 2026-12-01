# Architecture

Loupe is one Node process (no build step, vanilla ES modules) plus a canvas page.

```
bin/loupe.mjs ──► src/server.mjs ── UI port: canvas (ui/), JSON API, SSE /events, /inject.js
                     │                └─ src/features/*  routes, MCP tools, board kinds
                     ├─ Store      src/store.mjs   board.json, ops, versions, undo/redo
                     ├─ PagePool   src/pool.mjs    warm headless pages (agents, stills)
                     ├─ Stills     src/stills.mjs  JPEG stills at 320 / 960 / full width
                     ├─ JobRunner  src/jobs.mjs    headless Claude Code agent jobs
                     └─ one proxy per target (127.0.0.1:<port>): your dev server + src/inject.js
bin/loupe-mcp.mjs ──► src/mcp.mjs  stdio MCP server; a thin client of the HTTP API
```

Frames are iframes of the target proxies. The proxy is a different site from the canvas
(`127.0.0.1` vs `localhost`), so Chromium runs frames in their own processes and a heavy app
can't block panning. The injected script talks to the canvas over `postMessage`.

## The board, ops and versions

The board is plain JSON (`<board>/board.json`): `targets` plus one array per kind
(`frames`, `edges`, `comments`, `refs`, `jobs`, and any a feature registers).

`Store.commit()` diffs the board against what it last committed and emits ops:

```js
{ op: 'add',    kind: 'frames', id, value, index }
{ op: 'update', kind: 'frames', id, patch, unset? }   // top-level fields only
{ op: 'remove', kind: 'frames', id }
{ op: 'update', kind: 'board',  id: 'board', patch }  // targets and other board fields
```

Diffing, rather than instrumenting setters, means any mutation path produces correct ops:
direct edits, lane reflow, a job streaming activity. Each commit with ops bumps
`store.version`.

The SSE stream (`GET /events`) sends:

| event      | data                                                         |
| ---------- | ------------------------------------------------------------ |
| `snapshot` | `{ version, project, board, targets, snaps, history }`. Sent on connect, and after an external edit to board.json |
| `ops`      | `{ from, version, ops, history }`. The client applies it only if `from` equals its version; on a gap it refetches `GET /api/board` |
| `targets`  | `{ name: { url, proxy, up } }` when a dev server comes up or goes down |
| `snap`     | `{ id, v }` when a frame's still is regenerated              |

Your own feature events go out through `ctx.sendEvent(type, data)` and in through `registerSSE`.

## Undo and redo

Server-side, as inverse ops. `store.transact(fn, { label, undoable })` commits pending
changes from others first (so a streaming job never lands in your step), runs `fn`, commits,
and records `{ ops, inverse }`. `POST /api/undo` applies the inverse and commits, which
streams to every canvas like any other edit. `POST /api/redo` reapplies the ops.

Only people's edits are undoable. The canvas sends `x-loupe-actor: human` (`api()` in
`ui/state.js` does this by default); MCP and scripts don't, so agent edits stay out of your
history and survive your undo. Jobs never enter history. Patch-level inverses mean undoing
your move doesn't revert an agent's rename of the same frame.

In a route, wrap mutations in `ctx.edit(req, label, fn)`. For many edits as one step, use
`POST /api/batch { ops: [{ op: 'update', id, patch } | { op: 'remove', id }], label }`.

## The canvas

`ui/app.js` only wires modules. Dependencies run one way, top to bottom:

| module | owns |
| --- | --- |
| `dom.js` | `h`, `fill`, icons, constants, the `#canvas` / `#world` / `#overlay` elements |
| `registry.js` | the extension seam (below) |
| `state.js` | `state`, `api()`, the board mirror and id index, `on` / `emit`, applying snapshots and ops, the SSE connection |
| `view.js` | pan, zoom, `animateTo`, `fitTo`, `toWorld` / `toScreen`. Emits `view` on every change and `view:settled` when motion stops |
| `toast.js`, `tools.js`, `selection.js` | toasts; the current tool; selection (a set plus a primary item) |
| `frames.js` | keyed frame and reference elements, iframes, stills, lanes, frame labels |
| `lod.js` | which frames run live (see below) |
| `edges.js` | keyed SVG edges and labels |
| `actions.js` | mutations: `patch`, `batch`, `moveItems`, `nudge`, `removeItems`, `undo`, `redo`, `runJob`, `addFrame`, `addVariant` |
| `comments.js` | pins, the Comments tab, composer and thread popovers |
| `recording.js`, `player.js` | recording flows (including ⌘S state capture); playing them |
| `layers.js`, `comments.js` | left tabs (Layers; Notes: comments and agent runs) |
| `inspector.js` | right panel, built from registered sections |
| `toolbar.js` | bottom toolbar, built from registered items |
| `pointer.js` | wheel, pan, marquee, drag-move, double-click, hover |
| `keys.js` | keyboard |
| `messages.js` | messages from the injected script |
| `features.js` | one import line per feature |

**Rendering is op-driven.** `applyOps` updates the mirror and emits `ops` with a `Changes`
object: `ch.kind('frames')` gives `{ added, updated: Map<id, Set<field>>, removed }`;
`ch.touches(ids, fields?)`, `ch.structural(kind, fields)` and `ch.ids(kind)` help a renderer
bail out early. Each module subscribes and re-renders only its part:
frames re-render one element per changed id; layers rebuild only when names, groups, order or
note counts change, and selection just toggles attributes; the inspector re-renders only when
the selection or the selected item changes; a streaming job touches its own row in the
Agents tab and, when its status changes, the Agent tag on its frame.

Events you can subscribe to with `on(type, fn)`: `snapshot`, `ops`, `select`, `view`,
`view:settled`, `tool`, `live`, `rec`, `locations`, `targets`, `snap`, `history`.

**Level of detail** (`lod.js`). At most `LIVE_MAX` (6) frames are live iframes: on screen,
at least 300 px wide (200 with the comment or interact tool), nearest the center first, and
always the selected, live or recording frame. LOD never runs while the view moves
(`interacting()`), unmounts immediately, and mounts one frame every 130 ms. Everything else
is a still: `/api/snap/:id?v=&k=&w=320|960` picks the smallest size at least as wide as the
frame on screen (in device pixels), switched only when the view settles, and swapped in only
after it decodes.

## The extension seam

A feature is two files and two lines. Nothing else in core needs to change.

### Server: `src/features/<name>.mjs`, registered in `src/features/index.mjs`

```js
export default {
  name: 'stars',
  kinds: { stars: { undoable: true } },   // optional: new board collections (Store.registerKind)
  server(ctx) { /* routes, hooks; may return an async dispose() */ },
  mcp(ctx) { /* MCP tools */ },
};
```

`server(ctx)` gets:

| | |
| --- | --- |
| `route(method, '/api/x/:id', fn)` | `fn({ params, body, url, req, res })` returns JSON, or `{ __raw: buffer, type, cache? }` |
| `edit(req, label, fn)` | run a mutation as one commit; an undo step when a person made it |
| `store` | `board`, `frame(id)`, `find(id)`, `addFrame`, `addRef`, `addComment`, `link`, `update`, `remove`, `commit()`, `transact()`, `applyOps()` |
| `pool` | warm pages: `page`, `screenshot`, `inspect`, `check`, `act`, `downscale`, `pixelDiff`, `health` (is the page broken right now) |
| `stills` | `refresh(frame)`, `seed(frame, png)`, `forget(id)`; push to `onShot` (`(frame, still, before) => {}` after each new still) and `onCodeChange` to react to them |
| `jobs`, `runtime`, `root`, `project`, `uiOrigin` | the job runner, targets (`name -> { url, proxyUrl, up }`), repo root |
| `frameUrl(frame)`, `onFrameUrl((frame, url, target) => url)` | where headless pages load a frame; rewrite it (per-frame origins, drafts) |
| `onApi(({ req, url }) => {})` | sees every `/api/` request before it's routed (e.g. which edits the canvas made) |
| `proxy.onRequest((req, res, { target }) => handled)` | see every proxied request; return true if you answered it (network mocking) |
| `proxy.onHtml((html, { req, target }) => html)` | rewrite every proxied HTML page |
| `sendEvent(type, data)`, `snapshot()`, `startTarget(name, url)`, `checkTargets()`, `sigOf` | |

`mcp(ctx)` runs in the MCP process and gets `tool(name, { title, description, inputSchema }, fn)`
(errors become tool errors), `call(method, path, body)` (the HTTP API), `text(data)`, `z`
(zod) and `schemas.step` (the shared step shape). Keep top-level imports light: the MCP
process imports every feature module.

### Canvas: `ui/features/<name>.js`, registered in `ui/features.js`

All in `ui/registry.js`. Call them at import time.

| | |
| --- | --- |
| `registerInspectorSection({ id, kinds, order, render(item, { kind }) })` | kinds: `frame`, `ref`, `edge`, `comment`, `board` (nothing selected), `multi` (several). Return a node, nodes or null. Core sections are `frame.identity` 100, `frame.source` 200, `frame.size` 300, `frame.flow` 400, `frame.references` 500, `frame.ask` 600, `frame.note` 700, `frame.delete` 1000, and similar for the others. Registering an existing id replaces it; `render: () => null` removes it |
| `registerToolbarItem({ id, order, render() })` | rendered on tool, recording and history changes; call `renderToolbar()` to refresh. Core: tools 100–102, new frame 300, undo/redo 400, zoom 900, perf 1000 |
| `registerOverlay({ id, space: 'world' \| 'screen', mount(el) })` | a layer that pans and zooms with frames (world coordinates) or sits above them in canvas pixels. Subscribe to `view` / `ops` yourself. Lenses are overlays |
| `registerLeftTab({ id, label, order, mount(el) })` | core: `layers` 100, `comments` 200, `agents` 300. Same id replaces. A `#<id>-count` badge sits in the tab |
| `registerKey({ key, mod?, shift?, when?(e), run(e), label?, hint? })` | runs before built-ins; with a label it shows in the ⌘P palette |
| `registerFrameMessage(type, (msg, frame, rec) => true?)` | messages from the injected script; return true to stop core handling |
| `registerFrameBadge({ id, order, render(frame) })` | a tag in the frame label; refresh with `renderFrameLabel(frame)` |
| `registerFrameDecorator({ id, update(frame, rec) })` | after a frame renders, with `{ root, body, still, iframe, label }` |
| `registerFrameSrc((frame, url) => url)` | where a frame loads from; postMessage origins follow |
| `registerLiveFilter((frame) => false)` | keep a frame a still |
| `registerCanvasTool({ id, down(e, { rect, drag, world }) })` | when `state.tool === id`, it owns a press on the canvas (drawing tools). `drag(e, { move, up })` captures the pointer |
| `registerSSE(type, (data) => {})` | your server feature's events |

Import anything else directly: `state.js` (`state`, `on`, `api`, lookups, `srcFor`),
`view.js`, `selection.js`, `actions.js`, `frames.js` (`els`, `renderFrameLabel`, `reloadFrame`,
`postTo`), `inspector.js` (`section`, `field`, `input`, `renderInspector`), `toolbar.js`
(`toolButton`, `renderToolbar`), `dom.js`, `toast.js`.

### A minimal feature

Starring frames. These four changes are the whole feature, and they were run end to end:
the key, the badge, the section, the toolbar count, the MCP tool, and undo of the human star
while the agent's star stays.

`src/features/stars.mjs`

```js
import { id } from '../store.mjs';

export default {
  name: 'stars',
  kinds: { stars: { undoable: true } }, // board.stars = [{ id, frameId }]

  server({ route, store, edit }) {
    route('POST', '/api/stars', ({ body, req }) => edit(req, 'Star', () => {
      store.frame(body.frameId); // throws if missing
      const star = { id: id('st'), frameId: body.frameId };
      store.board.stars.push(star);
      return star;
    }));
  },

  mcp({ tool, call, text, z }) {
    tool('loupe_star', {
      title: 'Star a frame',
      description: 'Mark a frame as one to look at.',
      inputSchema: { frameId: z.string() },
    }, async ({ frameId }) => text(await call('POST', '/api/stars', { frameId })));
  },
};
```

`src/features/index.mjs`: `import stars from './stars.mjs';` and add `stars` to the list.

`ui/features/stars.js`

```js
import { h } from '../dom.js';
import { state, on, api, frameById } from '../state.js';
import { registerFrameBadge, registerInspectorSection, registerKey, registerToolbarItem } from '../registry.js';
import { section, renderInspector } from '../inspector.js';
import { renderFrameLabel } from '../frames.js';
import { renderToolbar } from '../toolbar.js';

const stars = () => state.board.stars ?? [];
const starred = (id) => stars().some((s) => s.frameId === id);
const star = (id) => api('POST', '/api/stars', { frameId: id });

registerFrameBadge({ id: 'stars', render: (f) => (starred(f.id) ? h('span', { class: 'tgt' }, '★') : null) });
registerInspectorSection({
  id: 'frame.stars', kinds: ['frame'], order: 150,
  render: (f) => section('Star', h('button', { class: 'btn', onclick: () => star(f.id) }, starred(f.id) ? 'Starred' : 'Star this frame')),
});
registerKey({ key: 's', label: 'Star frame', hint: 'S', when: () => !!frameById(state.sel), run: () => star(state.sel) });
registerToolbarItem({ id: 'stars', order: 850, render: () => h('span', { class: 'perf' }, `★ ${stars().length}`) });

// Re-render only what this feature owns when its collection changes.
on('ops', (ch) => {
  const b = ch.kind('stars');
  if (!b) return;
  const touched = [...b.added].map((id) => stars().find((s) => s.id === id)?.frameId)
    .concat([...b.removed.values()].map((s) => s.frameId));
  for (const id of touched) { const f = frameById(id); if (f) renderFrameLabel(f); }
  if (touched.includes(state.sel)) renderInspector(true);
  renderToolbar();
});
```

`ui/features.js`: `import './features/stars.js';`

## Working in parallel

- Put a feature in its own files. The only shared edits are one line in
  `src/features/index.mjs` and one in `ui/features.js`; append, and merges stay trivial.
- If you need a core hook that doesn't exist, add it to `registry.js` (UI) or `ctx` (server)
  in a small separate commit, and document it here.
- Tests: `test/harness.mjs` starts the demo app and Loupe on free ports with a throwaway
  board (`stack()`, `startLoupe()`, `startDemo()`, `launchBrowser()`), so any number of runs
  can go at once. Never assume a port. Add `test/<feature>.test.mjs`.
- `scripts/check` syntax-checks every JS file and runs every `test/*.test.mjs`. Keep it green.
- `pnpm perf` adds 80 frames and reads a Chromium trace of the canvas main thread while panning,
  zooming, zooming to a frame and zooming to where six heavy frames go live. Headless Chromium
  has no real vsync (a blank page shows rAF intervals with a p95 near 26 ms), so judge
  `frameWorkP95` / `frameWorkMax` (main-thread work per 16.7 ms window) and long tasks,
  not `rafP95`.
- `window.loupe` (`{ state, registry, els }`) is a handle for tests and the console, not an API.
