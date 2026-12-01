# Independent validation report

Validator: an agent that did not build the project. Checked on 2 Dec 2026, branch `work/validate`
from `main` 4ac8d3c8, Linux laptop, Node 22.22.3, fresh `npm ci` and `npm run build`. Each verdict
rests on something run during this check (command, HTTP call, MCP call, browser step). The
project's own `TRACEABILITY.md` was treated as a claim to test. No product code was changed.

Verdicts: **PASS** (the requirement works as asked, shown by a run), **PARTIAL** (works, with a
named gap), **FAIL** (missing or broken). "Not tested" says what was not tried.

Screenshots are in the validator's scratch folder
`/tmp/claude-1000/-home-rabin-Documents-code-projects-stockwatcher/cb87c022-2513-42e8-aece-1a539ca44ab4/scratchpad/v/shots/`
(written as `shots/…` below). They are not committed (this report is the only deliverable), and a
reboot may clear them; every step can be repeated with the commands given.

## Summary

| Item | Verdict | One line |
|---|---|---|
| EXT-01 Conversational agent | PASS | Structured change sets, `ask_user` questions, approved targets refused, explain → confirm → apply enforced; any OpenAI-compatible URL; live local Ollama answered a question. Live *build* with a local model not tested (deferred by owner) |
| EXT-02 Entities | PASS | Types, defaults, required, unique, enum, references and restrict on delete all enforced by the store; ER diagram |
| EXT-03 State machines | PASS | Invalid transition rejected with the allowed ones listed; diagram; guard rules |
| EXT-04 Rules | PARTIAL | Sandboxed decimal language with explanations, data-driven branching (redemption above balance rejected). Gap: a long `1+1+…` chain under the length limit crashes `check`/`exec` with a stack overflow |
| EXT-05 Modules | PASS | Stable ids, declared dependencies, contracts, dependency graph, shared-rule change traced to every module |
| EXT-06 Stateful simulation | PASS | Step / Play / Pause / Resume / Run to end / Reset; per-step data before → after; simulated people and services; expected vs actual; byte-identical reruns |
| EXT-07 Cross-module execution | PASS | Nested calls with mapping, transaction rollback, parallel multi-instance, messages, error paths; the UI follows into the called process |
| EXT-08 Validation | PASS | Endless loop vs valid loop, deadlock, overlapping conditions, contract mismatch, invariant break, each with what / where / affects / reproduce / fix; always "bounded, not exhaustive". Note: contradictory (unsatisfiable) rules are not looked for |
| EXT-09 Impact + regression | PASS | Reverse closure lists Auth, Product, Inventory; regression finds the changed scenario |
| EXT-10 Versioning | PASS | Immutable v1 (read-only files, tamper detected), drafts, diff by id with renames, restore, three-way merge with conflict refusal |
| EXT-11 Collaboration | PASS | Comments, submit / request changes / approve on an exact hash with validation, history, roles over HTTP, approval refused with errors |
| EXT-12 MCP | PASS | 44 tools; feature slice, versions, diff, impact; writes to main / v1 / latest refused; drafts only; portable export |
| EXT-13 Conformance | PASS | Reference implementation 6/6 (exit 0), broken copy fails with exact mismatch lines (exit 1); report says it proves nothing beyond the cases |
| EXT-14 Exploration | PASS | Navigation, "Why this rule?", lifecycle with performing processes, approved replay, history, Q&A citing ids with approved / draft labels |
| EXT-15 Modern UI | PARTIAL | Shell, modes, Business/Technical, timeline, light/dark, 390 px, 0 page errors. Gaps: the Advanced view (kept old simulator) still shows the Lila name and logo; desktop app opens the old editor; new words English only |
| POC demos 1–12 | PASS (12/12) | Demo 1 with a scripted language model (CLI and browser); no live model built the POC |
| Consultant Trade Rewards | PASS | 0 errors / 0 warnings (210 bounded runs), 12/12 scenarios, above-balance and concurrent redemptions rejected, CLI and browser |
| Architecture | PASS | One model (same content hash in CLI, server and browser), engine without UI, AI outside execution, same model through UI / CLI / MCP; Lila projects open and DES output is unchanged and deterministic. Minor: `bizmodel check` on a zipped `.lila` crashes with ENOTDIR |
| Security | PARTIAL | Expression sandbox, path traversal, approved writes, roles, key never printed: all held. Gap: the stack-overflow crash above (availability, not code execution) |
| Licensing and branding | PARTIAL | Apache-2.0 and NOTICE kept, dependencies permissive, bpmn.io watermark visible, no paid service. Gap: Lila name and logo still in the product (Advanced header, favicon, PWA manifest, desktop product name), against the repo's own NOTICE |
| Excluded scope | PASS | No billing, SSO, tenants, marketplace, white-label, orchestration or app generation in the code |
| Automated tests | PASS | Full parallel run: 4,837 passed, 18 failed, all timeouts / speed limits under load (17 in upstream engine, MCP and old-UI tests, 1 timeout in the collab POC e2e); every one passed when re-run; the new business packages pass 365/365 |

## Prioritised gaps to fix

1. **Lila branding in the product** (licensing, EXT-15). `NOTICE` says the Lila name and logos must
   not brand a derived product, yet: the Advanced view header shows "Lila Modeler" with the Lila
   logo (`shots/24-advanced.png`); the browser tab and home-screen icons are the Lila dog
   (`apps/web/public/branding/favicon.ico`, `icon-*.png`, used by `apps/web/index.html`);
   `apps/web/public/manifest.webmanifest` has `"name": "Lila Modeler"`, `"short_name": "Lila"`;
   `apps/desktop/package.json` has `"productName": "Lila Modeler"`. Fix: Bizmodel name and icon
   everywhere; keep the attribution in NOTICE / About.
2. **Expression evaluation can overflow the stack** (EXT-04, security). The parser limits length
   (4,000 chars) and nesting (48 levels) but not the depth of a binary-operator chain. A rule
   `case.quantity > 0 and 1+1+…+1 > 0` (1,981 terms, 3,987 chars) makes `bizmodel check` and
   `bizmodel exec` stop with `bizmodel: Maximum call stack size exceeded` instead of reporting an
   `E-EXPR-LIMIT` issue. Through MCP the same expression was accepted (`propose_model_change`
   `accepted: true`) and `validate_model` reported 0 issues, so the result depends on the process's
   stack. Fix: count chain depth (or evaluate chains iteratively) and refuse with `E-EXPR-LIMIT`.
3. **Live model run of the assistant building a model** (EXT-01, POC 1). Only scripted providers
   have built the POC; a live local model has answered a question (below) but never built one.
   Deferred by the owner; listed so it is not forgotten.
4. **`bizmodel` on a `.lila` archive** (architecture). `bizmodel check examples/pedido.lila` →
   `bizmodel: ENOTDIR: not a directory, scandir 'examples/pedido.lila'`. The business CLI and MCP
   read project folders only; say so in a clear message (as the MCP tools already do).
5. **Contradictory rules** (EXT-08). Overlapping gateway conditions (`W-GATEWAY-OVERLAP`) and
   duplicate rules (`W-RULE-DUPLICATE`) are reported; two validation rules or invariants that can
   never both hold are not looked for. Either add a bounded check or document the limit.
6. **Small UI and wording defects.** After "Add comment" the Review tabs jump to History (the
   comment is saved; re-open Comments to see it). Server message "a editor may not approve".
   `bizmodel chat` prints the "staged" / "refused" lines after the confirmation prompt. CLI text
   shows `update entity-wallet/w-1` without the field values (the UI and JSON have them).
7. **Desktop app and Spanish** (EXT-15). The desktop app still opens the old editor; the new UI
   words are English only.
8. **Traceability is out of date for EXT-05**: it says "partial: no change tracing", but impact
   analysis traces a shared-rule change to every module (EXT-05 below).
9. **Timing-sensitive upstream tests** fail when the whole suite runs in parallel on this laptop
   (§ Tests): 18 timeouts or speed limits, all passing when re-run. Not a functional defect, but
   `npm test` is not reliably green here; consider longer timeouts or a separate speed job.
10. **MCP project paths are not confined**: `project` may be any folder the server process can
   read (`/etc` was scanned until a permission error). Acceptable for a local stdio server; worth
   a root option if the server is ever shared.

---

## Evidence per requirement

Commands run from the repository root; `npx bizmodel` resolves to `packages/collab/bin/bizmodel.js`.

### EXT-01 Conversational business agent — PASS (live build not tested)

- **Natural language → structured changes, clarification, approved baseline protected, explain
  before apply.** A scripted OpenAI-compatible server written for this check
  (`scratchpad/v/fake-llm.mjs`) drove `bizmodel chat` on a copy of the shop approved as v1:
  `printf 'Reservations may not exceed 100 units.\nPer reservation.\ny\n' | npx bizmodel chat <copy> --provider-url http://127.0.0.1:8798/v1 --model scripted`.
  Observed: `upsert_rule` on main → `E-IMMUTABLE … Call create_draft first`; the error went back to
  the model as data; `ask_user` printed the question, what is missing and the options;
  `create_draft` → `upsert_rule` was **staged**; `apply_changes` before `explain_changes` →
  `E-STATE explain the change set first`; `explain_changes` printed the diff, affected modules and
  processes, "6 run, 0 regression(s)", "Approved behaviour is preserved", then
  `Apply these changes to the draft? [y/N]`; after `y` the change was written to the draft only.
  Main and `versions/approved/v1` unchanged (file hash compared).
- **Assumptions / unresolved decisions as model objects**: CTR holds 15 `assumption` and 10
  `decision` catalog objects; the browser e2e shows `record_decision … (open)` cards
  (`shots/e2e/desktop-light-assistant-question.png`).
- **Configurable LLM, local models, no paid service**: `--provider-url` takes any
  OpenAI-compatible URL. Live: `bizmodel ask <shop approved v1> "Why is a reservation above stock
  rejected?…" --target v1 --provider-url http://127.0.0.1:11434/v1 --model qwen3:8b` (local Ollama)
  answered in 3 min 1 s, citing `[rule-stock-sufficient]`, "Sources: rule-stock-sufficient
  (approved)". Without a provider, `bizmodel ask` and the browser assistant say so and list the
  matching model objects with labels and rationale (`shots/17-assistant-noprovider.png`).
- **Key handling**: `BIZMODEL_API_KEY=sk-validator-secret-XYZ` with an unreachable provider →
  `request failed: fetch failed`; the key appeared in neither text nor `--json` output.
- **Browser**: the project's `tools/e2e-workspace.mjs` (scripted provider on the same origin) ran
  against this checkout: 5 build turns, 72 change cards, v1 approved, assistant refused on approved
  content and asked, explanation before apply, v2 approved and merged, "0 page errors".
- Not tested: a live local model building a model (see gap 3).

### EXT-02 Entities — PASS

- Store probe (`scratchpad/v/store-probe.mjs`, the shop catalog in `VirtualStore`): duplicate email
  → `E-CONSTRAINT-UNIQUE`; missing email → `E-CONSTRAINT-REQUIRED`; `role: "king"` →
  `E-CONSTRAINT-TYPE … must be one of "customer", "seller", "admin"`; product with seller "ghost"
  → `E-CONSTRAINT-REFERENCE`; deleting a referenced user → refused; savepoint + rollback undid the
  insert; the entity validation rule `rule-email-format` → `E-VALIDATION-FAILED`.
- Business id (`businessId`), owning `module` and technology-neutral field types are in every
  entity file (e.g. `examples/poc-business/shop/catalog/entity/entity-user.json`).
- ER diagram drawn from the model, with "links to", required and unique tags (`shots/04-er.png`).

### EXT-03 State machines — PASS

- `npx bizmodel exec examples/poc-business/shop scenario-suspend-suspended-rejected` →
  `E-TRANSITION-INVALID: cannot "Suspend" User "u2": it is "suspended", and "Suspend" needs
  "active". Possible from "suspended": "Reinstate", "Close".`
- Initial, terminal, guards ("only when Email verified") drawn in State machines view
  (`shots/05-machines.png`); simulation of transitions in the timeline ("Redemption r-1:
  requested → rejected").

### EXT-04 Rules — PARTIAL

- Data-driven branching: CTR `scenario-redeem-above-balance` (1,001 points, balance 1,000) →
  gateway "Enough points?" took "No", redemption `requested → rejected`. In the shop, changing the
  input of "Reservation above stock rejected" from 5 to 2 in the browser takes the other branch:
  reserved, stock 3 → 1 (`shots/09-sim-qty2.png`).
- Explanations: every decision prints the rule, its sub-terms and values, e.g.
  `case.quantity (5) <= lookup(@entity-stock, case.stockId).available (3) → false`.
- Exact decimals: `0.1 + 0.2 == 0.3 → true`; CTR 25,000.00 × 0.01 → 250 points.
- No AI code: rules are parsed by the project's own interpreter. Hostile inputs refused:
  `constructor.constructor(...)`, `__proto__`, `eval(...)`, `require(...)`, `this`, `globalThis`,
  template strings, assignment, `;`, 61+ digit numbers, division by zero, unknown names, >4,000
  chars, >48 nesting levels; `Object.prototype` not polluted.
- Gap: stack overflow on long operator chains (gap 2).

### EXT-05 Modules — PASS

- Ids are stable strings (`module-auth`, `rule-stock-sufficient`); references use them.
  Renaming a rule and a process in a draft → `version diff` shows `renamed from "Enough stock"`,
  `renamed from "Reserve stock"`, 0 added / 0 removed; `check` 0 errors; `exec` still uses
  `rule-stock-sufficient` under its new name.
- Contracts: renaming Authorize seller's input to `accountId` → `E-CONTRACT-INPUT … does not pass
  required input accountId` at each of the 4 callers.
- Dependency graph on the overview (`shots/01-shop-build.png`).
- Shared-rule change traced: changing `rule-user-can-sell` (Auth) → impact lists Product (direct)
  and Inventory (indirect) with the path (`collab-demo.sh` step 9).

### EXT-06 Stateful simulation — PASS

- All 20 shop and 12 CTR scenarios meet their expectation; each shop scenario run twice with
  `--json` gave byte-identical output.
- Browser (`shots/06`…`10`): scenario picker, editable inputs, Run / Play / Pause / Step / Run to
  end / Reset; Pause stopped at step 1 and stayed there for 1.5 s; Resume finished the case;
  plain-language timeline; step inspector with data before → after ("Available of Stock 3 → 1"),
  record states ("New Reservation, now Held"), "Why" lines, records at the end; changed inputs are
  labelled "not compared with the expected result"; the diagram highlights the current step.
- Simulated people and services: "human input registration (simulated)", "simulated Email
  service: send verification email (not performed)", payout "not performed".

### EXT-07 Cross-module execution — PASS

- `exec … scenario-create-product-suspended`: Create product calls Authorize seller in a
  transaction; the nested check fails; "Transaction of Create product rolled back (1 change
  undone)"; expected failure met. UI breadcrumb "Create product › Authorize seller"
  (`shots/08-sim-suspended-end.png`).
- CTR `scenario-sale-confirmed`: a "sale confirmed" message starts Award points (separate
  instance), timer deadline armed on a simulated clock, wallet 100 → 350.
  `scenario-redeem-concurrent`: parallel multi-instance, the second 600-point redemption rejected
  (instances run in collection order, so "at once" means two arrivals in a fixed order).
- Deadlock and exception paths: see EXT-08. Navigate into and back: "Open process" on a call
  activity; simulation follows the case into the called process and returns.

### EXT-08 Validation — PASS

- Defect fixtures built for this check (`scratchpad/v/defects`, hand-written BPMN + bindings):
  - non-terminating loop (counter never grows) → `E-STEP-LIMIT … the process may loop without end`
    and `W-STEP-LIMIT` with "it happens at step 1000, element inc"; the same loop with `n + 1` →
    no loop issue (valid loop accepted);
  - XOR split into an AND join → `E-DEADLOCK: a join waits for branches that can no longer arrive`;
  - two true conditions on one exclusive gateway → `W-GATEWAY-OVERLAP`; no default →
    `W-GATEWAY-NO-DEFAULT`;
  - incompatible contract → `E-CONTRACT-INPUT` (EXT-05).
- `bizmodel check examples/poc-business/broken-inventory` → `E-INVARIANT-VIOLATION` with what,
  affects, reproduce (`inputs.quantity = 4`, step 2, element reserve) and fix; exit 1. Shop: 0/0,
  exit 0. Every run ends "Bounded check, not exhaustive: N run(s)… Inputs and data outside these
  runs were not tried." Same in the browser (`shots/12-validation-broken.png`).
- Limit: deadlocks and loops are found by running cases (stored + generated), not structurally;
  contradictory rules are not looked for (gap 5).

### EXT-09 Impact + regression — PASS

- `bash examples/poc-business/collab-demo.sh` (exit 0): impact of "suspended users cannot publish"
  → 3 modules, 8 processes with paths, Register / Suspend not affected; regression → 16 run,
  `REGRESSION scenario-create-product-suspended: failed ✓ → completed ✗` (exit 1). Hashes printed
  equal the README's (`9acf0944…`, `aca45a41…`).
- Browser: draft rule change → "Before you apply" dialog with changes, impact, "6 run · 0
  regressions", validation (`shots/14-explain-dialog.png`); Review → Impact / Scenarios before
  and after per scenario (`shots/15-review-regression.png`).

### EXT-10 Versioning — PASS

- Approved v1 files are mode 0444; v1 catalog equals the source byte for byte (`collab-demo.sh`).
- Editing a v1 file outside the tool → `E-TAMPERED: approved version v1 was changed on disk outside
  bizmodel … it is not used`.
- Editing main after approval → status becomes "draft (changed after its last review status;
  review it again)".
- Two drafts change the same rule, approved as v2 and v3; merging v2 fast-forwards; merging v3 →
  `E-CONFLICT … nothing was written`; `--take rule-email-format=theirs` resolves.
- Restore v1 → "main catalog == v1 again" (`collab-demo.sh`). Renames: EXT-05.
- Browser: approve v1 → main read-only "Changes go into a draft"; draft, apply, approve v2;
  revision switcher lists main, v2, v1 (`shots/13`, `16`).

### EXT-11 Collaboration and approval — PASS

- Server (`bizmodel-server serve` on 127.0.0.1:8799, scratch data folder, owner / editor /
  reviewer): no session → 401; wrong password → 401 `E-LOGIN`; owner submits main for review;
  editor approve → 403 `E-FORBIDDEN`; reviewer with a wrong hash → `E-HASH-MISMATCH`; reviewer with
  the right hash → approval record with hash, version v1, approver, role, time, feedback,
  validation summary and bounded label.
- CLI: comments and change requests anchored to `process-publish-product#checkOwner` with revision;
  approval refused while validation has errors (`E-VALIDATION … E-SCENARIO-MISMATCH × 1`);
  approval history with decisions and report ids (`collab-demo.sh`).
- Browser (local mode): broken inventory → "Approval is not possible while validation has errors",
  approve disabled; shop: submit, approve, comment (saved, gap 6), request changes → back to draft.
- Statuses draft / under review / approved shown in the Review panel.

### EXT-12 MCP — PASS

Raw JSON-RPC over stdio to `packages/mcp/bin/lila-mcp.js` (`scratchpad/v/mcp-probe.mjs`), shop
copy approved as v1:
- `tools/list` → 44 tools (25 upstream + 19 business).
- `get_feature_slice process-reserve-stock` → exactly that process, its binding, 4 entities,
  3 machines, 9 rules, 3 modules; also with `ref: v1`.
- `list_model_versions`, `get_model_version v1`, `diff_model_versions v1 → draft`,
  `get_change_impact` (with regression), `simulate_business_case`, `validate_model` all answered.
- `apply_model_change` to `main`, `v1`, `latest` → `E-IMMUTABLE`; to `../../etc` and `v1/../../..`
  → `E-INPUT: not a draft id`; to a new draft → written, v1 file unchanged, main unchanged.
- Hostile operations: a rule `constructor.constructor('return process')().exit(1)` → refused
  (`E-EXPR-NAME`); `id: "__proto__"` → refused by the id pattern.
- Upstream tools cannot touch business projects: `edit_process` on an approved v3 `.lila` →
  "declares version 3; this reader understands versions 1 and 2".
- Portable export: `bizmodel export-contract examples/poc-business/shop --out …` → `contract.json`,
  3 JSON Schemas, 20 acceptance cases, model hash.

### EXT-13 Conformance — PASS

- `bizmodel conform examples/poc-business/shop --module module-inventory --adapter cmd:"node
  examples/poc-business/reference-impl/inventory.ts"` → 6/6 PASS, "CONFORMS on these cases", exit 0.
- Same with `inventory-broken.ts` → 5 pass, 1 FAIL with exact lines (`expected failed, got
  completed`, `entity-stock/s1.available: expected "3", got "-2"`), "DOES NOT CONFORM", exit 1.
- Every report ends "This shows how the implementation behaved on these cases only; it does not
  prove the implementation correct." Whole model against the inventory-only implementation → 10
  errors for the unimplemented auth cases (reported, not hidden).

### EXT-14 Exploration and onboarding — PASS

- Browser: module / process / entity tree; "Why this rule?" → what it says, why it exists
  ("Shop policy: suspended accounts keep their data but cannot act."), used by
  (`shots/26-why-rule.png`); entity lifecycle with "Done by: process-register" and "No process
  performs this transition" (`shots/27-lifecycle.png`); version history (`shots/16-history.png`).
- Q&A: `bizmodel ask` cites ids with labels (draft on main, approved on `--target v1`), with and
  without a provider (EXT-01). Approved replay and citation navigation are in the e2e run
  (`shots/e2e/desktop-light-citation-opened.png`).

### EXT-15 Modern agent-first UI — PARTIAL

- Left tree, centre views (flow, entity relationships, state machines, rules, scenarios,
  simulation, validation, review), right assistant; Build / Simulate / Review; Business vs
  Technical over the same model (Technical adds `bpmn:task · createDraft` etc.,
  `shots/02`/`03`).
- Light and dark at 1440 × 900 and 390 × 844: `scrollWidth == clientWidth` (no sideways scroll),
  dark body `rgb(17,17,19)`; 0 page errors in every browser run of this check and in the e2e run.
- Old operational simulation kept: "Advanced" opens the bpmn-js editor; Run simulation → 30
  replications, results table, replay player (`shots/25-advanced-results.png`).
- Gaps: Lila name and logo in the Advanced view (gap 1); desktop app opens the old editor; new
  words English only (gap 7).

## Proof of concept (12 demonstrations)

| # | Demonstration | Verdict | Evidence |
|---|---|---|---|
| 1 | Agent creates the three modules conversationally | PASS (scripted) | Browser e2e: empty project → POC through the assistant, 5 turns, 72 change cards, 0 page errors; live model not tested |
| 2 | Modules reference each other by stable ids | PASS | Renames keep references (EXT-05); `module-product` depends on `module-auth`, `module-inventory` on `module-product` |
| 3 | Simulator executes connected processes | PASS | `scenario-create-product-suspended` nested call + rollback, CLI and browser |
| 4 | Entity records and states change correctly | PASS | Step inspector "Available of Stock 3 → 1", "New Reservation, now Held"; `pending → active` on register |
| 5 | Invalid operations are rejected | PASS | `E-TRANSITION-INVALID`, `E-INSUFFICIENT-STOCK`, `E-VALIDATION-FAILED`, store constraint errors |
| 6 | Invariant violations are detected | PASS | broken-inventory `E-INVARIANT-VIOLATION` with `inputs.quantity = 4`, CLI exit 1 and browser |
| 7 | Client explores and approves | PASS | CLI, HTTP with roles, browser approve v1 on hash `9acf0944…` |
| 8 | New requirement extends the approved model | PASS | `collab-demo.sh` step 8; browser draft from v1 |
| 9 | Impact analysis lists affected modules | PASS | Auth (direct), Product (direct), Inventory (indirect) |
| 10 | Existing scenarios are revalidated | PASS | 16 re-run, 1 regression flagged, then 0 after the accepted change |
| 11 | Coding agent retrieves the approved model via MCP | PASS | `get_model_version v1`, `get_feature_slice` with `ref: v1` |
| 12 | Application tested against approved scenarios | PASS | reference 6/6 exit 0; broken copy exit 1 |

## Consultant Trade Rewards — PASS

- `bizmodel check examples/consultant-trade-rewards` → 0 errors, 0 warnings, 210 bounded runs.
- 12/12 scenarios meet their expectation (CLI). Above balance (1,001 > 1,000) → rejected with
  "requested points exceed the available wallet balance"; two 600-point redemptions on 1,000 →
  first paid, second rejected; sale confirmed → 250 points, wallet 100 → 350, confirmation 2 days
  later on the simulated clock.
- Browser: opened from the gallery, Simulate "Redemption above the balance" → "As expected",
  light / dark, 1440 and 390 px, 0 page errors (`shots/21-*`, `shots/22-*`).
- Open questions stay visible: 10 decisions, 15 assumptions as catalog objects; placeholder rate
  labelled.

## Architecture — PASS

- **One model as source of truth**: the same content hash `9acf09444cf5…` for the shop in the CLI
  (`version hash`), the server approval and the browser approval. Diagrams are drawn from the
  model; acceptance cases are derived from the scenarios by running the model.
- **Engine independent of the UI**: `packages/exec` runs in the CLI, MCP server, HTTP server and
  browser.
- **AI not responsible for execution**: the agent only calls commands; decisions are made by the
  rule interpreter (traces carry no AI step).
- **Same model through UI, CLI, MCP**: shown above for read, simulate, validate, versions and
  writes.
- **Backward compatibility**: `git diff d5f6f69 HEAD -- packages/engine/src` → one 3-line change
  (`edit.ts`: an empty process gets a `flowElements` array). `lila validate examples/pedido.lila` →
  0 errors, 1 warning `W-MSGFLOW` (as in `BASELINE.md`); `lila run examples/pedido.lila as-is
  --seed 1 --replications 2 --json` twice → byte-identical. Restaurant and Bizagi examples open in
  the new shell and in Advanced. Minor: `bizmodel check` on a `.lila` archive (gap 4).

## Security — PARTIAL

Held:
- Expression sandbox and hostile inputs (EXT-04, EXT-12).
- Path traversal: server project names `..%2F..%2Fetc`, `shop%2F..%2F..%2Fusers.json`, `shop%00`
  → 400 or 404; refs `..%2F..%2F..`, `v1%2F..%2F..` → `E-INPUT`; draft file paths
  `../../../users.json`, `/etc/passwd`, `catalog/../../../../secret.key`,
  `versions/approved/v1/…` → `E-INPUT: not a model file path`; MCP draft ids likewise.
- Approved writes: HTTP PUT to v1 / main / latest → 409 `E-IMMUTABLE` (owner, editor), 403
  (reviewer); MCP and CLI agent refused; v1 files 0444; tampering detected.
- No real external actions: emails, payouts and notifications are recorded "(not performed)";
  conformance command adapter runs without a shell.
- No credentials exposed: passwords stored as scrypt hashes; the test password appeared in no
  server log; the API key appeared in no CLI output.

Gap: the stack-overflow crash (gap 2): no code runs, but a stored expression can stop `check` and
`exec`.

## Licensing — PARTIAL

- `LICENSE` Apache-2.0 kept; `NOTICE` keeps the upstream notice and adds the fork statement;
  `THIRD_PARTY_LICENSES.md` present.
- Dependency licences from `package-lock.json`: MIT 405, ISC 47, BSD 20, Apache-2.0 11,
  BlueOak 9, MIT-0 2, CC0 2, OFL-1.1 2 (fonts), Python-2.0 1, 0BSD 1; MPL-2.0 only in
  `lightningcss` (build tool, dev); WTFPL only in dev tools; `bpmn-js` under the bpmn.io licence
  (watermark required).
- bpmn.io watermark visible where bpmn-js renders (Advanced, `shots/24-advanced.png`); the new
  shell uses React Flow (MIT) and credits it on the welcome screen.
- Self-hostable, no mandatory paid service: everything above ran offline except the optional local
  Ollama call.
- Gap: Lila name and logo in the product (gap 1).

## Excluded scope — PASS

`grep -rIil` over `packages/*/src`, `apps/web/src`, `apps/desktop` (tests excluded) for billing,
stripe, invoice, single sign, saml, oauth, oidc, tenant, marketplace, white-label, kubernetes,
orchestrat, scaffold, codegen → 0 files each. The server has three fixed roles and one data folder
(no tenants); no step of the platform generates application UIs.

## Tests

- `npx vitest run` (whole suite, parallel, while other work ran on the laptop; load average
  7–12 on 8 cores): 308 files, **4,837 passed, 18 failed**, 5 skipped, 505 s. The 18 failures:
  15 × "Test timed out" (5 s / 20 s), 3 × speed assertions (`expected 4670 to be less than 3000`
  ms, `expected 393.5 to be less than 387.8`, `expected 3070 to be less than 3000`), plus 2 vitest
  worker RPC timeouts. All are in upstream engine, upstream MCP `.lila` and old web UI tests, plus
  one in `packages/collab/test/poc.e2e.test.ts` (a timeout).
- The 17 failing files re-run alone: 9 passed; the remaining 8 re-run serially
  (`--no-file-parallelism`) with the laptop quieter: **8/8 files, 131/131 tests passed**.
- The new business packages alone (`packages/model`, `exec`, `collab`, `agent`, `server`,
  `packages/mcp/test/business-tools.e2e.test.ts`, `apps/web/src/workspace`): **38 files,
  365 passed**, 2 skipped (the `LIVE=1` language-model tests), 0 failed.
- Chromium e2e `tools/e2e-workspace.mjs` against this checkout: exit 0, 0 page errors.

## Fixes after validation

Added by the builders on 2 Dec 2026 (branch `work/fixes`); the findings above are unchanged.

| Gap | What changed | Regression test |
|---|---|---|
| 1 Lila branding | Product name and mark are Bizmodel: Advanced header and logo, welcome, About (upstream credit kept as text), favicon and app icons from a new geometric mark (`docs/design/branding/bizmodel-mark.svg`, exported by `tools/generate-icons.mjs`), PWA manifest (`Bizmodel`, theme `#1e3a8a`), desktop `productName`, installer names, window and page titles, theme names (`Lilac Light/Dark`), BPMN `exporter`, document footers. Lila web exports removed from `web/`. Internal package names `@lila-modeler/*`, the `lila` engine CLI, the `.lila` extension and theme ids stay (ADR-0003). bpmn.io watermark kept. Checked in Chromium (welcome, workspace, Advanced: no "Lila" text, only `branding/mark.svg`) | `pwa.test.ts`, `channel.test.ts`, `About.test.tsx`, `installer.test.ts`, `iconos.test.ts` (icons are not the Lila exports), engine `ids.test.ts` |
| 2 Stack overflow | The parser refuses syntax trees deeper than 128 (`MAX_TREE_DEPTH`) with `E-EXPR-LIMIT`, so the CLI, MCP, agent and browser refuse the same expression; the evaluator also turns a host stack overflow into `E-EXPR-LIMIT`. The validator's 1,981-term rule now gives `ERROR E-EXPR-LIMIT … more than 128 operators in one chain or nesting`, exit 1 | `expressions.test.ts`, `validation-fixes.e2e.test.ts` (CLI), `business-tools.e2e.test.ts` (MCP `accepted: false`), `commands.test.ts` (agent) |
| 4 `.lila` archive | `bizmodel check/exec/version/impact/ask` on a `.lila` file: "… is a .lila archive; bizmodel reads a version 3 project folder …"; a missing path: "no project folder at …" | `validation-fixes.e2e.test.ts` |
| 5 Contradictory rules | `bizmodel check` (with exploration) tries each condition, validation and invariant rule that reads plain `case.`/`record.` fields on a bounded grid of boundary values: `W-RULE-NEVER-TRUE` (never true) and `W-RULES-CONTRADICT` (an entity's validations / invariants, or one step's `validate` actions, each true somewhere but never together). Labelled bounded; rules that read stored records are not tried. Shop and Consultant Trade Rewards stay at 0 warnings | `validation.test.ts` (contradictory rules) |
| 6 Small defects | Review keeps the Comments tab after adding a comment; "an editor may not approve"; `bizmodel chat` prints staged / refused lines as they happen (before the prompt); `bizmodel exec` text shows field values (`update entity-stock/s1: available: "3" → "1", reserved: "0" → "2"`) | `Workspace.review.test.tsx`, `server.test.ts`, agent `cli.test.ts`, exec `poc.e2e.test.ts` |
| 8 Traceability | EXT-05 marked done with the change-tracing evidence; EXT-04, EXT-08, EXT-15 rows updated | — |
| 10 MCP paths | Optional `BIZMODEL_MCP_ROOT` confines business project folders (default unchanged) | `business-tools.e2e.test.ts` |

Still open (deferred by the owner): gap 3 (a live local model building a model), gap 7 (desktop
app opening the new shell; Spanish for the new UI words). Gap 9 (timing-sensitive upstream tests
under load) is unchanged.
