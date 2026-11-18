# Loupe

A design canvas like pen.dev, except every frame is your running product. There are no drawings, so nothing drifts from the code.

- **Frames** are live iframes of your dev server, served through a proxy that injects a small script.
- **Flows**: select a frame and press `R`, then click through the app. Each new screen becomes the next frame, joined by an arrow labelled with what you clicked.
- **Comments**: press `C` and click any element. The note is pinned to that element's CSS selector, and agents read it over MCP.
- **Variants and worktrees**: register another dev server as a target, and a frame can point at it.
- **References**: in a frame's inspector, *Mobbin flows*, *Mobbin screens* and *21st.dev components* each start an agent. Mobbin flows land as one row per app under your flow, in step order. 21st.dev candidates get a *Use this in the frame* button that rebuilds the component in your code.
- **Agents from the canvas**: *Fix with agent* on any note, or *Ask an agent* on a frame. A headless Claude Code agent runs in your repo with Loupe, Mobbin and 21st.dev connected. Progress streams into the Agents tab, and frames hot-reload as it edits.
- **The board** is plain JSON at `<repo>/.loupe/board.json`. You can diff it, commit it, and agents can edit it.

## Run

```sh
node bin/loupe.mjs --target http://localhost:3000 --root ~/Desktop/Buffalo-Projects \
  --board boards/buffalo-projects --name "Buffalo Projects"
# canvas: http://localhost:4400   targets get the next free ports
```

`--root` is the repo agents work in. `--board` is where the canvas lives (default `<root>/.loupe`). Keeping boards in this repo avoids touching a shared checkout.

Agent jobs use the `claude` CLI (override with `LOUPE_CLAUDE`). The user-scope `mobbin` server is used as-is. The `21st` entry is read from your existing `~/.mcp.json` or `~/.claude.json` at run time.

## Agents (MCP)

```sh
claude mcp add loupe -s user -- node ~/Desktop/loupe/bin/loupe-mcp.mjs   # LOUPE_URL defaults to http://localhost:4400 (already registered)
```

Tools: `loupe_board`, `loupe_add_frames`, `loupe_update`, `loupe_remove`, `loupe_link`, `loupe_comments`, `loupe_reply`, `loupe_add_refs`, `loupe_add_target`, `loupe_add_frame_note`, `loupe_screenshot`.

## Keys

| Key | Does |
| --- | --- |
| `V` | Move |
| `H` / Space | Pan |
| `I` | Use every frame live |
| Double-click | Use one frame live |
| `C` | Comment |
| `R` | Record a flow |
| `F` | New frame |
| `⌘D` | Variant of the selected frame |
| `⇧1` | Zoom to fit |
| `⇧2` | Zoom to selection |
| Esc | Back out |

## Test

```sh
node demo/server.mjs &                                   # tiny SPA on :5199
node bin/loupe.mjs --target http://localhost:5199 --root demo &
node test/e2e.mjs /tmp && node test/mcp.mjs /tmp/03-comment.png
```
