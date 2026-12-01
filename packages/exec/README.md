# @bizmodel/exec

Deterministic single-case business execution and semantic validation (ADR-0001). It reads a
project's BPMN with the upstream `parseBpmn` and the unified business model of `@bizmodel/model`,
runs one case step by step, and checks the model. Simulated human input and external calls are
answered from the scenario and recorded; nothing real is ever performed.

Two entry points:

| Import | Use | `node:*` |
|---|---|---|
| `@bizmodel/exec` | the API below; safe in the browser | never |
| `@bizmodel/exec/node` | `readProjectFiles(dir)`, `loadBusinessProject(dir \| files)`, `writeCatalogObject(dir, object)` | yes |

## Public API (stable)

```ts
import { loadBusinessProject, validateProject, createRun, checkScenario } from '@bizmodel/exec';
import type { BusinessModel, Issue, ValidationReport, Run, RunResult, TraceStep } from '@bizmodel/exec';
```

### `loadBusinessProject(files: ProjectFiles): Promise<BusinessModel>`

`ProjectFiles` is `Record<path, text>` with project-relative POSIX paths: `lila-project.json`,
`processes/<slug>/model.bpmn` (or `model.bpmn` for a version 1 project) and
`catalog/<type>/<id>.json`. In Node, `@bizmodel/exec/node`'s `loadBusinessProject(dir)` reads a
folder. It never throws for a broken model: unreadable files are listed in `model.problems`.

`BusinessModel`:
- `name`, `version` (manifest version read: 1, 2 or 3)
- `processes: Map<processId, ProcessInfo>` — `id` (stable: v3 `processes[].id`, or
  `process-<slug>` for v1/v2), `slug`, `name`, `file`, `bpmnProcessId`, `ir` (upstream
  `ProcessIR`), `types` (element id → BPMN type), `calledElements`, `structural` (upstream
  `validate` result)
- `catalog: ModelCatalog` — maps `modules`, `entities`, `machines`, `rules`, `bindings`,
  `scenarios` (id → object), plus `get(id)`, `moduleOf(id)`, `machineOf(entityId)`,
  `bindingOf(processId)`
- `problems`, `foreign` (catalog files of types this package does not interpret, kept)

### `validateProject(model, options?): ValidationReport`

`{ issues: Issue[], errors, warnings, bounded: { runs, scenarios, variants, maxSteps, label } }`.
Options: `explore` (default `true`), `maxVariants` (default 300), `projectPath` (used in
reproduction commands).

`Issue`: `{ code, severity: 'error' | 'warning' | 'info', location: { object?, process?,
element?, flow?, path?, file? }, message, affected, reproduce, fix }` — what is wrong, which
behaviour it affects, how to see it, and a suggested fix. Issues are sorted errors first.

The exploration is **bounded**: it runs every stored scenario and boundary variants of their
inputs (0, −1, and every integer constant of the scenario and the rules ± 1; empty text; the
other boolean). `bounded.label` says so in words; never present it as exhaustive.

Codes: load (`E-CATALOG-*`, `E-MANIFEST`), upstream structural (`E-NOSOP`, `E-INALCANZABLE`, …),
references (`E-REF-MISSING`, `E-REF-KIND`, `E-DEP-UNDECLARED`, `E-BINDING-ELEMENT`,
`E-BINDING-CALL`, `E-BINDING-DUPLICATE`), expressions (`E-EXPR-*`), rules (`E-RULE-KIND`,
`E-RULE-CYCLE`, `E-RULE-SCOPE`, `W-RULE-DUPLICATE`), machines (`E-MACHINE-STATE`,
`E-MACHINE-TERMINAL`, `E-MACHINE-DUPLICATE`, `W-MACHINE-UNREACHABLE`, `W-MACHINE-DEAD-END`),
`E-TRANSITION-UNKNOWN`, modules (`E-MODULE-CYCLE`), gateways (`E-GATEWAY-UNCOVERED`,
`E-GATEWAY-OVERLAP`, `W-GATEWAY-NO-DEFAULT`), contracts (`E-CONTRACT-INPUT`, `E-CONTRACT-OUTPUT`,
`W-CALLED-ELEMENT`, `W-CALL-UNBOUND`), exploration (`E-SCENARIO-MISMATCH`, `E-SCENARIO-SETUP`,
`E-INVARIANT-VIOLATION`, `W-NO-OUTCOME`, `W-STEP-LIMIT`, `W-GATEWAY-OVERLAP`), and
`W-ID-PREFIX`, `W-EXEC-UNSUPPORTED`, `W-EXEC-MARKER`, `I-UNBOUND-PROCESS`.

### `createRun(model, scenarioId | RunInput, options?): Run`

Nothing runs until you call `step()` or `runToEnd()`. Throws `RunSetupError` (`code`, `message`)
when the run cannot start (unknown scenario or process, an initial store that breaks a
constraint, an input number out of range).

`RunInput`: `{ process, inputs?, initialStore?, humanResponses?, externalResponses?, maxSteps? }`
(the same shape as a stored scenario). `options.maxSteps` overrides the limit (default 1000).

`Run`:
- `step(): TraceStep | undefined` — executes one element; `undefined` once done
- `runToEnd(): RunResult`
- `trace: TraceStep[]` (so far), `done`, `outcome`
- `snapshot(): StoreSnapshot` — entity id → record id → fields (JSON; decimals as text)
- `caseData()` — the top process's case data; `result(): RunResult | undefined`

`TraceStep`: `{ step, frame: { depth, process, processName, module, path }, element: { id,
name, type }, kind: 'start' | 'task' | 'call' | 'return' | 'gateway' | 'join' | 'event' |
'boundary' | 'end', description, decision?: { taken: [{ flow, name, to }], explanation },
explanation, caseChanges: [{ name, before, after }], dataChanges: ChangeEntry[], stateChanges:
ChangeEntry[], external: SimulatedExternalCall[], human: SimulatedHumanInput[], failure?: Failure,
invariantViolations?: InvariantViolation[] }`.

`ChangeEntry`: `{ step, op: 'create' | 'update' | 'delete' | 'transition' | 'undo', entity, id,
before, after, transition?: { machine, id, from, to } }`.

`RunResult`: `{ outcome: 'completed' | 'failed' | 'invariant-violated' | 'step-limit', scenario,
process, steps, failure, invariantViolations, visited, case, store, trace }`. JSON-serializable;
the same inputs give byte-identical `JSON.stringify` output.

### `checkScenario(model, scenarioId): ScenarioCheck`

Runs a stored scenario and compares it with `expected` (`outcome`, `failureCode`, `visited`,
`case`, `store`): `{ scenario, result, passed, mismatches: string[] }`.

### Coding-agent API (EXT-12, EXT-13)

Read views (pure, deterministic): `modelStructure`, `moduleView`, `executableProcess` (steps with
their bindings, flows with conditions, decisions with options, contract, calls), `entitiesView`
(with relationships), `stateMachinesView`, `rulesView` (with `usedBy`), `processContracts` (with
callers), `moduleDependencies` (declared vs used, undeclared uses), `scenariosView`, and
`featureSlice(model, id)`: one process (or entity, machine, rule, binding) plus exactly its
transitive dependencies (closure rule in `src/agent/views.ts`). Unknown ids throw `UnknownIdError`
with the known ids.

Draft changes: `proposeChange(files, operations)` applies `create` / `replace` / `update` /
`delete` operations on catalog objects all or none in memory, validates, and accepts only when no
new error appears. `applyDraftChange(dir, operations, { checks })` (`/node`) writes an accepted
change through `writeCatalogObject`, behind the approval guard: `DEFAULT_APPROVAL_CHECKS` refuse a
folder inside `versions/approved/` and read-only files; an `ApprovalCheck` is
`(target) => reason | undefined`, the hook for the versions store.

Contract and conformance: `buildContract(model)` → canonical `contract.json` (model + executable
view + scenarios with expected outcomes), JSON Schemas, one acceptance case per scenario
(`deriveAcceptanceCases`; expected decisions, committed transitions, net data changes and outputs
come from running the model; a scenario the model does not meet is skipped with the reason).
`compareCase(case, actual, checks)`. In `/node`: `adapterFromSpec('cmd:…' | 'http(s)://…')`,
`runConformance(model, adapter, { scenarios, module, checks })`, `writeConformanceReport`.
How a coding agent uses them: `docs/platform/CODING_AGENTS.md`.

## Execution semantics

- One element per step. The innermost frame runs first (a called process runs to its end before
  other caller branches move); tokens in a frame run first-in first-out; a parallel split queues
  its branches in BPMN outgoing order. An AND join fires when every incoming flow has a token; an
  OR join when no other token of the frame can still reach it.
- Tasks run their bound actions (`create`, `read`, `update`, `delete`, `transition`, `calculate`,
  `validate`, `humanInput`, `externalCall`, `fail`) atomically: on failure their changes are
  undone. Exclusive/inclusive gateways evaluate the condition rules bound to their outgoing flows
  (default flow when none is true; `E-NO-OUTCOME` otherwise). Timers pass at once.
- Call activities with a bound `call` execute the called process in a nested frame with the
  input/output mapping (`result` is the callee's case) and the shared store; its contract is
  checked at start and return.
- Failures: caught by an interrupting error boundary event on the element or an enclosing
  embedded sub-process; otherwise the frame fails, a transaction boundary (`transaction` on the
  call activity binding or on the process binding) is rolled back, and the failure goes up to
  the caller. A `fail` binding on an end event acts as an error end event (the upstream parser
  keeps real error end events out of its profile).
- Invariant rules are checked after every step; a violation ends the run as
  `invariant-violated`.
- `maxSteps` bounds every run (`step-limit`).

## CLI

```
bizmodel exec <project> <scenario> [--json]   # trace of one scenario; exit 1 if it misses its expectation
bizmodel check <project> [--json]             # issues + bounded exploration; exit 1 on errors
bizmodel export-contract <project> --out <dir>  # portable contract (deterministic bytes)
bizmodel conform <project> --adapter cmd:"<command>"|http(s)://… [--scenario <id>]… [--module <id>]
                 [--checks outcome,decisions,transitions,data,outputs] [--timeout <ms>] [--max-output <bytes>]
                 [--out <dir>] [--json]       # exit 1 on any mismatch or adapter error, 2 on bad usage
```

In this repository: `node packages/exec/bin/bizmodel.js check examples/poc-business/shop`. The
`bizmodel` binary of the workspace is `@bizmodel/collab`'s, which runs these two commands too and adds
`version`, `impact`, `regress` and `review` (`packages/collab/README.md`).

## Not yet

Event-based gateways, loop and multi-instance markers (run once), message flows, timers with
time, compensation, and writing v1/v2 projects (catalog objects are written only into v3
projects).
