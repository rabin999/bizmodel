# Implementation plan

Working name: **Bizmodel** (independent of the Lila brand; final name open). Status (1 Dec 2026): Phases 0–2 done
(`packages/model`, `packages/exec`, `bizmodel exec|check`, POC in `examples/poc-business/`). Phase 3 done: command
layer, business agent and Q&A (`packages/agent`, ADR-0008) and the workspace shell (ADR-0005) with the assistant
wired in the browser (ADR-0009). Phase 4 done: versions, review and approval (`packages/collab`, `packages/server`,
ADR-0006) mounted in Review mode, local single-user (history saved inside the project) and team mode on one origin
(`npm run dev:team`). Phase 5 core (coding-agent MCP tools, portable export, conformance) done
(`docs/platform/CODING_AGENTS.md`). Final UI pass (`work/uifinal`): Build editors through the command layer,
exploration (navigation, lifecycle, why-this-rule, approved replay, version switcher), swimlane diagram style,
Chromium e2e of the POC (`tools/e2e-workspace.mjs`). Engine events (ADR-0010) and the Consultant
Trade Rewards case done (2 Dec 2026). Independent validation done and its gaps fixed (2 Dec 2026,
`VALIDATION.md` § Fixes after validation). Open (deferred by the owner): Spanish for the new UI
words, desktop app still opens the old editor, a live run of the assistant building a model with a
local model; the upstream landing page `site/index.html` still describes Lila Modeler (not part of
the product; replace or drop before publishing Pages).

Each phase ends with a usable, tested increment and a commit. A requirement is marked done in
`TRACEABILITY.md` only after its behaviour is verified by tests and by running it.

## Phase 0 — Repository verification ✅
Clone, run, test, assess. Output: `ARCHITECTURE_ASSESSMENT.md`, `REQUIREMENTS_MAP.md`,
`BASELINE.md`, ADR-0001…0003, this plan, `AGENTS.md`.

## Phase 1 — Executable business foundation ✅
New package `packages/model` (pure TypeScript, no I/O, no UI):
1. **Unified model schema** (zod, versioned `modelFormat: 1`): `module`, `entity`, `stateMachine`,
   `rule`, `processBinding` (BPMN element id → actions/conditions/contract), `scenario`. Stable ids
   (`<kind>-<random>`), names are labels. Stored as v3 catalog objects (`catalog/<type>/<id>.json`,
   per `docs/REPOSITORY_CONTRACT.md`).
2. **Expression and rule language**: pick or write a sandboxed evaluator (ADR to record the
   choice); decimal arithmetic; every evaluation returns value + explanation.
3. **Entities and virtual store**: in-memory tables with required/unique/reference checks,
   snapshots, savepoint/rollback, an append-only change log per step.
4. **State machines**: transition apply/reject with guard rules and actions.
- Tests: schema, rules (incl. hostile input), store constraints, transitions.
- Exit: the Auth/User entity + state machine can be exercised from a unit test and a CLI command.

## Phase 2 — Connected execution and validation ✅
New package `packages/exec`:
1. **Case interpreter** over the parsed BPMN IR + bindings: start → tasks (actions: create, read,
   update, delete, transition, calculate, simulated human input, simulated external call) →
   gateways evaluated by rules → end. Step-able; emits a trace (step, frame, decision with
   explanation, data changes, state changes).
2. **Call activities execute** the called process with input/output mapping, shared store, frames.
   Parallel (AND) branches in a fixed deterministic order; error boundary/end → failure path;
   transaction boundary = savepoint + rollback.
3. **Semantic validation**: references, contracts, gateway outcome coverage, state machine
   reachability, module dependency cycles, invariants after each step, bounded exploration of
   input combinations with reproduction steps (always labelled *bounded*).
4. CLI: `bizmodel exec <project> <scenario>`, `bizmodel check <project>`.
- Exit: POC core — Auth, Product, Inventory modules modeled as files; scenarios for register →
  verify → activate, suspended user blocked from creating a product, reservation above stock
  rejected, release stock, negative stock invariant caught. Golden traces committed.

## Phase 3 — Agent and modern interface
1. Command layer shared by UI / CLI / MCP / agent (one place that mutates a draft).
2. Assistant: LLM provider interface (OpenAI-compatible HTTP covers OpenAI, OpenRouter, vLLM,
   LM Studio, Ollama); tool calls = model commands; clarification questions; assumptions and open
   decisions as model objects. Works without any key (assistant off, everything else works).
3. New workspace shell in `apps/web`: left tree, central views (flow, ER, state machine, rules,
   simulation, validation, changes), right assistant; Build / Simulate / Review modes; business
   and technical views over the same model; simulation timeline with data inspector. Existing
   Lila UI reachable as "Advanced". bpmn.io watermark kept.
- Exit: POC step 1 (modules created conversationally, via a scripted fake LLM in tests and one
  live local-model run).

## Phase 4 — Incremental collaboration
1. Immutable approved versions (content hash), drafts from a version, diff by stable id,
   restore, merge (three-way by id).
2. Impact analysis (reverse reference closure) + regression (re-run approved scenarios, diff
   outcomes).
3. Optional small server (Node built-ins, JSON files in a data folder instead of SQLite, ADR-0006): projects, users (email + password, minimal roles:
   owner, editor, reviewer), comments on elements, review states, approval records (version hash,
   approver, time, feedback, validation report id). Local single-user mode remains.
- Exit: POC steps 7–10 (client approves; "suspended users cannot publish products" extends the
  approved model; impact lists Product and Inventory; old scenarios re-run).

## Phase 5 — Coding agent integration (core done; UI deferred)
1. MCP: new tools (list modules, get feature slice, get approved version, get scenarios and
   expected outcomes, diff versions, propose/validate/simulate draft). No writes to approved
   versions.
2. Portable export: one JSON bundle + JSON Schema + generated acceptance scenarios.
3. Conformance: contract format, adapter (HTTP and command-line), runner, report; a reference
   inventory implementation that passes and a broken one that fails.
- Exit: POC steps 11–12; then start the Consultant Trade Rewards model as the first real case.

## Remaining work (owner, 1–2 Dec 2026), in this order

1. Final UI pass (branch work/uifinal): assistant that edits the model, Review screens, minimal editing of rules/entities/scenarios, cross-module exploration; Stripe-style React Flow diagrams without the attribution watermark; then 5 screenshots in `docs/screenshots/` added to the README and pushed.
2. ✅ Engine (2 Dec 2026, ADR-0010): the case engine runs timers on a simulated clock (intermediate, boundary interrupting / non-interrupting, scenario `startAt`, task `durations`, timed `messages`), event-based gateways, standard loops and multi-instance (sequential / parallel), messages between processes by name and correlation key (message start events, mailbox, bounded "never arrives"), and compensation (throw, or a failing transaction, in reverse order); validation reports misuse of each; POC golden traces unchanged (`packages/exec/test/events.test.ts`).
3. ✅ Consultant Trade Rewards model (2 Dec 2026, `examples/consultant-trade-rewards/`): dealer submits a sale, sale validated, consultant account verified, consultant confirms (7-day placeholder deadline), reward points calculated (decimal rule, placeholder rate), wallet updated; a redemption above the wallet balance is rejected, exactly the balance is paid, two at once → the second rejected. Built through the agent's command layer; `bizmodel check` 0 errors, 0 warnings (bounded), 12/12 scenarios meet their expectation; 10 open decisions and 15 assumptions recorded for the client; in the web gallery.
4. ✅ Independent validation (2 Dec 2026, `VALIDATION.md`): an agent that did not build the work checked EXT-01 to EXT-15 and the 12 proof-of-concept demonstrations for real (CLI, MCP, browser). Fixed after it (branch work/fixes): Bizmodel branding in the product (no Lila name or dog), expression tree depth bounded (`E-EXPR-LIMIT` instead of a stack overflow), a clear message for a `.lila` archive, a bounded check for rules that can never hold (alone or together), small UI / CLI / server wording defects, an optional MCP project root (`BIZMODEL_MCP_ROOT`). Still open: Spanish for the new UI words, the desktop app opening the new shell, a live local-model build (deferred by the owner).

## Proof-of-concept checklist (the 12 demonstrations)
| # | Demonstration | Phase |
|---|---|---|
| 1 | Agent creates the three modules conversationally | 3 |
| 2 | Modules reference each other by stable ids | 1–2 |
| 3 | Simulator executes connected processes | 2 |
| 4 | Entity records and states change correctly | 2 |
| 5 | Invalid operations are rejected | 2 |
| 6 | Invariant violations are detected | 2 |
| 7 | Client explores and approves | 4 |
| 8 | New requirement extends the approved model | 4 |
| 9 | Impact analysis lists affected modules | 4 |
| 10 | Existing scenarios are revalidated | 4 |
| 11 | Coding agent retrieves the approved model via MCP | 5 |
| 12 | Application behaviour tested against approved scenarios | 5 |
