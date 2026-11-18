# Loupe values

**Root:** help a maker give real people a better experience, and become a better maker each time they do.

Each value leads with *how* Loupe delivers it. A feature that delivers none of these doesn't ship. A feature that breaks one gets cut, however impressive it is.

## Deeper values (what Loupe is for)

### 1. The person on the other side is the point
**How:** every frame records who is in it and what they're trying to do ("first visit, on a phone, looking for weekend work"), not just a route. Situations are generated around people: data, account, device, time. Personas walk flows, and real usage (PostHog) shows on the edges.

### 2. Truth over flattery
**How:** frames are the running product with real or recorded data. Empty, error and slow states are rendered alongside the happy path. `check` runs on everything, and its findings can't be hidden. Measurements are shown raw, never blended into a single score that flatters.

### 3. Specific over average
**How:** before an agent can generate, the environment loads your decision record, your system and the real content. Every candidate's composition is compared with a generic baseline (common patterns, typical AI output) and flagged when it's too close. References are transplanted as structure into your system and content, never copied as pixels. Layouts are proposed from the shape of the real data.

### 4. Your judgment stays yours, and grows
**How:** agents return options, each with an explanation, and nothing reaches main without your accept. When you react, Loupe names what drove it (proportion, density, hierarchy, attention) by comparing against your past decisions. Principles are proposed to you with examples and become active only when you confirm them.

### 5. Understanding over output
**How:** every decision is stored with the frame, its measurements, the alternatives and your reason. Every accepted change keeps its before/after and the evidence it was right. The record is searchable by screen, component, principle and product.

### 6. Shared reality between you and your agents
**How:** one render engine serves both you and agents, so you see the same pixels in the same world. An agent's "done" must attach proof: the frame, a screenshot, `check` results, a diff. Claims without proof aren't accepted.

### 7. Intent survives
**How:** what a state is for, why a decision was made, and which principle it serves live as plain files in the repo, next to the code. They load into every agent's context automatically and travel with git across sessions, agents and products.

### 8. Calm
**How:** an attention budget. Each session surfaces only the few things that most need you, ranked. Agent activity stays collapsed into status unless it needs a decision, and questions are batched. No feeds, streaks or scores to chase.

### 9. Courage through safety
**How:** every experiment runs in an isolated world (its own data, account and time) and an isolated code copy (a worktree). Accepting and discarding are each one action. Undo covers everything. Nothing touches main until you accept.

### 10. Ownership
**How:** the board, the decision record, principles, drafts and the system are plain JSON and Markdown in your repo. Any agent or model works through MCP and the SDK. Everything is exportable, and there's no Loupe account.

## Operating values (how Loupe behaves)

| Value | How |
|---|---|
| The running product is the only source of truth | Frames are real code; exploration starts as code drafts and promotes into the product; never a second design file or library |
| The unit is a situation, not a screen | Any situation (data, account, device, theme, locale, time) can be produced on demand; a screen isn't done until its situations have been seen |
| Human attention is the scarcest resource | Measured as minutes of your attention per good decision; agents explore wide, the environment filters, you see a few genuinely different, strong options |
| Judgment is explicit and compounds | Every accept, reject and comment is stored with its reason and measurements; principles are written down with examples; contradictions are surfaced for you to settle |
| Machines judge what's measurable | Contrast, clipping, alignment, spacing rhythm, system adherence and composition rules are verified before anything reaches you |
| Structure before surface | Composition is measured, written down and explored with real content before styling |
| Agents can do everything you can, programmatically | Every capability is available through the SDK and MCP and can be combined in code; agents can register new instruments |
| Trying anything is safe | Isolated worlds and worktrees; one-action accept and discard |
| Open and yours | Plain files, any agent, any model, any framework |
| Speed is part of quality | Budgets: warm agent read < 10 ms; canvas 60 fps at any board size; new situation rendered < 2 s; variant live < 1 min |

## Using this
Every brief for an agent building Loupe names the values the work serves and the budgets it must meet. Every review checks the work against this page.
