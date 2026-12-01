# ADR-0002 — The unified business model lives in the v3 catalog; BPMN stays the flow notation

Status: accepted (Phase 0, 1 Dec 2026).

**Context.** Upstream specified (ADR-032, `docs/REPOSITORY_CONTRACT.md`) but did not build a
version 3 project layout: catalog objects with stable ids under `catalog/<type>/<id>.json`. The
BPMN file holds the flow and diagram; `lila:` extension elements hold documentation-level refs.

**Decision.** Implement v3 and use it for the new objects: `module`, `entity`, `stateMachine`,
`rule`, `processBinding`, `scenario`, `version`, `approval`. BPMN remains the process flow and
its diagram; executable meaning is attached by stable BPMN element id in `processBinding`
(and mirrored as additive `lila:` refs only where other tools benefit). Diagrams, docs,
acceptance tests and contracts are generated from this model.

**Consequences.** v1/v2 projects open unchanged and are upgraded only when a catalog object is
added. Rename-safe references. One source of truth that is machine-readable JSON, diffable in git.

**Rejected.** Putting all business semantics inside BPMN XML (hard to diff, poor for entities and
rules); a separate database as the only store (breaks local, file-based use).
