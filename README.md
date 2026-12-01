# Loupe

A design canvas like pen.dev, except every frame is your running product. There are no drawings, so nothing drifts from the code. Agents are first-class users: everything you can see or do on the canvas, an agent can do over MCP.

- **Frames** are live iframes of your dev server, served through a proxy that injects a small script. Far away, or past the budget of six live frames, they're stills at the size they're shown, refreshed when code changes.
- **Flows**: double-click a frame (or press `I`) and use the app. Each new screen you reach lands as the next frame to the right, faint, joined by an arrow labelled with what you clicked. `⌘S` captures a state with no URL (an open menu, a half-filled form) the same way, as a frame that replays its steps. *Keep* (or a click on the faint frame) keeps it and every frame before it, as one undo step; when you stop using the app (Esc, or select something else) the ones you didn't keep go. A flow that starts in *Unsorted* gets its own group, named after where it starts. At most 8 wait at once. `P` plays the flow for real.
- **Point at an element**: select a frame, then click anything inside it. A panel opens next to the element with the file and line that render it (the nearest component in your repo, through CSS modules and `cn()`), where its text is set, the CSS rule behind its classes and the tokens its styles use. Change the text, classes or a token there and the source is edited; the frame hot-reloads and the panel reads the element again once it does. `⌘Z` reverts the edit like any canvas change. Click a container with nothing of its own and it lists the elements inside it you can jump to. Hold Alt and hover to measure the distance to another element (or to the container's edges), in the app's own pixels. Double-click uses the app instead; Esc closes the panel. Agents get the same with `loupe_source` and `loupe_edit_source`.
- **Comment or ask, at the element**: the same panel has one box. *Comment* pins a note to that element's selector. *Ask agent* pins the note and starts an agent on it; its progress shows in the note's thread and on its pin, and it replies there when done. With 2–4 takes, the request runs as variations instead (below). On a frame, the inspector's *Ask an agent* box does the same for the whole screen.
- **Tokens**: the Tokens tab lists the app's CSS custom properties as the selected frame renders them (colors, sizes, numbers), each tied to the line in your CSS that declares it. Typing previews the value in every live frame; Enter writes the declaration. Aliases (`--color-sage: var(--sage)`) edit the token they point to. Values that come from a library aren't claimed.
- **Light and dark**: a frame can follow the app or be forced light or dark (inspector → Render), with a one-click copy in the other scheme below it. It works inside the real app: media queries, `matchMedia`, `color-scheme`, and a `.dark` class when your CSS uses one. Stills and agent screenshots match.
- **Drawing**: sticky notes (`N`) and arrows (`A`) annotate the canvas around your frames and sit in the toolbar. Rectangles (`B`), ellipses (`O`), lines (`L`), text (`T`) and the pen (`D`) work from their keys or ⌘P (*Draw a rectangle*, …). Drag to draw (Shift for square or 45°), click for a default size, double-click text to edit. Shapes move, resize, delete and undo like frames and export as SVG. They're never a stand-in for the product: frames stay the real app.
- **Variations**: ask with 2–4 takes, from a frame or an element. Each variation gets its own git worktree (branched from your last commit, with your untracked `.env` files), its own dev server and its own agent, and lands as a live frame below the original. *Use* applies that variation's changes to your checkout, uncommitted, and removes every worktree, branch, dev server and frame of the set; *Discard all* removes them without applying anything. Loupe starts the app with your package manager's `dev` script and `--port`; pass `--dev "<command with {port}>"` if yours differs.
- **Other targets**: register another dev server as a target, and a frame can point at it.
- **References**: in a frame's inspector under *More*, *Mobbin flows*, *Mobbin screens* and *21st.dev components* each start an agent. Mobbin flows land as one row per app under your flow, in step order. 21st.dev candidates get a *Use this in the frame* button that rebuilds the component in your code.
- **Agents from the canvas**: *Ask agent* on an element or a frame, or *Fix with agent* on any note. A headless Claude Code agent runs in your repo with Loupe, Mobbin and 21st.dev connected. Frames hot-reload as it edits.
- **Every answer lands in a note**: asking about a frame pins a note to it, and when the agent finishes its answer (or error) is in that note's thread, which stays on the canvas marked unread until you open it. A toast says when it's done, with *Show*. The *Notes* tab lists notes with their running agent, filtered *Open*, *Running* or *Done*; runs without a note (Mobbin, 21st.dev, variations) are rows there too.
- **Review and revert an agent's changes**: an agent that can edit code (fix, ask, *Use this in the frame*) records exactly what it changed in your git checkout, untracked files included, as `<board>/patches/<job>.patch`. The thread shows *Changed N files* (expand for names, then the diff), *Keep*, and *Revert*, which undoes just that patch, or changes nothing and says why if the files moved on. The patch includes any edits you made to the repo while it ran. *Continue in terminal* copies `cd <repo> && claude --resume <session>` to pick up the agent's session.
- **Broken and changed frames**: a frame whose page throws, answers an error status, shows a framework error overlay (Next.js, Vite) or whose dev server is down gets a red outline and an *Error* tag. The tag opens what broke, the repo file and line its stack points at, and the Ask box already filled in to fix it. It clears by itself once the page stops failing; after a code change, broken frames reload to check. A still that a code change visibly changed flashes green; hold `\` over it to see it as it was before. `Tab` goes to the next thing that needs you: broken frames, then unread answers, then frames waiting for *Keep*. Agents get the same from `loupe_signals`, `loupe_compare`, `loupe_board` and `loupe_check`.
- **Undo everything you do** (`⌘Z`, `⇧⌘Z`): moves, resizes, renames, deletes. Agent edits stay out of your history.
- **The board** is plain JSON at `<repo>/.loupe/board.json`. You can diff it, commit it, and agents can edit it.

## Run

```sh
pnpm install
cd ~/code/my-app && node /path/to/loupe/bin/loupe.mjs
# canvas on :4400 (or --port / LOUPE_PORT; --port 0 picks a free one); targets get the next free ports
```

One command: Loupe starts your app's `dev` script itself (package manager by lockfile, with `--port {port}` and `PORT` on a free port) and stops it when Loupe stops. The bottom-left shows it starting, up or crashed; a crash keeps its last log lines in the tooltip, with Restart. `--dev "<command with {port}>"` overrides the command. Already running it? `--target http://localhost:3000` uses yours and starts nothing.

`--root` is the repo agents work in (default: cwd). `--board` is where the canvas lives (default `<root>/.loupe`). `--name` defaults to the package.json name.

The board name (top-left) is a menu of your other products with a repo on this machine, from `~/Desktop/strelva/strelva-tools/seo/projects.json` (`LOUPE_PROJECTS` points elsewhere). Picking one stops this app and reopens Loupe on that repo, same URL.

Try it on the bundled demo app: `pnpm dev` starts it and Loupe on free ports and prints the canvas URL.

Agent jobs use the `claude` CLI (override with `LOUPE_CLAUDE`). The user-scope `mobbin` server is used as-is. The `21st` entry is read from your existing `~/.mcp.json` or `~/.claude.json` at run time.

Requires Node 24+ and a Chromium for the warm pages behind stills and agent tools (`pnpm exec playwright-core install chromium`, or set `LOUPE_CHROMIUM`).

## Agents (MCP)

```sh
claude mcp add loupe -s user -- node /path/to/loupe/bin/loupe-mcp.mjs   # LOUPE_URL defaults to http://localhost:4400
```

Tools: `loupe_board`, `loupe_add_frames`, `loupe_update`, `loupe_remove`, `loupe_link`, `loupe_comments`, `loupe_reply`, `loupe_add_refs`, `loupe_add_target`, `loupe_add_frame_note`, `loupe_view_image`, `loupe_inspect`, `loupe_check`, `loupe_act`, `loupe_screenshot`, `loupe_source`, `loupe_edit_source`, `loupe_tokens`, `loupe_set_token`, `loupe_variations`, `loupe_use_variation`, `loupe_discard_variations`, `loupe_draw`, `loupe_jobs`, `loupe_revert_job`, `loupe_restart_target`, `loupe_switch_product`, `loupe_signals`, `loupe_compare`.

## Keys

| Key | Does |
| --- | --- |
| `V` | Move. Drag on empty canvas to select an area; click inside the selected frame to point at an element |
| `H` / Space / middle button | Pan (the wheel pans too; ⌘-wheel or pinch zooms) |
| Shift-click | Add to or remove from the selection |
| `⌘A` | Select all |
| Arrows | Nudge the selection (`⇧` for 32 px) |
| Delete | Delete the selection |
| `⌘Z` / `⇧⌘Z` | Undo / redo |
| `I` | Use every frame live (records the flow, like double-click) |
| Double-click | Use one frame live: new screens land to the right as faint frames to keep |
| `B` `O` `L` `A` `T` `N` `D` | Rectangle, ellipse, line, arrow, text, sticky note, pen |
| `⌘P` | Command palette: actions, frames, notes. Type a path (`/settings`) for a new frame there |
| `⌘F` | Find frames and notes |
| `⌘S` | Capture the state of the frame you're using live |
| `P` | Play the selected frame's flow |
| `Tab` / `⇧Tab` | Next / previous thing that needs you: broken frames, unread answers, frames to keep |
| Hold `\` | Show the frame under the pointer as it was before the last code change that changed it |
| `F` | New frame |
| `⌘D` | Variant of the selected frame |
| `⇧1` / `⇧2` | Zoom to fit / to selection |
| Esc | Back out |

## Develop

```sh
pnpm dev          # demo app + Loupe on free ports, server restarts on src/ changes
pnpm test         # every test/*.test.mjs: store, API, MCP, browser end-to-end
pnpm test:e2e     # just the browser tests (LOUPE_SHOTS=<dir> saves screenshots)
pnpm perf         # 80 frames: main-thread cost of pan, zoom and mount bursts
scripts/check     # syntax-check every JS file, then the whole suite (what CI runs)
```

Tests start their own demo app and Loupe on free ports with a throwaway board, so several runs can go at once. See [ARCHITECTURE.md](ARCHITECTURE.md) for how it fits together and how to add a feature (one file per side, one line each to register it).
