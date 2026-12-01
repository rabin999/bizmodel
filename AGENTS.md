# AGENTS.md — Bizmodel (working name)

An agent-native, executable business modeling platform, forked from Lila Modeler
(upstream: https://github.com/AlambritoDito/lila-modeler, git remote `upstream`, Apache-2.0).

## Read first
- `docs/platform/PLAN.md`: phases and current status.
- `docs/platform/ARCHITECTURE_ASSESSMENT.md`: what Lila is, what we reuse, extend and build.
- `docs/platform/REQUIREMENTS_MAP.md`: EXT-01…EXT-15 mapped to the code.
- `docs/platform/TRACEABILITY.md`: requirement → implementation → verification status.
- `docs/platform/adr/`: our decisions (ADR-0001…). Upstream decisions: `docs/DECISIONS.md`.
- Upstream agent notes (Lila branding, history): `docs/upstream/AGENTS.lila.md` — its branding
  rules are Lila's; this product uses its own brand (ADR-0003).

## Architecture (target)
- `packages/engine` (upstream): BPMN parse → IR, structural validation, outlines, edit ops,
  project format, DES simulator (advanced operational mode). Do not change DES semantics.
- `packages/model` (new, Phase 1): the unified business model (modules, entities, state machines,
  rules, bindings, scenarios), expression evaluator, virtual store. Pure, no I/O.
- `packages/exec` (new, Phase 2): deterministic single-case execution engine and semantic
  validation. Depends on `engine` (parse/IR) and `model`; never on the UI.
- `packages/collab` (Phase 4, ADR-0006): versions (content hash), drafts, diff, impact, regression,
  merge, reviews; the `bizmodel` CLI. `packages/server`: the optional server over it (Node built-ins).
- `packages/agent` (Phase 3, ADR-0008): the command layer over drafts, the conversational agent
  (OpenAI-compatible tool calling, scripted `FakeProvider` for tests) and model Q&A; `bizmodel ask|chat`.
- `packages/mcp` (upstream, extended Phase 5), `apps/web` (new shell Phase 3).
- One command layer mutates drafts; UI, CLI, MCP and the AI agent all go through it. The agent
  proposes; deterministic code executes and validates.

## Conventions
- English for new code, comments and docs. Existing Spanish upstream code is left as is.
- TypeScript strict, ESM, Node ≥ 22. Tests with vitest next to the package (`test/`).
- Determinism: no `Math.random`, `Date.now` or I/O inside model/exec; same inputs → same bytes.
- Money and quantities in business rules use decimal arithmetic, never binary floats.
- Stable ids (`<kind>-<random>`) are the only keys; names are labels.
- Approved versions are immutable; every change creates or edits a draft.
- Simulated external actions never perform real side effects.
- Treat model expressions, imported files and agent output as untrusted: no `eval`, no dynamic code.
- Keep upstream behaviour green: run `npm test` before a commit (baseline in
  `docs/platform/BASELINE.md`: 2 known speed-limit failures on slow machines).
- Keep the "Powered by bpmn.io" watermark visible on every canvas (bpmn-js licence).
- Mark a requirement done only after verifying real behaviour; no mocked UI standing in for logic.
- Add an ADR for every significant decision; update `TRACEABILITY.md` with each delivered piece.
