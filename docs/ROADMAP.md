# Loupe roadmap

Loupe is a design canvas whose frames are the running product, built for agents first. Pen.dev's strengths (blank canvas, freeform, brand) come in as drafts made of code, never as a separate vector document.

## Principles

- **The code is the design.** No parallel picture of the product, no parallel component library. Loupe reads the repo and the running app, and edits them in place.
- **Agents are first-class users.** Everything a human can see or do, an agent can do over MCP, cheaply: `inspect` and `check` run in milliseconds on warm pages.
- **Performance is a feature.** Cost stays flat however big the board gets: only a small budget of live frames, stills at multiple resolutions everywhere else, small board patches instead of whole-board updates.
- **Taste compounds.** Every accept or reject becomes something the next agent checks against: lenses, the system, approved layouts.

## Phase 1: Foundations (running)
UI split into modules with extension points (UI and server), board patches, the mount-burst hang fixed, multi-resolution stills, undo/redo, multi-select, standalone repo prep (free-port tests, `scripts/check`, CI, ARCHITECTURE.md).

## Phase 2: five features in parallel
1. **State matrix.** One origin per frame (`<id>.localhost`) for separate storage and processes, plus seeded login state. A network layer that records real responses and mutates them (empty, huge, long text, error, slow). Generates screen × data × auth × viewport × theme × locale. Imports Cosmos fixtures as frames.
2. **Element → source → edit, plus sketch-to-steer.** Click an element to get its component, file:line and the **actual props it received** (from React debug info). Direct handles write code. Draw on or around a frame and talk; the agent gets the annotated screenshot, the outline and the source.
3. **Variants as worktrees.** Agent changes never touch the main checkout. Diverge ×N builds variants in git worktrees, each with its own dev server and target, live side by side with its `check` score and diff. Accept merges, reject removes.
4. **Semantic zoom plus a design overhaul.** Each zoom level means something different: far out is a map of jobs and flows with health signals, mid is flows, close is a live state, closest is an element. A flows outline replaces the layers tree; drawing-tool fields (X/Y/W/H) go. Agent insights get pinned on the canvas, fixes show before/after proof, states get human names, routes are discovered automatically.
5. **Drafts (pen.dev's strengths).** Freeform frames that are standalone HTML/CSS (`.loupe/drafts`), edited in place with an inspector bound to the app's own tokens. Explore ×N, mood boards, sticky notes, export at any size (PNG/SVG, social, logo). Import existing `.pen` files. **Promote** turns a draft into a real route or component.

## Phase 3: The System
Four layers (tokens, components, layouts, screens), each with the same four verbs: discover, see, change, govern.
- **Index:** tokens from CSS variables, the tailwind theme and DESIGN.md, compared against rendered values; components from the repo plus live instances with their real props; layouts as recurring compositions from your screens and from Mobbin.
- **See:** a live token sheet; component sheets (every component × every variant and state, from the props it really received); a layout library with where-used.
- **Change:** a token edit is written to the source and the whole canvas reloads; a component edit shows its blast radius (every frame using it, re-checked and diffed in a variant) before you accept; the layout lab shows the same content in N compositions.
- **Govern:** an off-system lens, duplicate-component detection, and `loupe_system` over MCP so agents build with existing parts and approved layouts.
- **Grow:** an accepted novelty is proposed for promotion into the system (a DESIGN.md entry with its reason, a token, a component or a layout).

## Phase 4: Lenses, agent presence, evidence
Lenses (your frameworks as toggleable overlays across the whole canvas), agents as visible presences you can pick and check in with, questions pinned as decision points, track records per agent, personas walking flows, PostHog traffic on edges, a time slider across commits, an agent-eye view.
