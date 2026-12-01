/**
 * Consultant Trade Rewards, the first real-world case, built through the agent's command layer.
 * The "LLM" is the FakeProvider replaying these tool calls; commands, validation and the engine
 * are real. `scripts/build-ctr.ts` plays it and writes `examples/consultant-trade-rewards/`.
 *
 * What the original requirement states, and nothing more, is modelled as fact:
 *   a dealer submits a sale; sale data is validated; the consultant account is verified; the
 *   consultant confirms the sale; reward points are calculated; the wallet balance is updated; a
 *   redemption request is rejected if the requested points exceed the available wallet balance.
 * Everything else (points rate, rounding, expiry, who may reject, deadlines, payout failures…)
 * is an open decision or an assumption; placeholder values used to run the scenarios are each
 * tied to an assumption.
 */
import type { FakeStep } from '../../src/index.js';

type Call = { name: string; arguments: unknown };
const tc = (name: string, args: unknown): Call => ({ name, arguments: args });
const calls = (...toolCalls: Call[]): FakeStep => ({ toolCalls });
const say = (content: string): FakeStep => ({ content });

export interface ScriptedTurn {
  readonly user: string;
  readonly replies: readonly FakeStep[];
}

/* ------------------------------------------------------------ test data */

const dealer = { dealerId: 'd-1', name: 'Northside Motors' };
const verified = { consultantId: 'c-1', name: 'Asha', dealerId: 'd-1', state: 'verified' };
const unverified = { consultantId: 'c-2', name: 'Bikash', dealerId: 'd-1', state: 'registered' };
const wallet = (balance: number) => ({ walletId: 'w-1', consultantId: 'c-1', balance, state: 'active' });
const accounts = (balance: number) => ({ 'entity-dealer': [dealer], 'entity-consultant': [verified, unverified], 'entity-wallet': [wallet(balance)] });
const sale = { saleId: 's-100', dealerId: 'd-1', consultantId: 'c-1', product: 'Service plan', quantity: 5, amount: '25000.00' };
const notified = (n: number) => Array.from({ length: n }, (_, i) => ({ notificationId: `n-${i + 1}`, accepted: true }));
const payout = (ref: string) => ({ payoutId: ref, accepted: true });

export const CTR_TURNS: readonly ScriptedTurn[] = [
  {
    user:
      'Consultant Trade Rewards: a dealer submits a sale; sale data is validated; the consultant account is verified; the consultant confirms the sale; reward points are calculated; the wallet balance is updated. A redemption request is rejected if the requested points exceed the available wallet balance.',
    replies: [
      calls(
        tc('record_decision', { id: 'decision-points-rate', question: 'How many reward points does a confirmed sale earn?', options: ['a fixed number of points per currency unit of the sale amount', 'points per unit sold (quantity)', 'points set per product'] }),
        tc('record_decision', { id: 'decision-points-rounding', question: 'How are fractional points rounded?', options: ['always down to whole points', 'half up to whole points', 'half to even to whole points', 'keep decimal points'] }),
        tc('record_decision', { id: 'decision-points-expiry', question: 'Do reward points expire?', options: ['never', 'after a fixed time from the award', 'at the end of a programme year'] }),
        tc('record_decision', { id: 'decision-who-can-reject', question: 'Who may reject a submitted sale besides the consultant?', options: ['only the consultant', 'the dealer too', 'a programme administrator too'] }),
        tc('record_decision', { id: 'decision-confirmation-deadline', question: 'How long does the consultant have to confirm a sale, and what happens when they do not answer?', options: ['no deadline', 'a deadline, then the sale is rejected as expired', 'a deadline, then a reminder and a second deadline'] }),
        tc('ask_user', {
          question: 'The requirement leaves these open; I will record them as open decisions and run the model with clearly labelled placeholders until you answer.',
          missing: ['points per sale and rounding', 'points expiry', 'who may reject a sale', 'the confirmation deadline', 'how redemptions are approved and paid'],
        }),
      ),
    ],
  },
  {
    user: 'Keep them open for the client. Build it with placeholders and label every placeholder.',
    replies: [
      calls(
        tc('record_decision', { id: 'decision-redemption-approval', question: 'Is a redemption within the balance approved automatically, or by a person?', options: ['automatically when the balance allows it', 'by a programme administrator'] }),
        tc('record_decision', { id: 'decision-payout-failure', question: 'What happens when the payout of an approved redemption fails?', options: ['points go back to the wallet', 'the payout is retried', 'a person handles it'] }),
        tc('record_decision', { id: 'decision-consultant-dealer-link', question: 'Must the consultant of a sale belong to the dealer that submits it?', options: ['yes', 'no'] }),
        tc('record_decision', { id: 'decision-sale-data-rules', question: 'Which sale data is required, and what makes it valid?', options: ['amount, quantity and product as modelled', 'more fields (invoice, date, VIN…)'] }),
        tc('record_decision', { id: 'decision-wallet-lifecycle', question: 'When is a wallet opened, frozen or closed, and by whom?', options: ['opened with the consultant account', 'opened at the first award'] }),
        tc('upsert_module', { id: 'module-accounts', name: 'Accounts', description: 'Dealers and consultant accounts, and whether a consultant is verified.' }),
        tc('upsert_module', { id: 'module-sales', name: 'Sales', description: 'Sales submitted by dealers: validation, consultant verification and confirmation.', dependencies: ['module-accounts'] }),
        tc('upsert_module', { id: 'module-rewards', name: 'Rewards and wallet', description: 'Reward points for confirmed sales and the consultant wallet balance.', dependencies: ['module-accounts', 'module-sales'] }),
        tc('upsert_module', { id: 'module-redemption', name: 'Redemption', description: 'Consultants redeem wallet points; requests above the balance are rejected.', dependencies: ['module-accounts', 'module-rewards'] }),
      ),
      calls(
        tc('upsert_entity', {
          id: 'entity-dealer',
          module: 'module-accounts',
          name: 'Dealer',
          businessId: 'dealerId',
          fields: [
            { key: 'dealerId', name: 'Dealer id', type: 'text', required: true, unique: true },
            { key: 'name', name: 'Name', type: 'text', required: true },
          ],
        }),
        tc('upsert_entity', {
          id: 'entity-consultant',
          module: 'module-accounts',
          name: 'Consultant',
          businessId: 'consultantId',
          fields: [
            { key: 'consultantId', name: 'Consultant id', type: 'text', required: true, unique: true },
            { key: 'name', name: 'Name', type: 'text', required: true },
            { key: 'dealerId', name: 'Dealer', type: 'reference', reference: { entity: 'entity-dealer' }, required: true },
          ],
        }),
        tc('upsert_state_machine', {
          id: 'state-machine-consultant',
          module: 'module-accounts',
          entity: 'entity-consultant',
          name: 'Consultant account',
          initial: 'registered',
          states: ['registered', 'verified'],
          terminal: ['verified'],
          transitions: [{ id: 'verify', name: 'Verify account', from: ['registered'], to: 'verified' }],
        }),
        tc('upsert_rule', {
          id: 'rule-consultant-verified',
          module: 'module-accounts',
          name: 'Consultant account is verified',
          kind: 'condition',
          expression: 'if exists(lookup(@entity-consultant, case.consultantId)) then lookup(@entity-consultant, case.consultantId).state == "verified" else false',
          explanation: 'The consultant exists and the account is verified.',
          rationale: 'Requirement: the consultant account is verified.',
        }),
        tc('record_assumption', { id: 'assumption-verification-outside', module: 'module-accounts', statement: 'How a consultant account gets verified (documents, checks, who does it) is outside this model; the model only reads whether it is verified.', about: ['state-machine-consultant'] }),
      ),
      calls(
        tc('upsert_entity', {
          id: 'entity-sale',
          module: 'module-sales',
          name: 'Sale',
          businessId: 'saleId',
          fields: [
            { key: 'saleId', name: 'Sale id', type: 'text', required: true, unique: true },
            { key: 'dealerId', name: 'Dealer', type: 'reference', reference: { entity: 'entity-dealer' }, required: true },
            { key: 'consultantId', name: 'Consultant', type: 'reference', reference: { entity: 'entity-consultant' }, required: true },
            { key: 'product', name: 'Product', type: 'text' },
            { key: 'quantity', name: 'Quantity', type: 'number' },
            { key: 'amount', name: 'Amount', type: 'decimal' },
            { key: 'rejectionReason', name: 'Rejection reason', type: 'text' },
          ],
        }),
        tc('upsert_rule', {
          id: 'rule-sale-data-valid',
          module: 'module-sales',
          name: 'Sale data is valid',
          kind: 'condition',
          expression: 'case.amount > 0 and case.quantity > 0 and len(trim(case.product)) > 0',
          explanation: 'Amount and quantity are above zero and a product is named.',
          rationale: 'Requirement: sale data is validated. Which checks exactly is open (decision-sale-data-rules); these three are placeholders.',
        }),
        tc('upsert_rule', { id: 'rule-consultant-confirmed', module: 'module-sales', name: 'Consultant confirmed the sale', kind: 'condition', expression: 'case.confirmed == true', explanation: 'The consultant answered yes.', rationale: 'Requirement: the consultant confirms the sale.' }),
        tc('upsert_state_machine', {
          id: 'state-machine-sale',
          module: 'module-sales',
          entity: 'entity-sale',
          name: 'Sale lifecycle',
          initial: 'submitted',
          states: ['submitted', 'validated', 'confirmed', 'rejected'],
          terminal: ['confirmed', 'rejected'],
          transitions: [
            { id: 'validate', name: 'Validate', from: ['submitted'], to: 'validated' },
            { id: 'confirm', name: 'Confirm', from: ['validated'], to: 'confirmed' },
            { id: 'reject', name: 'Reject', from: ['submitted', 'validated'], to: 'rejected', actions: [{ set: 'rejectionReason', value: 'case.rejectionReason' }] },
          ],
        }),
      ),
      calls(
        tc('upsert_entity', {
          id: 'entity-wallet',
          module: 'module-rewards',
          name: 'Wallet',
          businessId: 'walletId',
          fields: [
            { key: 'walletId', name: 'Wallet id', type: 'text', required: true, unique: true },
            { key: 'consultantId', name: 'Consultant', type: 'reference', reference: { entity: 'entity-consultant' }, required: true, unique: true },
            { key: 'balance', name: 'Balance (points)', type: 'number', required: true, default: 0 },
          ],
        }),
        tc('upsert_state_machine', {
          id: 'state-machine-wallet',
          module: 'module-rewards',
          entity: 'entity-wallet',
          name: 'Wallet status',
          initial: 'active',
          states: ['active', 'frozen'],
          transitions: [
            { id: 'freeze', name: 'Freeze', from: ['active'], to: 'frozen' },
            { id: 'unfreeze', name: 'Unfreeze', from: ['frozen'], to: 'active' },
          ],
        }),
        tc('upsert_entity', {
          id: 'entity-reward',
          module: 'module-rewards',
          name: 'Reward',
          description: 'Points awarded for one confirmed sale (one per sale).',
          businessId: 'rewardId',
          fields: [
            { key: 'rewardId', name: 'Reward id', type: 'text', required: true, unique: true },
            { key: 'saleId', name: 'Sale', type: 'reference', reference: { entity: 'entity-sale' }, required: true, unique: true },
            { key: 'walletId', name: 'Wallet', type: 'reference', reference: { entity: 'entity-wallet' }, required: true },
            { key: 'points', name: 'Points', type: 'number', required: true },
          ],
        }),
        tc('upsert_rule', {
          id: 'rule-points-per-currency-unit',
          module: 'module-rewards',
          name: 'Points per currency unit (placeholder)',
          kind: 'calculation',
          expression: '0.01',
          explanation: 'PLACEHOLDER: 1 point per 100 currency units of the sale amount, only so scenarios can run.',
          rationale: 'Not stated in the requirement: decision-points-rate is open (assumption-points-rate-placeholder).',
        }),
        tc('upsert_rule', {
          id: 'rule-reward-points',
          module: 'module-rewards',
          name: 'Reward points for a sale',
          kind: 'calculation',
          expression: 'round(case.amount * @rule-points-per-currency-unit, 0)',
          explanation: 'Sale amount × points per currency unit, rounded to whole points (half to even: placeholder).',
          rationale: 'Requirement: reward points are calculated. Rate and rounding are open (decision-points-rate, decision-points-rounding).',
        }),
        tc('upsert_rule', { id: 'rule-sale-is-confirmed', module: 'module-rewards', name: 'The sale is confirmed', kind: 'validation', expression: 'if exists(lookup(@entity-sale, case.saleId)) then lookup(@entity-sale, case.saleId).state == "confirmed" else false', explanation: 'Points are only awarded for a confirmed sale.' }),
        tc('upsert_rule', { id: 'rule-consultant-has-wallet', module: 'module-rewards', name: 'The consultant has a wallet', kind: 'validation', expression: 'exists(case.wallet)', explanation: 'Every consultant needs a wallet to receive points (assumption-wallet-exists).' }),
        tc('upsert_rule', { id: 'rule-wallet-never-negative', module: 'module-rewards', name: 'Wallet never negative', kind: 'invariant', entity: 'entity-wallet', expression: 'record.balance >= 0', explanation: 'A wallet balance can never go below zero.' }),
        tc('upsert_rule', { id: 'rule-points-only-for-confirmed-sales', module: 'module-rewards', name: 'Points only for confirmed sales', kind: 'invariant', entity: 'entity-reward', expression: 'if exists(lookup(@entity-sale, record.saleId)) then lookup(@entity-sale, record.saleId).state == "confirmed" else false', explanation: 'Every reward belongs to a confirmed sale.' }),
        tc('upsert_rule', { id: 'rule-no-double-award', module: 'module-rewards', name: 'No double award', kind: 'invariant', entity: 'entity-reward', expression: 'count(@entity-reward, it.saleId == record.saleId) == 1', explanation: 'A sale earns points at most once.' }),
      ),
      calls(
        tc('upsert_entity', {
          id: 'entity-redemption',
          module: 'module-redemption',
          name: 'Redemption',
          businessId: 'redemptionId',
          fields: [
            { key: 'redemptionId', name: 'Redemption id', type: 'text', required: true, unique: true },
            { key: 'walletId', name: 'Wallet', type: 'reference', reference: { entity: 'entity-wallet' }, required: true },
            { key: 'points', name: 'Points requested', type: 'number', required: true },
            { key: 'rejectionReason', name: 'Rejection reason', type: 'text' },
          ],
        }),
        tc('upsert_state_machine', {
          id: 'state-machine-redemption',
          module: 'module-redemption',
          entity: 'entity-redemption',
          name: 'Redemption lifecycle',
          initial: 'requested',
          states: ['requested', 'approved', 'rejected', 'paid'],
          terminal: ['rejected', 'paid'],
          transitions: [
            { id: 'approve', name: 'Approve', from: ['requested'], to: 'approved' },
            { id: 'reject', name: 'Reject', from: ['requested'], to: 'rejected', actions: [{ set: 'rejectionReason', value: 'case.rejectionReason' }] },
            { id: 'pay', name: 'Pay out', from: ['approved'], to: 'paid' },
          ],
        }),
        tc('upsert_rule', {
          id: 'rule-redemption-within-balance',
          module: 'module-redemption',
          name: 'Requested points do not exceed the wallet balance',
          kind: 'condition',
          expression: 'case.points > 0 and case.points <= case.wallet.balance and case.wallet.state == "active"',
          explanation: 'The request asks for more than zero points and no more than the available balance, from an active wallet.',
          rationale: 'Requirement: a redemption request is rejected if the requested points exceed the available wallet balance. "More than zero" and "active wallet" are assumptions (assumption-positive-redemption, assumption-frozen-wallet).',
        }),
      ),
      say('Accounts, Sales, Rewards and Redemption are in place with their records, state machines and rules. Next: the processes.'),
    ],
  },
  {
    user: 'Now the processes: submitting a sale, awarding points, and redeeming points. Two redemptions can arrive at the same time.',
    replies: [
      calls(
        tc('create_process', {
          id: 'process-verify-consultant',
          module: 'module-accounts',
          name: 'Verify consultant account',
          outline: { name: 'Verify consultant account', steps: [{ id: 'checkAccount', type: 'businessRuleTask', name: 'Check consultant account', end: true }] },
        }),
        tc('create_process', {
          id: 'process-submit-sale',
          module: 'module-sales',
          name: 'Submit sale',
          outline: {
            name: 'Submit sale',
            lanes: ['Dealer', 'Sales desk', 'Consultant'],
            steps: [
              { id: 'recordSale', type: 'userTask', name: 'Submit sale', lane: 'Dealer' },
              { id: 'dataValid', type: 'xor', name: 'Sale data valid?', lane: 'Sales desk', branches: [{ label: 'Yes', to: 'markValidated' }, { label: 'No', to: 'rejectInvalid', default: true }] },
              { id: 'markValidated', name: 'Mark sale validated' },
              { id: 'verifyConsultant', type: 'callActivity', name: 'Verify consultant account' },
              { id: 'consultantOk', type: 'xor', name: 'Consultant verified?', branches: [{ label: 'Yes', to: 'confirmSale' }, { label: 'No', to: 'rejectUnverified', default: true }] },
              {
                id: 'confirmSale',
                type: 'userTask',
                name: 'Confirm sale',
                lane: 'Consultant',
                boundary: [{ id: 'confirmDeadline', type: 'timer', name: 'Confirmation deadline', label: 'No answer in time', to: 'rejectExpired' }],
              },
              { id: 'confirmedXor', type: 'xor', name: 'Confirmed?', lane: 'Sales desk', branches: [{ label: 'Yes', to: 'markConfirmed' }, { label: 'No', to: 'rejectByConsultant', default: true }] },
              { id: 'markConfirmed', name: 'Mark sale confirmed' },
              { id: 'announceConfirmed', type: 'sendTask', name: 'Announce confirmed sale', end: true },
              { id: 'rejectInvalid', name: 'Reject sale: invalid data', end: true },
              { id: 'rejectUnverified', name: 'Reject sale: consultant not verified', end: true },
              { id: 'rejectByConsultant', name: 'Reject sale: consultant said no', next: 'notifyDealer' },
              { id: 'rejectExpired', name: 'Reject sale: not confirmed in time', next: 'notifyDealer' },
              { id: 'notifyDealer', type: 'serviceTask', name: 'Notify dealer of rejection', end: true },
            ],
          },
          calls: { verifyConsultant: 'process-verify-consultant' },
        }),
        tc('create_process', {
          id: 'process-award-points',
          module: 'module-rewards',
          name: 'Award points',
          outline: {
            name: 'Award points',
            steps: [
              { id: 'checkSale', type: 'businessRuleTask', name: 'Check sale is confirmed' },
              { id: 'calculatePoints', type: 'businessRuleTask', name: 'Calculate reward points' },
              { id: 'recordReward', name: 'Record reward' },
              { id: 'updateWallet', name: 'Update wallet balance' },
              { id: 'notifyConsultant', type: 'serviceTask', name: 'Notify consultant of points', end: true },
            ],
          },
        }),
        tc('create_process', {
          id: 'process-request-redemption',
          module: 'module-redemption',
          name: 'Request redemption',
          outline: {
            name: 'Request redemption',
            steps: [
              { id: 'findWallet', name: 'Find wallet' },
              { id: 'recordRequest', type: 'userTask', name: 'Record redemption request' },
              { id: 'enoughPoints', type: 'xor', name: 'Enough points?', branches: [{ label: 'Yes', to: 'approve' }, { label: 'No', to: 'reject', default: true }] },
              { id: 'approve', name: 'Approve and deduct points' },
              { id: 'payOut', type: 'serviceTask', name: 'Pay out' },
              { id: 'markPaid', name: 'Mark paid', end: true },
              { id: 'reject', name: 'Reject redemption', end: true },
            ],
          },
        }),
        tc('create_process', {
          id: 'process-redeem-batch',
          module: 'module-redemption',
          name: 'Handle redemption requests',
          outline: { name: 'Handle redemption requests', steps: [{ id: 'handleEach', type: 'callActivity', name: 'Handle each request', end: true }] },
          calls: { handleEach: 'process-request-redemption' },
        }),
      ),
      calls(
        tc('set_event_trigger', { process: 'process-award-points', element: 'StartEvent', trigger: 'message', message: 'sale confirmed' }),
        tc('set_activity_marker', { process: 'process-redeem-batch', element: 'handleEach', marker: 'parallel' }),
      ),
      calls(
        tc('bind_process', {
          process: 'process-verify-consultant',
          contract: { inputs: [{ name: 'consultantId', type: 'text' }], outputs: [{ name: 'verified', type: 'boolean' }] },
          elements: { checkAccount: { actions: [{ kind: 'calculate', expression: '@rule-consultant-verified', as: 'verified' }] } },
        }),
        tc('bind_process', {
          process: 'process-submit-sale',
          contract: {
            inputs: [
              { name: 'saleId', type: 'text' },
              { name: 'dealerId', type: 'text' },
              { name: 'consultantId', type: 'text' },
              { name: 'product', type: 'text' },
              { name: 'quantity', type: 'number' },
              { name: 'amount', type: 'decimal' },
            ],
            outputs: [],
          },
          elements: {
            recordSale: { actions: [{ kind: 'create', entity: 'entity-sale', values: { saleId: 'case.saleId', dealerId: 'case.dealerId', consultantId: 'case.consultantId', product: 'case.product', quantity: 'case.quantity', amount: 'case.amount' } }] },
            markValidated: { actions: [{ kind: 'transition', machine: 'state-machine-sale', transition: 'validate', id: 'case.saleId' }] },
            verifyConsultant: { call: { process: 'process-verify-consultant', inputs: { consultantId: 'case.consultantId' }, outputs: { consultantVerified: 'result.verified' } } },
            confirmSale: { actions: [{ kind: 'humanInput', key: 'consultantConfirmation', prompt: 'Do you confirm this sale?', fields: [{ name: 'confirmed', type: 'boolean' }] }] },
            confirmDeadline: { timer: { duration: 'P7D' } },
            markConfirmed: { actions: [{ kind: 'transition', machine: 'state-machine-sale', transition: 'confirm', id: 'case.saleId' }] },
            announceConfirmed: { message: { name: 'sale confirmed', correlation: 'case.saleId', payload: { saleId: 'case.saleId', consultantId: 'case.consultantId', amount: 'case.amount' } } },
            rejectInvalid: { actions: [{ kind: 'calculate', expression: '"invalid sale data"', as: 'rejectionReason' }, { kind: 'transition', machine: 'state-machine-sale', transition: 'reject', id: 'case.saleId' }] },
            rejectUnverified: { actions: [{ kind: 'calculate', expression: '"consultant account not verified"', as: 'rejectionReason' }, { kind: 'transition', machine: 'state-machine-sale', transition: 'reject', id: 'case.saleId' }] },
            rejectByConsultant: { actions: [{ kind: 'calculate', expression: '"rejected by the consultant"', as: 'rejectionReason' }, { kind: 'transition', machine: 'state-machine-sale', transition: 'reject', id: 'case.saleId' }] },
            rejectExpired: { actions: [{ kind: 'calculate', expression: '"not confirmed before the deadline"', as: 'rejectionReason' }, { kind: 'transition', machine: 'state-machine-sale', transition: 'reject', id: 'case.saleId' }] },
            notifyDealer: { actions: [{ kind: 'externalCall', key: 'dealerNotification', system: 'Notification service', operation: 'notify dealer: sale rejected', request: { dealerId: 'case.dealerId', saleId: 'case.saleId', reason: 'case.rejectionReason' } }] },
          },
          flows: {
            Flow_dataValid_markValidated: { condition: 'rule-sale-data-valid' },
            Flow_consultantOk_confirmSale: { condition: 'rule-consultant-verified' },
            Flow_confirmedXor_markConfirmed: { condition: 'rule-consultant-confirmed' },
          },
        }),
        tc('bind_process', {
          process: 'process-award-points',
          transaction: true,
          contract: { inputs: [{ name: 'saleId', type: 'text' }, { name: 'consultantId', type: 'text' }, { name: 'amount', type: 'decimal' }], outputs: [{ name: 'points', type: 'number' }] },
          elements: {
            StartEvent: { message: { name: 'sale confirmed' } },
            checkSale: { actions: [{ kind: 'validate', rule: 'rule-sale-is-confirmed' }, { kind: 'calculate', expression: 'find(@entity-wallet, it.consultantId == case.consultantId)', as: 'wallet' }, { kind: 'validate', rule: 'rule-consultant-has-wallet' }] },
            calculatePoints: { actions: [{ kind: 'calculate', rule: 'rule-reward-points', as: 'points' }] },
            recordReward: { actions: [{ kind: 'create', entity: 'entity-reward', values: { rewardId: '"reward-" + case.saleId', saleId: 'case.saleId', walletId: 'case.wallet.walletId', points: 'case.points' } }] },
            updateWallet: { actions: [{ kind: 'update', entity: 'entity-wallet', id: 'case.wallet.walletId', values: { balance: 'record.balance + case.points' } }] },
            notifyConsultant: { actions: [{ kind: 'externalCall', key: 'consultantNotification', system: 'Notification service', operation: 'notify consultant: points awarded', request: { consultantId: 'case.consultantId', points: 'case.points' } }] },
          },
        }),
        tc('bind_process', {
          process: 'process-request-redemption',
          contract: { inputs: [{ name: 'redemptionId', type: 'text' }, { name: 'consultantId', type: 'text' }, { name: 'points', type: 'number' }], outputs: [{ name: 'outcome', type: 'text' }] },
          elements: {
            findWallet: { actions: [{ kind: 'calculate', expression: 'find(@entity-wallet, it.consultantId == case.consultantId)', as: 'wallet' }, { kind: 'validate', rule: 'rule-consultant-has-wallet' }] },
            recordRequest: { actions: [{ kind: 'create', entity: 'entity-redemption', values: { redemptionId: 'case.redemptionId', walletId: 'case.wallet.walletId', points: 'case.points' } }] },
            approve: {
              actions: [
                { kind: 'transition', machine: 'state-machine-redemption', transition: 'approve', id: 'case.redemptionId' },
                { kind: 'update', entity: 'entity-wallet', id: 'case.wallet.walletId', values: { balance: 'record.balance - case.points' } },
              ],
            },
            payOut: { actions: [{ kind: 'externalCall', key: 'payout', system: 'Payout provider', operation: 'pay out redeemed points', request: { redemptionId: 'case.redemptionId', consultantId: 'case.consultantId', points: 'case.points' }, as: 'payoutReceipt' }] },
            markPaid: { actions: [{ kind: 'transition', machine: 'state-machine-redemption', transition: 'pay', id: 'case.redemptionId' }, { kind: 'calculate', expression: '"paid"', as: 'outcome' }] },
            reject: { actions: [{ kind: 'calculate', expression: '"requested points exceed the available wallet balance"', as: 'rejectionReason' }, { kind: 'transition', machine: 'state-machine-redemption', transition: 'reject', id: 'case.redemptionId' }, { kind: 'calculate', expression: '"rejected"', as: 'outcome' }] },
          },
          flows: { Flow_enoughPoints_approve: { condition: 'rule-redemption-within-balance' } },
        }),
        tc('bind_process', {
          process: 'process-redeem-batch',
          contract: { inputs: [{ name: 'requests', type: 'any' }], outputs: [] },
          elements: {
            handleEach: {
              call: { process: 'process-request-redemption', inputs: { redemptionId: 'case.request.redemptionId', consultantId: 'case.request.consultantId', points: 'case.request.points' }, outputs: { lastOutcome: 'result.outcome' } },
              multiInstance: { collection: 'case.requests', as: 'request', output: { as: 'outcomes', value: 'case.lastOutcome' } },
            },
          },
        }),
      ),
      calls(
        tc('record_assumption', { id: 'assumption-points-rate-placeholder', module: 'module-rewards', statement: 'PLACEHOLDER until decision-points-rate is answered: 1 point per 100 currency units of the sale amount (rule-points-per-currency-unit = 0.01).', about: ['rule-points-per-currency-unit', 'rule-reward-points'] }),
        tc('record_assumption', { id: 'assumption-rounding-placeholder', module: 'module-rewards', statement: 'PLACEHOLDER until decision-points-rounding is answered: points are rounded half to even to whole points.', about: ['rule-reward-points'] }),
        tc('record_assumption', { id: 'assumption-no-expiry', module: 'module-rewards', statement: 'Points do not expire in this model (decision-points-expiry is open; nothing about expiry is modelled).', about: ['entity-reward', 'entity-wallet'] }),
        tc('record_assumption', { id: 'assumption-only-consultant-rejects', module: 'module-sales', statement: 'Only the consultant rejects a validated sale (by answering no); invalid data and unverified consultants reject automatically (decision-who-can-reject is open).', about: ['process-submit-sale', 'state-machine-sale'] }),
        tc('record_assumption', { id: 'assumption-deadline-placeholder', module: 'module-sales', statement: 'PLACEHOLDER until decision-confirmation-deadline is answered: the consultant has 7 days (P7D) to confirm; after that the sale is rejected as expired and the dealer notified.', about: ['process-submit-sale'] }),
        tc('record_assumption', { id: 'assumption-sale-data-placeholder', module: 'module-sales', statement: 'PLACEHOLDER until decision-sale-data-rules is answered: a sale is valid when amount > 0, quantity > 0 and a product is named; invalid sales are recorded and rejected.', about: ['rule-sale-data-valid'] }),
        tc('record_assumption', { id: 'assumption-duplicate-sale', module: 'module-sales', statement: 'A sale id submitted a second time is refused (the case fails) and the first sale stays as it is.', about: ['entity-sale', 'process-submit-sale'] }),
        tc('record_assumption', { id: 'assumption-wallet-exists', module: 'module-rewards', statement: 'Every consultant already has exactly one wallet, opened outside this model (decision-wallet-lifecycle is open). Wallet states active / frozen are placeholders; only an active wallet may redeem.', about: ['entity-wallet', 'state-machine-wallet'] }),
        tc('record_assumption', { id: 'assumption-frozen-wallet', module: 'module-redemption', statement: 'A frozen wallet cannot redeem (placeholder; who freezes wallets is open).', about: ['rule-redemption-within-balance'] }),
        tc('record_assumption', { id: 'assumption-positive-redemption', module: 'module-redemption', statement: 'A redemption must ask for more than zero points.', about: ['rule-redemption-within-balance'] }),
        tc('record_assumption', { id: 'assumption-auto-approval', module: 'module-redemption', statement: 'A redemption within the balance is approved automatically and its points deducted at once, before the payout (decision-redemption-approval is open).', about: ['process-request-redemption'] }),
        tc('record_assumption', { id: 'assumption-payout-succeeds', module: 'module-redemption', statement: 'The payout provider accepts every payout in the scenarios; what happens when it fails is open (decision-payout-failure).', about: ['process-request-redemption'] }),
        tc('record_assumption', { id: 'assumption-requests-in-order', module: 'module-redemption', statement: 'Redemption requests that arrive at the same time are handled one at a time in arrival order, so a later one sees the balance the earlier one left.', about: ['process-redeem-batch'] }),
        tc('record_assumption', { id: 'assumption-points-on-confirmation', module: 'module-rewards', statement: 'Points are awarded as soon as the sale is confirmed (the Sales process announces it; Rewards awards in its own transaction).', about: ['process-award-points', 'process-submit-sale'] }),
      ),
      say('The five processes are bound. Submitting a sale calls Accounts to verify the consultant, waits for the consultant (7-day placeholder deadline) and announces a confirmed sale, which starts Award points in Rewards.'),
    ],
  },
  {
    user: 'Add scenarios for every outcome, including the failures.',
    replies: [
      calls(
        tc('upsert_scenario', {
          id: 'scenario-sale-confirmed',
          process: 'process-submit-sale',
          module: 'module-rewards',
          name: 'Sale confirmed: points awarded and wallet updated',
          startAt: '2026-12-01T09:00:00Z',
          initialStore: accounts(100),
          inputs: sale,
          durations: { confirmSale: ['P2D'] },
          humanResponses: { consultantConfirmation: [{ confirmed: true }] },
          externalResponses: { consultantNotification: notified(1) },
          expected: {
            outcome: 'completed',
            visited: ['markValidated', 'confirmSale', 'markConfirmed', 'announceConfirmed', 'calculatePoints', 'updateWallet'],
            store: { 'entity-sale': { 's-100': { state: 'confirmed' } }, 'entity-reward': { 'reward-s-100': { points: '250' } }, 'entity-wallet': { 'w-1': { balance: '350' } } },
          },
        }),
        tc('upsert_scenario', {
          id: 'scenario-sale-invalid-data',
          process: 'process-submit-sale',
          module: 'module-rewards',
          name: 'Invalid sale data: sale rejected, no points',
          initialStore: accounts(100),
          inputs: { ...sale, amount: '0' },
          expected: { outcome: 'completed', visited: ['rejectInvalid'], store: { 'entity-sale': { 's-100': { state: 'rejected', rejectionReason: 'invalid sale data' } }, 'entity-reward': { 'reward-s-100': null }, 'entity-wallet': { 'w-1': { balance: '100' } } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-sale-unverified-consultant',
          process: 'process-submit-sale',
          module: 'module-rewards',
          name: 'Unverified consultant: sale rejected, no points',
          initialStore: accounts(100),
          inputs: { ...sale, consultantId: 'c-2' },
          expected: { outcome: 'completed', visited: ['verifyConsultant', 'rejectUnverified'], store: { 'entity-sale': { 's-100': { state: 'rejected', rejectionReason: 'consultant account not verified' } }, 'entity-reward': { 'reward-s-100': null } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-sale-consultant-rejects',
          process: 'process-submit-sale',
          module: 'module-rewards',
          name: 'Consultant rejects the sale: dealer notified, no points',
          initialStore: accounts(100),
          inputs: sale,
          humanResponses: { consultantConfirmation: [{ confirmed: false }] },
          externalResponses: { dealerNotification: notified(1) },
          expected: { outcome: 'completed', visited: ['rejectByConsultant', 'notifyDealer'], store: { 'entity-sale': { 's-100': { state: 'rejected', rejectionReason: 'rejected by the consultant' } }, 'entity-reward': { 'reward-s-100': null }, 'entity-wallet': { 'w-1': { balance: '100' } } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-sale-confirmation-expired',
          process: 'process-submit-sale',
          module: 'module-rewards',
          name: 'No confirmation before the deadline: sale rejected as expired',
          startAt: '2026-12-01T09:00:00Z',
          initialStore: accounts(100),
          inputs: sale,
          durations: { confirmSale: ['P10D'] },
          externalResponses: { dealerNotification: notified(1) },
          expected: { outcome: 'completed', visited: ['confirmDeadline', 'rejectExpired', 'notifyDealer'], store: { 'entity-sale': { 's-100': { state: 'rejected', rejectionReason: 'not confirmed before the deadline' } }, 'entity-reward': { 'reward-s-100': null }, 'entity-wallet': { 'w-1': { balance: '100' } } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-sale-duplicate',
          process: 'process-submit-sale',
          module: 'module-rewards',
          name: 'Duplicate sale refused: the first sale and its points stay',
          initialStore: { ...accounts(350), 'entity-sale': [{ ...sale, state: 'confirmed' }], 'entity-reward': [{ rewardId: 'reward-s-100', saleId: 's-100', walletId: 'w-1', points: 250 }] },
          inputs: sale,
          expected: { outcome: 'failed', failureCode: 'E-STORE-EXISTS', store: { 'entity-sale': { 's-100': { state: 'confirmed' } }, 'entity-wallet': { 'w-1': { balance: '350' } } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-award-unconfirmed-sale',
          process: 'process-award-points',
          name: 'No points for a sale that is not confirmed',
          initialStore: { ...accounts(100), 'entity-sale': [{ ...sale, state: 'validated' }] },
          inputs: { saleId: 's-100', consultantId: 'c-1', amount: '25000.00' },
          expected: { outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', store: { 'entity-reward': { 'reward-s-100': null }, 'entity-wallet': { 'w-1': { balance: '100' } } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-award-twice',
          process: 'process-award-points',
          name: 'No double award: a second award for the same sale is refused',
          initialStore: { ...accounts(350), 'entity-sale': [{ ...sale, state: 'confirmed' }], 'entity-reward': [{ rewardId: 'reward-s-100', saleId: 's-100', walletId: 'w-1', points: 250 }] },
          inputs: { saleId: 's-100', consultantId: 'c-1', amount: '25000.00' },
          expected: { outcome: 'failed', failureCode: 'E-STORE-EXISTS', store: { 'entity-wallet': { 'w-1': { balance: '350' } } } },
        }),
      ),
      calls(
        tc('upsert_scenario', {
          id: 'scenario-redeem-within-balance',
          process: 'process-request-redemption',
          name: 'Redemption within the balance: approved and paid',
          initialStore: accounts(1000),
          inputs: { redemptionId: 'r-1', consultantId: 'c-1', points: 300 },
          externalResponses: { payout: [payout('p-1')] },
          expected: { outcome: 'completed', case: { outcome: 'paid' }, store: { 'entity-redemption': { 'r-1': { state: 'paid' } }, 'entity-wallet': { 'w-1': { balance: '700' } } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-redeem-above-balance',
          process: 'process-request-redemption',
          name: 'Redemption above the balance: rejected',
          initialStore: accounts(1000),
          inputs: { redemptionId: 'r-1', consultantId: 'c-1', points: 1001 },
          expected: { outcome: 'completed', case: { outcome: 'rejected' }, store: { 'entity-redemption': { 'r-1': { state: 'rejected', rejectionReason: 'requested points exceed the available wallet balance' } }, 'entity-wallet': { 'w-1': { balance: '1000' } } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-redeem-exact-balance',
          process: 'process-request-redemption',
          name: 'Redemption of exactly the balance: approved, wallet at zero',
          initialStore: accounts(1000),
          inputs: { redemptionId: 'r-1', consultantId: 'c-1', points: 1000 },
          externalResponses: { payout: [payout('p-1')] },
          expected: { outcome: 'completed', case: { outcome: 'paid' }, store: { 'entity-redemption': { 'r-1': { state: 'paid' } }, 'entity-wallet': { 'w-1': { balance: '0' } } } },
        }),
        tc('upsert_scenario', {
          id: 'scenario-redeem-concurrent',
          process: 'process-redeem-batch',
          name: 'Two redemptions at the same time: the second is rejected',
          initialStore: accounts(1000),
          inputs: { requests: [{ redemptionId: 'r-1', consultantId: 'c-1', points: 600 }, { redemptionId: 'r-2', consultantId: 'c-1', points: 600 }] },
          externalResponses: { payout: [payout('p-1')] },
          expected: { outcome: 'completed', case: { outcomes: ['paid', 'rejected'] }, store: { 'entity-redemption': { 'r-1': { state: 'paid' }, 'r-2': { state: 'rejected' } }, 'entity-wallet': { 'w-1': { balance: '400' } } } },
        }),
      ),
      say('12 scenarios cover the confirmed sale, invalid data, an unverified consultant, a consultant who says no, an expired confirmation, a duplicate sale, no points for unconfirmed sales, no double award, and redemptions within, above and exactly at the balance and two at once.'),
    ],
  },
];
