# Proof of concept: connected business modules

Synthetic data only. Two projects in the version 3 layout (`lila-project.json`,
`processes/<slug>/model.bpmn`, `catalog/<type>/<id>.json`):

- `shop/`: three modules that reference each other by stable id.
  - **Authentication & Users** (`module-auth`): register (email unique, pending user, simulated
    verification email, activation), suspend, and `authorize-seller`, which the product
    processes call.
  - **Product management** (`module-product`, depends on auth): create, update, publish and
    deactivate a product; the seller must be active and have a selling role.
  - **Inventory** (`module-inventory`, depends on product): create stock, reserve (rejected above
    the available stock), release; invariants keep stock from going negative.
  - 20 scenarios with expected outcomes, including the failures: duplicate email, suspended user
    creating a product (nested call fails, draft rolled back), reservation above stock, invalid
    transitions.
- `broken-inventory/`: a reservation that does not check the stock. Its scenario passes; `check`
  finds that a quantity of 4 breaks the "stock never negative" invariant.

`outlines/*.json` are the sources of the BPMN files (`node examples/poc-business/build-bpmn.mjs`
after `npm run build`, upstream outline → BPMN with auto layout). `golden/` holds the committed
traces (`npm run golden:update --workspace @bizmodel/exec`); the tests assert them.

```
node packages/exec/bin/bizmodel.js exec examples/poc-business/shop scenario-create-product-suspended
node packages/exec/bin/bizmodel.js check examples/poc-business/shop
node packages/exec/bin/bizmodel.js check examples/poc-business/broken-inventory
```

## Incremental collaboration (POC steps 7–10, Phase 4)

`changes/suspended-cannot-publish/` holds a new requirement for the approved shop, as catalog files
to copy into a draft: *suspended users cannot publish products; they may keep preparing them*.

- `step-1/`: `rule-user-can-sell` now lets suspended sellers through Authorize seller (new
  `rule-user-suspended`); Publish product checks the new `rule-seller-not-suspended` (a Product
  rule that reads Auth's user records); new scenario `scenario-publish-suspended-rejected`.
- `step-2/`: the owner accepts the new behaviour on purpose: `scenario-create-product-suspended`
  now expects the draft product to be created.

The whole flow, on a temporary copy (nothing here is changed), in local single-user mode:

```
npm run build
bash examples/poc-business/collab-demo.sh
```

What it does and what it printed (1 Dec 2026; hashes are content hashes, so they are the same on
every machine; ids and times differ):

```
== 7. The client approves the shop model as v1 (the MVP)
Approved main as v1 (9acf09444cf5bd9d5da384ebf1b4984e33f93f2b15f50c4310226735e3a1301d).
  validation: 0 error(s), 0 warning(s); report 79beab44205d

== 8. New requirement in a draft: suspended users cannot publish products
Recorded change-request comment-… on draft-… (rev 9acf09444cf5).
Diff v1 (9acf09444cf5) → draft-… (4adb7de9050f)
  modified process-binding process-binding-publish-product "Publish product" [elements, revision]
  added    rule rule-seller-not-suspended "Seller is not suspended"
  modified rule rule-user-can-sell "User may sell" [explanation, expression, rationale, revision]
  added    rule rule-user-suspended "User is suspended"
  added    scenario scenario-publish-suspended-rejected "Suspended seller cannot publish a product"
  3 added, 0 removed, 2 modified (0 renamed)

== 9. Impact of the draft against v1
Affected modules (3):
  direct   module-auth "Authentication & Users": processes process-authorize-seller
  indirect module-inventory "Inventory": processes process-create-stock, process-release-stock, process-reserve-stock
  direct   module-product "Product management": processes process-create-product, process-deactivate-product, process-publish-product, process-update-product
Affected processes (8):
  direct   process-publish-product "Publish product" [module-product]: uses process-binding-publish-product
  indirect process-create-product "Create product" [module-product]: uses rule-user-can-sell → process-binding-authorize-seller → process-authorize-seller
  indirect process-create-stock "Create stock" [module-inventory]: reads records affected through process-binding-publish-product → entity-product (records) → rule-product-published → process-binding-create-stock
  … (8 in all; Register user and Suspend user are not affected)
Broken references and contracts: none

== 10. Regression: the approved scenarios re-run on the draft
  REGRESSION scenario-create-product-suspended: failed E-VALIDATION-FAILED ✓ → completed ✗
             outcome: failed → completed
             store entity-product/p1: now created
             expectation: met → not met
  new        scenario-publish-suspended-rejected: - → failed E-VALIDATION-FAILED ✓
16 scenario(s) run: 1 changed, 14 unchanged, 1 new, 1 regression(s); 5 not affected, not run (--all runs them).

== Approval is refused while validation has errors
bizmodel: E-VALIDATION: approval refused: validation found 1 error(s); fix them before approving
  error E-SCENARIO-MISMATCH × 1
Changes requested on draft-… (rev 4adb7de9050f); status is draft again.

== The editor accepts the new behaviour on purpose (expected outcome updated); regression is clean
16 scenario(s) run: 1 changed, 14 unchanged, 1 new, 0 regression(s); 5 not affected, not run (--all runs them).
Approved draft-… as v2 (aca45a419a7d212b4ecdf91adc835899f0fec4978c398f8bf921210e31873536).

== v1 is unchanged byte for byte
versions/approved/v1/catalog == examples/poc-business/shop/catalog
versions/approved/v1/processes == examples/poc-business/shop/processes
writing into v1 is refused by the file system (read-only files)

== Merge v2 into the main model, then restore v1
Merged v2 into the main model (fast-forward: main is now exactly that version).
Restored the main model to v1.
main catalog == v1 again
```

The same flow runs in the tests: through the CLI (`packages/collab/test/poc.e2e.test.ts`), over
HTTP with roles (`packages/server/test/server.test.ts`) and in the Review UI pieces against a real
server (`apps/web/src/workspace/review/ReviewWorkspace.test.tsx`).

## Reference implementation and conformance (EXT-13)

`reference-impl/inventory.ts` is a small hand-written implementation of the inventory module
(create, reserve, release stock) and of product creation, in plain TypeScript. It reads one
acceptance case on stdin and prints what it did. `reference-impl/inventory-broken.ts` is the same
file with the stock check removed on purpose.

```
node packages/exec/bin/bizmodel.js export-contract examples/poc-business/shop --out /tmp/shop-contract
node packages/exec/bin/bizmodel.js conform examples/poc-business/shop --module module-inventory \
  --adapter cmd:"node examples/poc-business/reference-impl/inventory.ts"          # 6/6 pass, exit 0
node packages/exec/bin/bizmodel.js conform examples/poc-business/shop --module module-inventory \
  --adapter cmd:"node examples/poc-business/reference-impl/inventory-broken.ts"   # reservation above stock fails, exit 1
```

See `docs/platform/CODING_AGENTS.md`.
