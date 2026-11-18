# Loupe: what it guarantees

Loupe is infrastructure: a runtime for product experience. Humans, agents and CI all read and change a product's experience through it.

It is made of six primitives, and nine guarantees hold across all of them. Everything else (the canvas, flows, taste analysis, lenses, references, night runs) is an application built on these. An application gets the guarantees for free and may never break one.

**Root:** help a maker give real people a better experience, and become a better maker each time they do. The guarantees exist so that every tool built on Loupe serves that, by construction.

## Primitives

| Primitive | What it is |
|---|---|
| **World** | A declared situation: data (real, recorded or mutated), account, device, theme, locale, time, network |
| **State** | The running product at a code revision, in a world, after some steps. The unit everything else refers to |
| **Probe** | A function that reads a state and returns structured facts (outline, defects, composition, tokens, timing) |
| **Action** | A function that changes a state (steps in the app) or the code (an edit) |
| **Variant** | An isolated copy of the code (a worktree) with its own running app, which can be compared, accepted or discarded |
| **Ledger** | An append-only record of what happened: observations, changes, decisions and their reasons |

## Guarantees

### 1. Fidelity
Every observation is of the real running product, never a depiction. There is no second model of the UI that can drift from the code.

### 2. Reproducibility
A state is fully determined by (code revision, world, steps). The same inputs give the same render, so anything seen once can be seen again: by you, by an agent, by CI, next week.

### 3. Addressability
Every state, element, component, variant and decision has a stable address that a human, an agent, a commit message or another tool can reference and resolve. "This button in the empty state on a phone" is a link, not a description.

### 4. Isolation
Worlds and variants are sandboxed: separate storage, network, account and code copy. Nothing reaches the main codebase or real data except through an explicit accept. Exploring is free of side effects.

### 5. Provenance
Every artifact and change records where it came from: who or what made it, from which state, with which inputs, and what evidence supported it. Nothing in the system is unexplained.

### 6. Parity
There is one interface, the SDK and API. The canvas is just one client of it, alongside agents (MCP and code), CI and scripts. Anything the canvas can do, a program can do. The canvas has no private powers.

### 7. Composability
The primitives are small and orthogonal and combine in code. Extensions (new probes, actions, world dimensions, applications) register through the same mechanism the core uses. The system grows by addition, not by special cases.

### 8. Bounded cost
Every operation has a latency budget, and cost stays flat as the product and the board grow. A guarantee nobody can afford to use isn't a guarantee.
- warm probe < 10 ms
- new state < 2 s
- variant live < 1 min
- canvas 60 fps at any size

### 9. Openness
All data lives in plain, documented formats in the user's repo and travels with git. It works with any agent, model or framework. There's no account, and nothing is locked in.

## How applications follow

| Application | Built from |
|---|---|
| Every-situation views (the state matrix) | World × State, made possible by reproducibility and isolation |
| Agents verifying their own work | Probes on states, with results recorded in the ledger (fidelity, provenance) |
| Taste analysis ("why do I react this way") | Ledger decisions joined with probe facts at their addresses |
| Specific over average | Probes compare against a generic baseline; the ledger and the system are loaded into agent context |
| Safe exploration, diverge ×N | Variants (isolation), compared with probes, accepted through the ledger |
| Reference transplant | A probe extracts structure from a reference; actions rebuild it in a variant |
| CI and the slop firewall | The same API run against a commit's states (parity) |
| The canvas itself | A client of the API, with no private powers |

## Using this
- Every change to Loupe states which primitive it touches and shows that the guarantees still hold. Applications are reviewed for which guarantees they rely on.
- If a feature needs to break a guarantee, the feature changes, not the guarantee.
