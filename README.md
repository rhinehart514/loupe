# Loupe

A design canvas like pen.dev, except every frame is your running product. There are no drawings, so nothing drifts from the code.

- **Frames** are live iframes of your dev server, served through a proxy that injects a small script.
- **Flows**: select a frame and press `R`, then click through the app. Each new screen becomes the next frame, joined by an arrow labelled with what you clicked.
- **Comments**: press `C` and click any element. The note is pinned to that element's CSS selector, and agents read it over MCP.
- **Variants and worktrees**: register another dev server as a target, and a frame can point at it.
- **References**: agents put Mobbin and 21st.dev screens in a row under the flow they inform.
- **The board** is plain JSON at `<repo>/.loupe/board.json`. You can diff it, commit it, and agents can edit it.

## Run

```sh
node bin/loupe.mjs --target http://localhost:3000 --root ~/Desktop/Buffalo-Projects --name "Buffalo Projects"
# canvas: http://localhost:4400   targets get the next free ports
```

## Agents (MCP)

```sh
claude mcp add loupe -- node /path/to/loupe/bin/loupe-mcp.mjs     # LOUPE_URL defaults to http://localhost:4400
```

Tools: `loupe_board`, `loupe_add_frames`, `loupe_update`, `loupe_remove`, `loupe_link`, `loupe_comments`, `loupe_reply`, `loupe_add_refs`, `loupe_add_target`, `loupe_screenshot`.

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
