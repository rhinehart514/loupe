# Loupe

Okay. This one's small on purpose.

**I'm building pen.dev for my own use cases: a design canvas where every frame is my running product.**

[README.md](README.md) covers what it does, how to run it, the keys and the MCP tools.

## What we're building

A personal design tool. Canvas, select an element, change it, compare versions.

Not a platform. Not infrastructure. Not a product for other people. No distribution, no accounts, no generality for its own sake.

## Why now

Designing in a drawing tool meant a second picture of the product that drifted from the code.

Agents can now edit the real code while the frames hot-reload.

So the canvas can just be the product, and agents can work on it the same way I do.

## What I believe

- The code is the design. No parallel picture, no parallel component library.
- Anything I can do on the canvas, an agent can do over MCP.
- Cost stays flat as the board grows: six live frames at most, stills everywhere else.
- The board is plain JSON in the repo it describes.

## Where this goes

It is NOT live. Build toward it. Never claim it.

1. Click an element, get its component, file and line, and edit it in place.
2. Variants in git worktrees, side by side, accept or discard.
3. Freeform drafts in code, promoted into a real route or component.

Still open: which of these I actually want next. A big plan isn't a mandate. Build the one that makes my own loop faster this week.

## The one test

**Does this make my own design loop faster?**

If it only makes Loupe more general, skip it.

## Modality is friction

- A frame is the product. Edit the code, never a copy of it.
- Comments pin to the element they're about, so nobody rewrites the context.
- States without a URL are frames too (`loupe_act`, `⌘S` while recording). Nothing lives only in a screenshot.
- Agents skip the canvas and use the MCP tools. The canvas gets no private powers.

Run `/modality` before adding a panel or a mode.

## The ways to hurt yourself

1. **Turning it into a platform.** 11/18: a `/modality` pass proposed always-on flow trails, browser-tab capture and background flow health. I said I just want pen.dev for my own use. Judge every idea by my loop.
2. **Mounting a burst of live frames.** 11/18: mounting many live frames at once hung the canvas. `c082630` now mounts one per 130 ms, nearest first. Keep the live-frame budget. Check `pnpm perf` after canvas changes, and read `frameWorkP95`, not `rafP95`.
3. **Assuming a port.** Tests run on free ports in parallel. Use `test/harness.mjs`.
4. **Editing shared registration lines carelessly.** Features go in their own files; the only shared edits are one line each in `src/features/index.mjs` and `ui/features.js`. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Hit every surface

- Canvas UI (`ui/`)
- HTTP API and SSE (`src/server.mjs`, `src/features/`)
- MCP tools (`src/mcp.mjs`). A new canvas action needs a tool.
- The injected frame script (`src/inject.js`)
<!-- not-a-path: <repo>/.loupe/board.json -->
- The board file shape (`<repo>/.loupe/board.json`). Existing boards in `boards/` must still load.

Before you call it done, say which of these applied.

## Verifying

```sh
scripts/check   # syntax-checks every JS file, then every test/*.test.mjs
pnpm perf       # canvas main-thread cost with 80 frames
```

There is no `pnpm typecheck` or `pnpm lint` here; the gate is `scripts/check`.

| Rule | Enforced by |
|---|---|
| Every JS file parses | `scripts/check` |
| Store, API, MCP and browser behavior | `scripts/check`, also in CI (`.github/workflows/ci.yml`) |
| Canvas stays fast | `pnpm perf`, run by hand. Nothing fails on a regression. |

Rules nobody enforces are vibes.

## Environment

- `LOUPE_POOL`: how many warm headless pages `src/pool.mjs` keeps (default 6, LRU). Each frame state an agent screenshots, inspects or checks keeps a live page on the dev server, so repeats take a few hundred ms instead of a fresh load. Lower it to save memory.
- `LOUPE_PROXY_HOST`: the host each target's proxy URL uses (default `127.0.0.1`). It must be a different site from the canvas at `localhost` so Chromium puts frames in their own processes and a heavy app can't block panning and zooming.
- `bin/loupe.mjs --help` lists the rest (`LOUPE_PORT`, `LOUPE_CHROMIUM`, `LOUPE_CLAUDE`, `LOUPE_PROJECTS`).

## Releasing

**Nothing deploys.** It runs locally from this checkout (`node bin/loupe.mjs`). Merged to `main` is done.
