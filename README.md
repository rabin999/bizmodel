# Bizmodel

**Executable business models that clients can run, correct and approve — and coding agents can build from.**

Bizmodel turns business ideas into an executable model of how the business works: modules,
processes, entities, state machines and rules. Stakeholders simulate real scenarios step by
step, find missing rules and edge cases, and approve an exact version. That approved model is the
source of truth: diagrams, docs, acceptance tests and implementation contracts are derived from it,
and the software is checked against it.

> Working name. Bizmodel is a fork of [Lila Modeler](https://github.com/AlambritoDito/lila-modeler)
> (Apache-2.0). See [Credits](#credits-and-licence).

## What it does

| | |
|---|---|
| **Model** | Modules with processes (BPMN), entities with fields and relations, state machines, and rules in a small sandboxed expression language with exact decimals. |
| **Simulate** | Run one business case at a time on a virtual data store: every step shows the decision and why, data before and after, state changes and simulated emails or API calls (never real). Called processes in other modules really run, with rollback on failure. Deterministic: same inputs, same trace. |
| **Validate** | Structural and semantic checks plus a bounded exploration that finds invariant violations with reproduction steps. Always labelled bounded, never "proven". |
| **Change safely** | Immutable approved versions, drafts, diff by stable id, impact analysis across modules, and regression re-runs of approved scenarios before approval. |
| **Review and approve** | Comments on steps, rules and scenarios; draft / under review / approved; approval history tied to the exact revision and its validation result. Optional small self-hosted server with owner, editor and reviewer roles. |
| **Business agent** | Describe requirements in plain language; the agent asks clarifying questions, edits a draft through typed commands, explains impact before applying, and answers questions with cited model ids. Works with any OpenAI-compatible provider, including local models. |
| **Coding agents** | MCP server with targeted "feature slice" retrieval, approved versions and diffs; a portable JSON contract export; and a conformance runner that checks a real implementation against the approved scenarios. |
| **Advanced** | Lila's discrete-event simulator (time, queues, resources, costs) is kept as the advanced operational mode. |

## Screenshots

**Business flow across modules** — swimlanes per module; the call card opens the process it runs.

![Business flow](docs/screenshots/business-flow.png)

**Simulating one case** — a suspended user tries to create a product; the called "Authorize seller" process rejects it and the saved draft is rolled back.

![Simulation of the suspended-user case](docs/screenshots/simulation-suspended-user.png)

**Validation** — a bounded exploration finds the inventory invariant broken, with how to reproduce it.

![Validation finding the stock invariant](docs/screenshots/validation-stock-invariant.png)

**Review before approval** — the impact of a change on other modules, and approved scenarios re-run before and after.

![Impact of a change from v1 to v2](docs/screenshots/review-impact-v1-v2.png)

![Regression of approved scenarios](docs/screenshots/review-regression-v1-v2.png)

**The business agent** — explains the change, its impact and the regression before anything is applied.

![The assistant explaining a change](docs/screenshots/assistant-explains-change.png)

## Quick start

Requires Node.js 22 or newer.

```bash
npm ci
npm run build

# Web app (open http://localhost:5173 and pick "Online shop" from the examples)
npm run dev -w @lila-modeler/web

# Command line
npx bizmodel check examples/poc-business/shop
npx bizmodel exec  examples/poc-business/shop scenario-create-product-suspended
bash examples/poc-business/collab-demo.sh        # approve, change, impact, regression, approve v2

# Optional collaboration server
npx bizmodel-server --help
```

Tests: `npm test` (the whole suite) or `npx vitest run packages/<name>` for one package.

## Repository layout

| Path | What |
|---|---|
| `packages/model` | The unified business model: schemas, expression language, virtual store, state machines |
| `packages/exec` | Single-case execution engine, semantic validation, contract export, conformance runner |
| `packages/collab` | Versions, drafts, diff, impact, regression, review and approvals; the `bizmodel` CLI |
| `packages/agent` | The business agent: command layer, tool-calling loop, model Q&A |
| `packages/server` | Optional self-hosted collaboration server (Node built-ins only) |
| `packages/mcp` | MCP server for coding agents (upstream tools plus business-model tools) |
| `packages/engine` | Upstream Lila engine: BPMN parsing, outlines, edits, discrete-event simulation |
| `apps/web` | The web workspace (Build / Simulate / Review) |
| `examples/poc-business` | Proof of concept: authentication, products and inventory |
| `docs/platform` | Architecture assessment, plan, requirements traceability, ADRs, coding-agent guide |

## Status

Core requirements are implemented and tested; the web workspace is being finished. See
[`docs/platform/TRACEABILITY.md`](docs/platform/TRACEABILITY.md) for each requirement, how it is
built and how it was verified.

## Credits and licence

Bizmodel is a fork of **Lila Modeler** by Perfer Process (Apache License 2.0). The upstream
README is kept at [`docs/upstream/README.lila.md`](docs/upstream/README.lila.md). The Lila name
and brand assets belong to their owners and are not used for this product (see `NOTICE`).

Diagrams use [React Flow](https://reactflow.dev) (MIT); the advanced editor uses
[bpmn-js](https://bpmn.io) (MIT with the bpmn.io watermark clause). Third-party licences are listed
in [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md).

Licensed under the Apache License 2.0 — see [`LICENSE`](LICENSE).
