# Requirements map: EXT-01 … EXT-15 against the Lila code (Phase 0)

Status words: **none** (nothing exists), **partial** (something reusable exists), **reuse** (works
as needed). "Files" are the upstream files to reuse or extend. Status of the *new platform* for
each requirement is tracked in `TRACEABILITY.md`.

| ID | Today in Lila | Status |
|---|---|---|
| EXT-01 Conversational agent | Agents act through MCP/CLI with outlines and typed edit ops; no built-in chat, no LLM client | partial |
| EXT-02 Entities | None; `lila:Input/Output`, `DataObject` are labels only | none |
| EXT-03 State machines | None | none |
| EXT-04 Rules | None; conditions ignored (`W-COND`), branching probabilistic | none |
| EXT-05 Modules | v2 multi-process projects; call activity → `calledElement` link; v3 catalog specified, not built | partial |
| EXT-06 Stateful simulation | DES with replay, play/pause/reset, token animation — aggregate, no data | partial |
| EXT-07 Cross-module execution | Call activity is a timed task; message flows ignored | none |
| EXT-08 Validation | Structural validation with codes (dangling, unreachable, no start/end, endless cycles) | partial |
| EXT-09 Impact analysis | `compare_scenarios` compares DES runs; no model diff | none |
| EXT-10 Versioning | Revision counters in the manifest; folder is git-friendly | partial |
| EXT-11 Collaboration / approval | None (no users, no server) | none |
| EXT-12 MCP | 25 tools on stdio | partial (strong base) |
| EXT-13 Conformance | None | none |
| EXT-14 Exploration | Outline, describe_process, documentation export, RACI | partial |
| EXT-15 Modern UI | Specialist BPMN + simulation UI | partial (reuse editor pieces) |

---

### EXT-01 — Conversational business agent
- **Existing:** `bpmn/outline.ts` (process as JSON steps ↔ BPMN with auto layout), `bpmn/edit.ts`
  (15 ops: add, connect, remove, rename, setType, addLane, setCalledProcess…), MCP `create_process`,
  `edit_process`, `get_process_outline`. These give an agent a safe, structured write path.
- **Missing:** an in-app assistant; LLM provider abstraction (OpenAI-compatible + Ollama/local);
  tool-calling loop over model operations; clarification questions; assumptions / open decisions
  as model objects; "explain before change" on approved baselines.
- **Architecture:** the agent calls the same model operations as the UI, CLI and MCP (one command
  layer). It never executes business logic; it proposes changes that are applied as a reviewable
  change set on a draft.
- **Depends on:** EXT-02–05 (objects to edit), EXT-08 (check its edits), EXT-10 (drafts).
- **Verify:** scripted conversations against a fake LLM that returns fixed tool calls (deterministic
  test); one live test against a local model; assert the resulting model, not the text.

### EXT-02 — Entities and schema
- **Existing:** `lila:AttributeDefinition` (typed custom attributes on BPMN elements) shows the
  pattern; v3 catalog layout (`catalog/<type>/<id>.json`) is specified in `REPOSITORY_CONTRACT.md`.
- **Missing:** entity, attribute, type, default, required, unique, relation, cardinality,
  business id, owning module; ER diagram.
- **Architecture:** catalog objects `entity` with stable ids, technology-neutral types; ER diagram
  rendered from the model (auto layout).
- **Depends on:** project format v3.
- **Verify:** schema unit tests; store rejects unique/required/referential violations in tests.

### EXT-03 — Entity state machines
- **Existing:** none.
- **Missing:** state machine objects (initial, states, transitions with guard rule, actions,
  terminal); process tasks reference transitions, not raw status writes.
- **Architecture:** a `stateMachine` catalog object per entity; the execution engine applies
  transitions through it and rejects invalid ones; validation checks reachability of states.
- **Depends on:** EXT-02, EXT-04 (guards).
- **Verify:** tests for valid/invalid transitions; a diagram rendered from the object.

### EXT-04 — Rules and conditional execution
- **Existing:** none; `conditionExpression` is ignored (`W-COND`).
- **Missing:** an expression language, evaluator, reusable named rules, validations, calculations,
  invariants, cross-module references, explanations.
- **Architecture:** a small, sandboxed, deterministic expression language parsed to an AST and
  interpreted (no `eval`, no JS). Candidate: an existing permissively licensed evaluator if it is
  sandboxed and decimal-safe (to be evaluated in Phase 1: e.g. FEEL implementations, `filtrex`,
  `expr-eval`); otherwise a small own parser. Decimal arithmetic for money.
  Gateways get a rule ref on each outgoing flow; the DES keeps using probabilities.
- **Depends on:** EXT-02.
- **Verify:** rule unit tests with explanations; property tests for determinism; hostile-input
  tests (deep nesting, huge numbers, unknown names).

### EXT-05 — Composable modules
- **Existing:** v2 projects with several processes (`docs/PROJECT_FORMAT.md`), call activity
  `calledElement` + `setCalledProcess` op, double-click navigation in the editor.
- **Missing:** module object (owns processes, entities, rules, machines), explicit dependencies,
  process input/output contracts, shared rule refs, dependency graph view, change tracing.
- **Architecture:** `module` catalog object; every reference is `{module, kind, id}` by stable id
  (rename-safe, per ADR-032 identity rules).
- **Depends on:** EXT-02–04.
- **Verify:** reference-resolution tests; dependency-cycle detection; a renamed object keeps refs.

### EXT-06 — Stateful business simulation
- **Existing:** DES (`core/run.ts simulate`), web replay player (`apps/web/src/replay`), token
  animation (`TokenSim.tsx`), play/pause/reset/scrub UI. Verified running in the browser.
- **Missing:** a single-case interpreter over the IR with data, a virtual store with per-step
  change log, simulated human and external actions (no real side effects), expected vs actual.
- **Architecture:** new `packages/exec` (or `engine/src/exec`) beside `core/`: pure, deterministic,
  step-able (generator / state snapshots), no I/O. The UI reuses the replay/overlay rendering.
- **Depends on:** EXT-02–04.
- **Verify:** golden traces for the POC scenarios; same inputs → identical trace bytes.

### EXT-07 — Cross-module execution
- **Existing:** call activity link only (flattened to a task, `parse.ts` R-PLAN-4).
- **Missing:** nested execution, input/output mapping, shared context and store, parallel branches,
  business events, error paths, transaction boundaries with rollback.
- **Architecture:** the interpreter pushes a call frame for a call activity; the store supports
  savepoints (snapshot/rollback) for transaction boundaries; the trace keeps frame depth so the UI
  can step into and out of a called process.
- **Depends on:** EXT-05, EXT-06.
- **Verify:** POC: product creation calls the auth check; reservation rollback on failure.

### EXT-08 — Intelligent validation
- **Existing:** `validateIr` + `bpmn/validate.ts` (codes E-FLUJO-COLGANTE, E-REF-INEXISTENTE,
  E-INALCANZABLE, E-SIN-START/END, E-GATEWAY-SIN-ARISTAS…), `core/endless.ts` (endless-cycle check),
  `validate-report.ts`.
- **Missing:** semantic checks (missing rule outcomes, gateway without else, invalid transitions,
  contract mismatch, circular module deps, conflicting rules, invariant violation), bounded
  exploration with reproduction steps, explicit "bounded, not exhaustive" labelling.
- **Architecture:** a validation layer over the unified model that reuses the structural checks and
  adds bounded state-space exploration with the execution engine.
- **Depends on:** EXT-02–07.
- **Verify:** one fixture per defect class, expecting its code, location and reproduction.

### EXT-09 — Impact analysis and regression
- **Existing:** `compare_scenarios` (DES results), `json-patch.ts`.
- **Missing:** model diff by stable id, dependency closure of a change, re-running approved
  scenarios and comparing outcomes.
- **Architecture:** a reference graph over the model; diff two versions; affected set = reverse
  closure; regression = re-execute stored scenarios of affected processes.
- **Depends on:** EXT-05, EXT-06, EXT-10, EXT-13 (scenarios).
- **Verify:** POC step 8–10 (suspended-user change flags product and inventory processes).

### EXT-10 — Incremental modeling and versioning
- **Existing:** manifest revisions; canonical, diff-friendly folder layout (byte-stable saves).
- **Missing:** immutable approved versions, drafts from a version, compare, restore, merge.
- **Architecture:** content-addressed snapshots of the model (hash of canonical JSON) stored in the
  project; a draft records its base version; approved snapshots are read-only. Git remains usable
  on the folder but is not required.
- **Depends on:** project format v3.
- **Verify:** approved snapshot hash never changes; edit of approved model is refused.

### EXT-11 — Collaboration and approval
- **Existing:** none (local files only).
- **Missing:** shared access, comments on elements, review states (draft / in review / approved),
  approval record (version hash, approver, time, feedback, validation result), minimal login.
- **Architecture:** a small optional server (Node, SQLite, file storage) hosting projects; the web
  app talks to it; local single-user mode stays.
- **Depends on:** EXT-10, EXT-08.
- **Verify:** API tests: approval references exact hash + validation report; non-owner cannot
  modify an approved version.

### EXT-12 — Extended MCP
- **Existing:** `packages/mcp` (25 tools, stdio, built on `@modelcontextprotocol/server`), shared
  functions with the CLI (`cli-agent-tools.ts`, `project-fs/agent-tools.ts`).
- **Missing:** tools for modules, entities, machines, rules, contracts, dependencies, approved
  versions, scenarios, expected outcomes, diffs, targeted "feature slice" retrieval; draft-only
  writes; portable JSON export.
- **Architecture:** add tools to the same server over the same command layer; writes target drafts
  only; export = canonical JSON bundle + JSON Schema.
- **Depends on:** EXT-02–10, EXT-13.
- **Verify:** MCP client tests (the repo already uses `@modelcontextprotocol/client` in tests).

### EXT-13 — Implementation conformance
- **Existing:** none.
- **Missing:** scenario → acceptance case derivation, conformance contract format, adapter API
  (HTTP / command), comparison report.
- **Architecture:** a technology-neutral JSON contract (initial state, inputs, actions, expected
  decisions, transitions, data changes, outcome); a runner that calls an adapter and diffs results.
- **Depends on:** EXT-06, EXT-07, EXT-10.
- **Verify:** a tiny reference implementation of the POC inventory module (plain TypeScript) that
  passes; a deliberately broken one that fails with a readable report.

### EXT-14 — Exploration and onboarding
- **Existing:** `describe_process`, outline, documentation export (`export_document`, docx/html),
  RACI matrix, annotations.
- **Missing:** cross-module navigation, "why does this rule exist" (rule rationale + source),
  lifecycle views, replay of approved scenarios, Q&A grounded in the model.
- **Architecture:** rationale and provenance fields on model objects; the assistant answers from
  retrieved model slices and cites object ids; approved vs assumption labels.
- **Depends on:** EXT-01, EXT-05, EXT-06, EXT-10.
- **Verify:** Q&A tests that the answer cites real ids; UI navigation test.

### EXT-15 — Modern agent-first UI
- **Existing:** React 19 app, theming (`theme/`, light/dark), bpmn-js canvas, minimap, replay
  overlay, i18n (en/es).
- **Missing:** new workspace shell (left tree / canvas views / right assistant), Build–Simulate–
  Review modes, business vs technical view, scenario forms, timeline.
- **Architecture:** a new shell that embeds the existing canvas and results components; the old
  UI stays reachable as "advanced". bpmn.io watermark stays visible.
- **Depends on:** all model features it shows.
- **Verify:** component tests + browser screenshots at desktop and phone widths, light and dark.
