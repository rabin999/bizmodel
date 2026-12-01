# ADR-0001 — A complementary business execution engine beside the DES

Status: accepted (Phase 0, 1 Dec 2026).

**Context.** Lila's engine (`packages/engine/src/core`) is a discrete-event simulator: stochastic
arrivals, probabilistic branching, resources, calendars and aggregate metrics over replications.
It ignores flow conditions (`W-COND`), flattens call activities to timed tasks (R-PLAN-4),
ignores message flows (`W-MSGFLOW`) and carries no case data. Its behaviour is pinned by golden
and oracle tests.

**Decision.** Add a separate, deterministic, single-case execution engine (`packages/exec`) that
reads the same parsed BPMN (`parseBpmn` → IR) plus the business model (entities, rules, state
machines, bindings). Leave the DES unchanged as the advanced operational mode.

**Consequences.** One model, two engines with different questions ("what happens to this case" vs
"how long and how busy"). No regression risk to DES results. Shared code: parsing, IR,
structural validation, outlines, edit ops, rendering, project format.

**Rejected.** Extending `core/sim.ts` with data and conditions (would change protected semantics
and mix two execution models); replacing it (loses verified capability); an external BPMN engine
such as a workflow runtime (production orchestration is out of scope, and it would execute side
effects rather than simulate them).
