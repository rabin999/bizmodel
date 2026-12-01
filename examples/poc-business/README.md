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
