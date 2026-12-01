# ADR-0007: Coding-agent access and implementation conformance

Status: accepted (Phase 5 core, 1 Dec 2026).

**Context.** Coding agents must read the approved model, change it only through drafts, and check
an application against the approved behaviour (EXT-12, EXT-13). Some agents speak MCP and some do
not. Applications are written in any technology.

**Decision.**

1. **The same MCP server, more tools.** The 25 process tools stay as they are. 19 business-model
   tools are added to the same process (`packages/mcp/src/business-tools.ts`). They call
   `@bizmodel/exec` for the views, the slice, validation and simulation, and
   `@bizmodel/collab` for versions. Read tools take `ref` (main, `v<N>`, `latest`, a draft id).
2. **Writes reach drafts only, through the versions store.** Changes are structured operations
   (`create` / `replace` / `update` / `delete`, with `baseRevision`). They are applied all or none,
   validated, and accepted only when they add no new error. They are written only by
   `applyModelChange` (collab), which writes through `Repository.writeDraftFile` /
   `deleteDraftFile`. That is the store's own immutability check, so there is no second guard to
   keep in step. There is no approve tool: approval stays a person's act.
3. **The feature slice has a stated closure rule** (`featureSlice` in `packages/exec/src/agent/views.ts`).
   A process brings its binding. A binding brings what it names, and called processes recursively.
   An entity brings the entities it references, its validations, its machine and its scoped
   invariants. A rule brings what its expression names. An unscoped invariant comes in when it reads
   an entity that is already in the slice. Modules and scenarios are not followed.
4. **The engine is the oracle.** Acceptance cases are derived by running the model on each scenario.
   A case is derived only when that run meets the scenario's own expectation. A case carries the
   committed transitions and the net data changes, not the engine's internal step log. So an
   implementation is free in how it works inside and is judged on observable behaviour: outcome,
   failure code, decisions, state transitions, final records and outputs.
5. **Adapters are a process boundary.** A command runs without a shell, with the case on stdin,
   under a time limit and an output size limit. HTTP is a POST with the same limits. Model data
   never reaches a command line.
6. **Portable export** is canonical JSON (keys sorted, no timestamps) with JSON Schemas generated
   from the same zod schemas the runner uses to read results.

**Consequences.** An agent without MCP gets the same information from `bizmodel export-contract`.
`bizmodel conform --target v<N>` is the regression check against approved behaviour. A pass means
"these cases behaved as the model does". The report says so and never claims more.
