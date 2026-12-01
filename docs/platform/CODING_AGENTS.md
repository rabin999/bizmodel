# Coding agents: reading the model, building to it, checking the result

This is for a coding agent (or a developer) who implements an application from a Bizmodel business
model. There are three parts:

1. **Read the model**: through MCP (EXT-12), or from a portable export when the agent has no MCP.
2. **Change it**: only through structured operations on a **draft**. Approved versions never change.
3. **Check the application**: run the acceptance cases derived from the model's scenarios against
   the application, through a command or an HTTP endpoint (EXT-13).

The engine is the oracle. Expected values come from running the model on its scenarios with the
deterministic engine. A conformance report says which cases were executed and what differed. It is
**not** a proof that the application is correct beyond those cases. Never present generated code as
correct because it passed.

All examples use the proof-of-concept project `examples/poc-business/shop` (synthetic data). Run
`npm run build` once first. `bizmodel` is `node packages/collab/bin/bizmodel.js`.

Versions come from the versions store (ADR-0006, `@bizmodel/collab`). The project folder is the
main model. `versions/approved/v<N>/` holds the immutable approved snapshots, each checked against
its content hash before use. `versions/drafts/<draft-id>/` holds the editable drafts. A coding agent
should build to an **approved version**, not to whatever the main folder holds today.

## 1. Read the model through MCP

The server is the existing stdio MCP server (`lila mcp`, or `lila-mcp`). Register it as
`docs/MCP.md` shows. Besides its 25 process tools it has 19 business-model tools. Each takes
`project`: the path of a version 3 project **folder**. The read tools also take `ref`: `main`
(the default), `v<N>`, `latest` or a draft id.

| Need | Tool |
|---|---|
| Which versions exist (approved, drafts) | `list_model_versions` |
| An approved version's record and model, by number or content hash | `get_model_version` |
| What changed between two versions | `diff_model_versions` |
| What a change affects, and approved scenarios re-run | `get_change_impact` (`regression: true`) |
| What is in the project | `get_model_structure` |
| One module, what it owns, what it uses | `get_module` |
| A process as steps with their bindings, flows with conditions, decisions | `get_executable_process` |
| Entities and relationships | `get_entities` |
| State machines | `get_state_machines` |
| Rules and who uses them | `get_rules` |
| Process inputs/outputs and who calls them | `get_process_contracts` |
| Cross-module dependencies (declared and used) | `get_module_dependencies` |
| Scenarios, expected outcomes, acceptance cases | `get_business_scenarios` (`acceptance: true`) |
| Validation issues | `validate_model` |
| Only what one feature needs | `get_feature_slice` |
| Try a case | `simulate_business_case` |
| Change the model | `create_model_draft`, `propose_model_change`, then `apply_model_change` on the draft |

**Start from the approved version.** `list_model_versions` shows the versions. Pass
`ref: "latest"` (or `v<N>`) to every read tool, so that you read the model the client approved.

**Then take the feature slice.** To implement "reserve stock", ask for its slice instead of the
whole model. It holds the process and exactly what it depends on, transitively: called processes,
bindings, contracts, entities (with the entities their references point at), their state machines,
validations and invariants, and the rules the expressions name. Nothing else. `reasons` says why
each object is in it. This is the real answer on the POC:

```json
{ "name": "get_feature_slice", "arguments": { "project": "shop", "ref": "latest", "id": "process-reserve-stock" } }
```

```
processes:     process-reserve-stock
entities:      entity-product, entity-reservation, entity-stock, entity-user
stateMachines: state-machine-product, state-machine-reservation, state-machine-user
rules:         rule-email-format, rule-email-verified, rule-price-positive, rule-product-publishable,
               rule-published-has-price, rule-quantity-positive, rule-reserved-matches-holds,
               rule-stock-never-negative, rule-stock-sufficient
modules:       module-auth, module-inventory, module-product
```

The product and user entities are in it because a stock record references a product, and a product
references its seller. `rule-user-active` is not in it, because reserving stock never checks the user.

**Try cases before you write code.** `simulate_business_case` runs a stored scenario or an ad-hoc
case and returns the trace: each step, the decision taken and why, data and state changes. For
example, `{ "scenario": "scenario-reserve-above-stock", "trace": false }` gives `outcome: failed`,
`failure.code: E-INSUFFICIENT-STOCK`, `visited: [StartEvent, checkQuantity, enough, reject]` and
`expectation.passed: true`.

### Changing the model: drafts only

`propose_model_change` takes a list of operations and applies them in memory, all or none:
`create` (a new object), `replace` (the whole object), `update` (`set` / `unset` top-level fields)
and `delete`. It validates the result and returns each object before and after, the issues the
change adds and removes, and `accepted`. A change is accepted only when it is well formed and adds
no validation error. `baseRevision` refuses an operation if the object changed since you read it.
Free text is never accepted.

Changes go into a **draft**. `create_model_draft` makes one from an approved version (default
`latest`). `apply_model_change({ project, draft, operations })` does the same as propose on that
draft and then writes the accepted change into it. Each file goes through the versions store's
draft writer (`applyModelChange` in `@bizmodel/collab/node`, using `Repository.writeDraftFile` and
`deleteDraftFile`). This is the store's real immutability check, checked before the first write:

- the main model is refused (`E-IMMUTABLE`; it changes only by merging or restoring an approved
  version);
- an approved version is refused (`E-IMMUTABLE`), and so is a closed draft that was already approved;
- a draft under review is refused (`E-STATE`) until it is set back to draft;
- a hand-edited approved version is refused even for reading (`E-TAMPERED`).

Real answer: `apply_model_change` with `draft: "v1"` gives
`apply_model_change: E-IMMUTABLE: v1 is an approved version and never changes; create a draft from it (create_model_draft) and change the draft`.

Agents edit with the role `editor` (`createServer({ actor })`, or the default from `BIZMODEL_USER`).
An editor can change drafts but cannot approve them. There is no approve tool: approving is a
person's job (`bizmodel version approve`, or the review UI).

Project folders: by default the business tools open any folder the server process can read
(fine for a local stdio server). Set `BIZMODEL_MCP_ROOT=/path/to/projects` to confine them to one
folder: a project outside it (symbolic links resolved) is refused with "outside the allowed
project root". The upstream `.bpmn` / `.lila` tools are not confined by it.

`diff_model_versions` and `get_change_impact` show what a draft changes compared with its approved
base. With `regression: true`, the approved scenarios are run again on the draft.

## 2. Read the model without MCP: the portable export

```
bizmodel export-contract shop --target latest --out shop-contract      # an approved version
bizmodel export-contract examples/poc-business/shop --out shop-contract # the folder as it is
```

With `--target` (`v<N>`, `latest`, `main` or a draft id), the version is resolved through the
versions store, and an approved version is checked against its content hash first. `contract.json`
then records it in `source`, for example
`"approved version v1 (content hash 9acf09444cf5…)"`. The same version always gives the same bytes.

```
Wrote 24 file(s) to shop-contract: contract.json, its schema, 20 acceptance case(s).
Model hash: 008ba5ee8b5ceed15901d7d85c49811f5d1e5224612da785abcb3c7c0e0205ac
```

| File | Content |
|---|---|
| `contract.json` | `model` (modules, entities, state machines, rules, bindings, scenarios, processes), `executable` (every process's executable view, contracts with callers, relationships, module dependencies), `scenarios` (each with its expected outcome and its acceptance case), `modelHash`, load `problems` |
| `contract.schema.json` | JSON Schema (draft 2020-12) of `contract.json` |
| `acceptance/<scenario-id>.json` | one acceptance case per scenario |
| `acceptance-case.schema.json` | JSON Schema of an acceptance case |
| `actual-result.schema.json` | JSON Schema of what the application reports for a case |

The bytes are deterministic. Object keys are sorted, there is no timestamp, and the same model gives
the same files. A scenario that the model itself does not meet gets no case. Its entry says why in
`skipped`. Exporting again into the same folder replaces the old cases. A folder holding other
files is refused.

## 3. Check the application: conformance

### The acceptance case (input to the application)

Every case is plain JSON with no technology in it:

- `action`: the business action, which is the process to run with its `inputs`;
- `initialState`: the records before the action (entity id → record id → fields). Numbers and
  decimals are decimal text. `state` is the state-machine state;
- `entities`: the field types of each entity involved, its business id and its state machine;
- `humanResponses`, `externalResponses`: the answers of simulated people and systems;
- `expected`: `outcome` (`completed`, `failed`, …), `failureCode`, `decisions` (gateway id, the flow
  taken), `transitions` (committed state transitions in order; rolled-back ones are left out),
  `dataChanges` (net record changes: create, update with the changed fields, delete), `outputs`;
- `derivation`: how the expected values were obtained (`model-execution`, `modelHash`).

Gateway and flow ids come from the executable view (`get_executable_process`, or
`contract.json` → `executable.processes[].decisions`).

### The actual result (output of the application)

```json
{
  "outcome": "failed",
  "failureCode": "E-INSUFFICIENT-STOCK",
  "decisions": [{ "decision": "enough", "taken": ["Flow_enough_reject"] }],
  "transitions": [],
  "finalState": { "entity-stock": { "s1": { "stockId": "s1", "productId": "p1", "available": "3", "reserved": "0" } }, "…": {} },
  "outputs": {}
}
```

`finalState` lists every entity of `initialState`, plus every entity the case creates records in. The
runner compares numbers and decimal fields by value (`2`, `"2"` and `"2.0"` are equal). It compares
everything else exactly. A section the application does not report fails its check. It never passes
silently. To compare fewer things, choose them with `--checks`.

### Adapters

- **Command**: `--adapter cmd:"node my-impl.js"`. The command line is split into words without a
  shell, so nothing in it is expanded. It runs once per case. The case JSON goes to stdin, and the
  result JSON is read from stdout. Model data only ever travels on stdin. It never reaches the
  command line, the environment or a shell. Limits: `--timeout` (default 10,000 ms; after that the
  process is killed) and `--max-output` (default 1 MiB). A non-zero exit, output that is not JSON,
  or JSON of the wrong shape is reported as an error for that case.
- **HTTP**: `--adapter http://localhost:8080/conformance`. Each case is POSTed as JSON, and the
  response body is the result. The same limits apply, a non-2xx status is an error, and redirects
  are refused.

### Running it

```
bizmodel conform <project> [--target <ref>] --adapter cmd:"…"|http(s)://… [--scenario <id>]… [--module <id>]
                 [--checks outcome,decisions,transitions,data,outputs] [--timeout <ms>]
                 [--max-output <bytes>] [--out <dir>] [--json]
```

The command writes `conformance-report.md` (readable) and `conformance-report.json` into `--out`
(default `conformance-report/`). Exit codes: 0 when every selected case passed, 1 on any mismatch,
adapter error or empty selection, 2 on bad usage.

**Regression against an approved version**: `--target v<N>` (or `latest`) takes the cases from
that approved version's scenarios. With no `--scenario`, every one of them runs. The report names
the version and its content hash. Real run on a copy of the shop approved as v1:

```
$ bizmodel conform shop --target v1 --module module-inventory \
    --adapter cmd:"node examples/poc-business/reference-impl/inventory-broken.ts"
# Conformance report: Shop (proof of concept)

Model: approved version v1 (content hash 9acf09444cf5bd9d5da384ebf1b4984e33f93f2b15f50c4310226735e3a1301d)
…
Result: 6 case(s): 5 passed, 1 failed, 0 error(s).
Verdict: DOES NOT CONFORM.
(exit 1)
```

### Proof on the POC (real output)

`examples/poc-business/reference-impl/inventory.ts` is a small hand-written TypeScript
implementation of the inventory module and of product creation. `inventory-broken.ts` is the same
file with the stock check removed on purpose.

```
$ bizmodel conform examples/poc-business/shop --module module-inventory \
    --adapter cmd:"node examples/poc-business/reference-impl/inventory.ts"
Result: 6 case(s): 6 passed, 0 failed, 0 error(s).
Verdict: CONFORMS on these cases.
(exit 0)

$ bizmodel conform examples/poc-business/shop --module module-inventory \
    --adapter cmd:"node examples/poc-business/reference-impl/inventory-broken.ts"
Result: 6 case(s): 5 passed, 1 failed, 0 error(s).
Verdict: DOES NOT CONFORM.
- FAIL scenario-reserve-above-stock (Reservation above stock rejected; process process-reserve-stock)
    [outcome] outcome: expected failed, got completed
    [outcome] failure code: expected E-INSUFFICIENT-STOCK, got none
    [decisions] decision 1: expected enough → [Flow_enough_reject], got enough → [Flow_enough_reserve] in process-reserve-stock
    [data] entity-reservation/r1: expected no record, but the implementation has {"reservationId":"r1","stockId":"s1","quantity":"5","state":"held"}
    [data] entity-stock/s1.available: expected "3", got "-2" (initially "3")
    [data] entity-stock/s1.reserved: expected "0", got "5" (initially "0")
(exit 1)
```

Every report ends with what was executed, for example: *"Executed 6 acceptance case(s) derived
from the model's scenarios against command ["node","…/inventory.ts"] …; it does not prove the
implementation correct."*

## A coding agent's loop

1. `list_model_versions`, then use `ref: "latest"` (the approved model) from here on.
2. `get_feature_slice` for the feature, then `get_executable_process` for each process in it.
3. `get_business_scenarios` with `acceptance: true` for the cases the code must pass.
4. Write the code, plus a thin adapter: read a case on stdin and print the result.
5. `bizmodel conform … --target latest --scenario <id>` while working, then the whole module,
   then everything.
6. If the model needs to change: `create_model_draft`, then `propose_model_change`, then
   `apply_model_change` on the draft. Check `get_change_impact` with `regression: true`, and leave
   the approval to a person. Never edit an approved version, and never edit catalog files by hand.
