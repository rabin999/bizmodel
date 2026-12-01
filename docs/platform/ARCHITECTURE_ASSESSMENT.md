# Architecture assessment (Phase 0)

Date: 1 Dec 2026. Upstream: `AlambritoDito/lila-modeler`, commit `d5f6f69` (v1.0.2, 420 commits),
cloned into this folder with the upstream kept as the git remote `upstream`.
Everything below was checked in the source or by running it; where a claim comes only from the
upstream docs it says so.

## 1. What Lila is today (verified)

An npm workspace in TypeScript (Node ≥ 22), Apache-2.0:

| Part | Path | What it does | How it was verified |
|---|---|---|---|
| Engine | `packages/engine` | BPMN parse → process IR → discrete-event simulation (DES), validation, outlines, structured edits, project files, exports | CLI `validate` and `run` on `examples/pedido.lila`; two runs with seed 1 gave byte-identical JSON |
| Engine core | `packages/engine/src/core` | The DES kernel (`sim.ts` 2,219 lines, `run.ts`), seeded RNG, calendars, resources, metrics. No imports outside `core/` | source |
| BPMN layer | `packages/engine/src/bpmn` | `parse.ts` (bpmn-moddle → IR), `validate.ts`, `outline.ts` (a process as JSON steps ↔ BPMN, auto layout), `edit.ts` (15 typed edit ops), `render-svg.ts`, `lila.moddle.json` (the `lila:` extension) | source; `validate` output |
| Project | `packages/engine/src/project`, `project-fs` | Folder / `.lila` zip format v1 (one process) and v2 (several), scenarios, stored runs, revisions | `unzip -l examples/pedido.lila`; `docs/PROJECT_FORMAT.md` |
| CLI | `packages/engine/bin/lila.js` | validate, run, compare, export, process create/edit/annotate/import… | ran `--help`, `validate`, `run` |
| MCP server | `packages/mcp` | stdio MCP, 25 tools (validate, describe, run, compare, patch scenario, create/edit/get process, outline, annotate, attributes, RACI, project CRUD, exports) | started it and called `tools/list`: 25 tools, server `lila-mcp 1.0.2` |
| Web app | `apps/web` | React 19 + Vite + bpmn-js editor; Model / Simulate / Results modes; token animation (`bpmn-js-token-simulation`), replay of the DES event log, heat map, bottleneck overlay, compare | started Vite, drove it headless: 0 page errors, a 30-replication run finished, Results and the replay player rendered |
| Desktop | `apps/desktop` | Electron shell around the web build | source only (macOS build target; not run here) |

### Facts that decide the extension strategy

1. **Branching is probabilistic, never data-driven.** `conditionExpression` on a flow is parsed and
   then ignored with the warning `W-COND`: "the flow's condition is ignored; branching is
   probabilistic" (`bpmn/validate.ts:28`, `messages/en.ts:241`). XOR splits use `probability` per
   flow (`scenario.ts:611–700`); ADR-028 `conditions` only depend on which flow the case took before.
2. **There is no case data.** The IR (`core/ir.ts`) has nodes, flows, lanes and sub-processes,
   with no variables, entities or state. A token carries no payload.
3. **A call activity is flattened to a plain task with a duration** (`bpmn/parse.ts:17–27`,
   R-PLAN-4). Called processes never execute; double-clicking only opens them in the editor.
4. **Message flows between pools are ignored** (`W-MSGFLOW`; seen on `pedido`: "2 message flows
   were ignored"). Only one process is simulated per run.
5. **The DES is aggregate and time-based**: arrivals, replications, resource queues, calendars,
   costs and utilization. It answers "how long / how busy", not "what happens to this order".
6. **Determinism is real** (ADR-017: seeded streams, no `Math.random`/`Date` in `core/`); I
   reproduced byte-identical output.
7. **The agent surface is already structured.** Agents edit models through outlines and typed
   operations (`outline.ts`, `edit.ts`), not raw XML. This is the right pattern to extend.
8. **The project format is versioned and planned to grow**: v3 (catalog objects with stable ids
   under `catalog/<type>/<id>.json`) is specified in `docs/REPOSITORY_CONTRACT.md` (ADR-032) but
   **not implemented** (the document says so; `project/lila.ts:119` keeps catalog bytes "always
   empty in format versions 1 and 2").
9. **The `lila:` BPMN extension** (`lila.moddle.json`) already carries documentation-level
   references: `SystemRef`, `DocumentRef`, `RiskRef`, `ControlRef`, `KpiRef`, `Input`, `Output`,
   `Responsibility`, `AttributeDefinition/Value`, `VersionTag`. It does not execute anything.
10. **Storage is local files** (ADR-018): the user's folder / `.lila`, browser File System
    Access or `localStorage` mirror (`apps/web/src/store/BrowserStore.ts`). No server, no users,
    no approval state.

## 2. Can the existing simulation engine run stateful business scenarios?

**No, not by extension alone. A complementary execution engine is needed.** The DES kernel is
built around stochastic arrivals, distributions, resource contention and aggregate metrics over
replications (facts 1–5). A business scenario needs one case with real data, conditions evaluated
on that data, entity state machines, nested execution of called processes, transactions and a
step-by-step trace. Forcing those into `core/sim.ts` would change the semantics that its golden
tests and oracles protect (`docs/ORACLES.md`, `packages/engine/test/golden`).

So the plan is two engines over **one model**, sharing everything below the engine:

- **Reuse:** BPMN parsing (`parse.ts`), the IR as the shape of the flow, structural validation
  (`validateIr`, `bpmn/validate.ts`), outlines and edit ops, layout, SVG rendering, the project
  format and the MCP/CLI scaffolding.
- **New, beside `core/`:** a *business execution engine* (one case, data-driven, deterministic,
  step-able), a *virtual state store*, a *rule/expression evaluator* and *state machines*.
- **Keep:** the DES as the "advanced operational simulation" mode, unchanged.

This is a complementary engine, not a rewrite: the DES is not touched, and both read the same
parsed process.

## 3. Reuse, extend, build new

| Reuse unchanged | Extend | Build new |
|---|---|---|
| DES kernel `core/*` (advanced mode) | IR: add data-aware fields on flows (condition ref), tasks (actions), call activities (contract, mapping) — optional, additive | Business execution engine (case interpreter) |
| bpmn-moddle parse, auto layout, SVG render | `lila:` moddle: additive elements for rule refs, entity actions, contracts (namespace `/1` grows additively per `BPMN_EXTENSION.md`) | Rule / expression language and evaluator (sandboxed, no `eval`) |
| Structural validation `validateIr` | Validation: semantic checks (refs, contracts, state machines, invariants, bounded exploration) | Entity schema + state machines + virtual store with change log |
| Outline ↔ BPMN, edit ops | Project format: implement v3 catalog (entities, rules, state machines, modules, scenarios) per `REPOSITORY_CONTRACT.md` | Versioning, approvals, diff, impact analysis |
| bpmn-js editor, minimap, token animation | MCP server: new tools for model objects, approved versions, scenarios, conformance | Conversational agent with pluggable LLM providers (incl. local) |
| Project folder / `.lila` v1/v2 read + write | Web app: new workspace shell (sidebar / canvas / assistant), Build–Simulate–Review | Conformance contract + adapter runner |
| CLI command structure | CLI: `exec`, `scenario`, `approve`, `diff`, `export-contract`, `conform` | Minimal multi-user server for collaboration (later phase) |

## 4. Backward compatibility to keep

- Open, validate and simulate every v1/v2 project and `.lila` exactly as today (the golden and
  oracle tests must stay green).
- DES results byte-identical for unchanged inputs.
- The 25 existing MCP tools keep their names and inputs; new tools are added beside them.
- BPMN round trip: models stay valid BPMN 2.0; our additions live in `extensionElements` under the
  existing `lila:` namespace (additive), so other tools keep opening them.
- New data lives in the v3 `catalog/` layout; a v1/v2 project upgrades only when the user adds a
  catalog object (an explicit, recorded migration).

## 5. Limits and risks found

- **Branding:** `NOTICE` says the Lila name, character and logos are brand assets with no
  trademark grant. The fork must use its own name and icons; Lila's branding instructions in the
  upstream `AGENTS.md` do not apply to the derived product.
- **bpmn-js licence** requires the visible "Powered by bpmn.io" watermark on the canvas (see
  `THIRD_PARTY_LICENSES.md`). The redesign must keep it visible.
- **Source language:** much of the web app and engine internals are named and commented in Spanish
  (`Modeler.tsx`, `PasoRutas.tsx`, rule comments). New code will be in English; existing code is
  left as is.
- **Web app size:** `App.tsx` is 3,580 lines. The new workspace should be a new shell that reuses
  the editor components, not a rewrite of `App.tsx`.
- **No server:** collaboration, users and approvals need a small self-hostable server. Upstream
  deliberately has none (ADR-018); this is a new component, kept optional for local use.
- **Desktop app:** a macOS Electron target; not run on this Linux machine.
- **Baseline tests:** see `BASELINE.md` (two timeouts under load at the time of writing).

## 6. Licences

Upstream: Apache-2.0 (`LICENSE`, `NOTICE` kept). Runtime dependencies are MIT/ISC/Apache/OFL
(`THIRD_PARTY_LICENSES.md`: bpmn-js MIT + watermark clause, bpmn-moddle, bpmn-auto-layout, fflate,
zod, React, the MCP SDK). All are compatible with commercial, self-hosted distribution. Files under
`examples/bizagi-exports/` are CC BY 3.0 (attribution kept). New dependencies must be on the same
footing: permissive, no paid or mandatory hosted service.

## 7. The 15 requirements against the code

See `REQUIREMENTS_MAP.md` for each requirement's existing code, gaps, files, architecture
changes, dependencies and verification.
