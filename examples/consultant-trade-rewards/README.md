# Consultant Trade Rewards

The first real-world case. Synthetic data only. It models, as an executable business model, what
the original requirement states:

> A dealer submits a sale; sale data is validated; the consultant account is verified; the
> consultant confirms the sale; reward points are calculated; the wallet balance is updated. A
> redemption request is rejected if the requested points exceed the available wallet balance.

Everything the requirement does **not** say is kept as an open **decision** (a question for the
client) or an **assumption** (what the model does until the client answers). Where a value is
needed to run the scenarios, it is a clearly labelled **placeholder** tied to an assumption.

The project was built through the agent's command layer: a scripted conversation
(`packages/agent/test/fixtures/ctr-conversation.ts`, fake language model, real commands and engine)
writes exactly these files (`packages/agent/test/ctr.e2e.test.ts` checks it).

## What is modelled

**Modules**

| Module | What it holds |
|---|---|
| Accounts (`module-accounts`) | Dealers, consultant accounts and whether a consultant is verified |
| Sales (`module-sales`) | Sales submitted by dealers: validation, consultant verification, confirmation |
| Rewards and wallet (`module-rewards`) | Points for confirmed sales, the consultant's wallet balance |
| Redemption (`module-redemption`) | Consultants redeem points; requests above the balance are rejected |

**Records and their states**

| Record | States |
|---|---|
| Dealer | (no states) |
| Consultant | registered → verified |
| Sale | submitted → validated → confirmed, or rejected (from submitted or validated), with the reason |
| Wallet | active ⇄ frozen (placeholder) — balance in points, never negative |
| Reward | one per confirmed sale (points, sale, wallet) |
| Redemption | requested → approved → paid, or requested → rejected (with the reason) |

**Rules**

- *Sale data is valid*: amount > 0, quantity > 0, a product is named (placeholder checks).
- *Consultant account is verified*: the consultant exists and is verified.
- *Consultant confirmed the sale*.
- *Reward points for a sale*: `round(amount × points per currency unit, 0)` — exact decimal
  arithmetic. *Points per currency unit* is a **placeholder** (0.01: 1 point per 100).
- *The sale is confirmed* (checked before any points are awarded); *the consultant has a wallet*.
- *Requested points do not exceed the wallet balance* (also: more than zero, wallet active).
- Invariants, checked after every step: *wallet never negative*, *points only for confirmed
  sales*, *no double award* (a sale earns points once; the reward's sale is also unique).

**Processes**

1. *Submit sale* (Sales): the dealer submits the sale (recorded as submitted) → *Sale data valid?*
   → mark validated → *Verify consultant account* (calls Accounts) → *Consultant verified?* → the
   consultant *confirms* (a user task with a **confirmation deadline**: a timer, 7 days placeholder)
   → *Confirmed?* → mark confirmed → *announce the confirmed sale* (a message). Rejections record
   the reason; a consultant's "no" or a missed deadline also notifies the dealer (simulated).
2. *Award points* (Rewards): started by the "sale confirmed" message. Checks the sale is
   confirmed, calculates the points, records the reward, adds them to the wallet, notifies the
   consultant (simulated) — all in one transaction.
3. *Verify consultant account* (Accounts): reads whether the consultant is verified.
4. *Request redemption* (Redemption): finds the wallet, records the request, *Enough points?* →
   approve and deduct the points → pay out (simulated payout provider) → paid; or reject.
5. *Handle redemption requests* (Redemption): several requests arriving together, one
   *Request redemption* per request (parallel multi-instance, handled in arrival order).

Nothing real is ever sent: notifications and payouts are simulated and recorded in the trace.
Time is a simulated clock; nothing waits.

## Scenarios (12) and what they expect

| Scenario | Expected |
|---|---|
| Sale confirmed | sale confirmed; 25,000.00 → 250 points (placeholder rate); wallet 100 → 350; confirmation 2 days after submission |
| Invalid sale data | sale rejected ("invalid sale data"); no points |
| Unverified consultant | sale rejected ("consultant account not verified"); no points |
| Consultant rejects | sale rejected ("rejected by the consultant"); dealer notified; no points |
| Confirmation expired | no answer within 7 days → sale rejected ("not confirmed before the deadline") at day 7; dealer notified |
| Duplicate sale | the second submission fails (`E-STORE-EXISTS`); the first sale and its points stay |
| Award for an unconfirmed sale | refused (`E-VALIDATION-FAILED`); no reward, wallet unchanged |
| Award twice | refused (`E-STORE-EXISTS`); wallet unchanged (transaction rolled back) |
| Redemption within the balance | 300 of 1,000 → approved and paid; wallet 700 |
| Redemption above the balance | 1,001 of 1,000 → rejected; wallet 1,000 |
| Redemption of exactly the balance | 1,000 of 1,000 → approved and paid; wallet 0 |
| Two redemptions at the same time | 600 + 600 of 1,000 → the first paid, the second rejected; wallet 400 |

## Open decisions for the client

| Decision | Placeholder used now |
|---|---|
| How many points does a confirmed sale earn? (`decision-points-rate`) | 1 point per 100 currency units of the amount |
| How are fractional points rounded? (`decision-points-rounding`) | half to even, whole points |
| Do points expire? (`decision-points-expiry`) | not modelled (no expiry) |
| Who may reject a sale besides the consultant? (`decision-who-can-reject`) | only the consultant |
| How long may the consultant take to confirm, and what then? (`decision-confirmation-deadline`) | 7 days, then rejected as expired and the dealer notified |
| Is a redemption approved automatically or by a person? (`decision-redemption-approval`) | automatically, points deducted at approval |
| What happens when a payout fails? (`decision-payout-failure`) | not modelled (payouts always accepted) |
| Must the consultant belong to the submitting dealer? (`decision-consultant-dealer-link`) | not checked |
| Which sale data is required and valid? (`decision-sale-data-rules`) | amount > 0, quantity > 0, product named |
| When is a wallet opened, frozen or closed? (`decision-wallet-lifecycle`) | every consultant already has one wallet; active / frozen states as placeholders |

The assumptions behind these placeholders are in `catalog/assumption/` (15, all open), each
pointing at the objects it affects. Answering a decision means changing the placeholder rule or
process and the scenarios that show it; the validation and the scenarios then show what changed.

## How to run it

From the repository root, after `npm ci` and `npm run build`:

```
node packages/exec/bin/bizmodel.js check examples/consultant-trade-rewards
node packages/exec/bin/bizmodel.js exec  examples/consultant-trade-rewards scenario-sale-confirmed
node packages/exec/bin/bizmodel.js exec  examples/consultant-trade-rewards scenario-redeem-concurrent
```

`check` prints `0 error(s), 0 warning(s)` and the bounded label (12 stored scenarios and their
generated boundary variants; never exhaustive). In the web app it is on the welcome screen under
*Business examples*. To rebuild it from the scripted conversation:
`npx tsx packages/agent/scripts/build-ctr.ts`.
