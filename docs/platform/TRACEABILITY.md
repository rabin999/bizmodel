# Traceability: requirements → implementation → verification

Rule: a row is **done** only after its behaviour is verified by automated tests and by running
it. Phases are from `PLAN.md`.

| ID | Requirement | Phase | Implementation | Verification | Status |
|---|---|---|---|---|---|
| EXT-01 | Conversational business agent | 3 | — | — | not started |
| EXT-02 | Entities and schema | 1 | — | — | not started |
| EXT-03 | Entity state machines | 1 | — | — | not started |
| EXT-04 | Rules and conditional execution | 1 | — | — | not started |
| EXT-05 | Composable modules | 1–2 | — | — | not started |
| EXT-06 | Stateful simulation | 2 | UI part (Phase 3): `apps/web/src/workspace/views/SimulationView.tsx` — one scenario, input form, Run / Play / Pause / Step / Run to end / Reset, plain-language timeline, step inspector (data before → after, record states, decision + explanation, simulated external actions, failure), final records, highlighted path on the diagram; against the planned `createRun` API in `workspace/data/types.ts`. Engine: not started (Phase 2) | UI: `SimulationView.test.tsx` (8 tests, scripted engine), `Workspace.test.tsx`; browser: the running app shows the honest "not available yet" state and opens Advanced. Engine: — | UI done against fixtures; **not usable until `packages/exec` is merged** |
| EXT-07 | Cross-module execution | 2 | — | — | not started |
| EXT-08 | Intelligent validation | 2 | — | — | not started |
| EXT-09 | Impact analysis and regression | 4 | — | — | not started |
| EXT-10 | Incremental modeling and versioning | 4 | — | — | not started |
| EXT-11 | Collaboration and approval | 4 | — | — | not started |
| EXT-12 | Extended MCP | 5 | — | — | not started |
| EXT-13 | Implementation conformance | 5 | — | — | not started |
| EXT-14 | Exploration and onboarding | 3–5 | — | — | not started |
| EXT-15 | Modern agent-first UI | 3 | `apps/web/src/workspace/` (ADR-0005): default shell; project tree; Build / Simulate / Review; Business / Technical over one model; one React Flow diagram (process flow from the BPMN IR, entities, state machines, module dependencies); Build edits through the engine's edit operations; structural validation; assistant panel (plain chat, OpenAI-compatible provider, local key); light / dark themes of one design system; phone layout; old UI under `?advanced` | 60 tests in `apps/web/src/workspace/**/*.test.ts(x)` + `packages/engine/test/bpmn/edit-empty-process.test.ts`; Chromium at 1440×900 and 390×844, light and dark, 0 page errors (`docs/platform/screenshots/`) | partial: shell, flow, editing, validation, Advanced and assistant panel work on today's data; entity / rule / state-machine views and semantic validation wait for the engine merge; assistant tools (EXT-01) not started |
| P0 | Repository verification and assessment | 0 | `docs/platform/*` | `BASELINE.md` (tests + runs) | done |
