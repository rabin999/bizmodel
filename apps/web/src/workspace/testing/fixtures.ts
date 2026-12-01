/**
 * Test-only fixtures for the workspace: a small business model and a scripted engine that follows
 * the planned `packages/exec` API. Never imported by product code: the running app shows honest
 * empty states until the real engine is merged.
 */
import type { BusinessEngine, BusinessModel, BusinessProject, BusinessRun, Issue, Scenario, ScenarioValues, StoreSnapshot, TraceStep } from '../data';

export const SALE_PROCESS_ID = 'Process_Sale';

export const MODEL: BusinessModel = {
  modules: [
    { id: 'module-sales', name: 'Sales', processIds: ['sale'], entityIds: ['entity-dealer', 'entity-sale'], ruleIds: ['rule-limit'], dependsOn: ['module-auth'] },
    { id: 'module-auth', name: 'Auth', processIds: [], entityIds: [], ruleIds: [] },
  ],
  entities: [
    {
      id: 'entity-dealer', name: 'Dealer', description: 'A shop that sells our products.',
      fields: [
        { id: 'field-name', name: 'name', type: 'text', required: true },
        { id: 'field-email', name: 'email', type: 'text', required: true, unique: true },
      ],
      stateMachineId: 'sm-dealer',
    },
    {
      id: 'entity-sale', name: 'Sale',
      fields: [
        { id: 'field-amount', name: 'amount', type: 'decimal', required: true },
        { id: 'field-dealer', name: 'dealer', type: 'reference', references: 'entity-dealer', required: true },
      ],
    },
  ],
  stateMachines: [
    {
      id: 'sm-dealer', name: 'Dealer lifecycle', entityId: 'entity-dealer', initial: 'st-pending',
      states: [
        { id: 'st-pending', name: 'Pending' },
        { id: 'st-active', name: 'Active' },
        { id: 'st-suspended', name: 'Suspended', final: true },
      ],
      transitions: [
        { id: 'tr-activate', name: 'Activate', from: 'st-pending', to: 'st-active', guardRuleId: 'rule-verified' },
        { id: 'tr-suspend', name: 'Suspend', from: 'st-active', to: 'st-suspended' },
      ],
    },
  ],
  rules: [
    { id: 'rule-limit', name: 'Sale limit', description: 'A sale above 10,000 needs approval', expression: 'sale.amount > 10000', kind: 'condition' },
    { id: 'rule-verified', name: 'Verified email', description: 'the dealer verified their email', expression: 'dealer.emailVerified == true', kind: 'validation' },
  ],
  scenarios: [
    {
      id: 'scenario-small', name: 'Small sale', description: 'An active dealer sells under the limit.', processId: 'sale',
      inputs: [
        { name: 'amount', label: 'Amount', type: 'number', value: '2500.00' },
        { name: 'express', label: 'Express delivery', type: 'boolean', value: false },
      ],
      expectedOutcome: 'Sale recorded',
    },
    { id: 'scenario-none', name: 'Empty scenario', processId: 'sale', inputs: [] },
  ],
};

export const TRACE: readonly TraceStep[] = [
  {
    step: 1, frame: { processId: 'sale', processName: 'Sale', depth: 0 }, elementId: 'Start_1', elementName: 'Sale started',
    description: 'Dealer submitted a sale', dataChanges: [
      { entity: 'Sale', recordId: 'sale-1', field: 'amount', before: null, after: '2500.00' },
    ], stateChanges: [{ entity: 'Sale', recordId: 'sale-1', from: null, to: 'Draft' }], externalActions: [],
  },
  {
    step: 2, frame: { processId: 'sale', processName: 'Sale', depth: 0 }, elementId: 'Gateway_1', elementName: 'Above limit?',
    description: 'Checked the sale limit', decision: { question: 'Is the sale above 10,000?', outcome: 'No', explanation: '2500.00 is not above 10000' },
    dataChanges: [], stateChanges: [], externalActions: [],
  },
  {
    step: 3, frame: { processId: 'sale', processName: 'Sale', depth: 0 }, elementId: 'Task_1', elementName: 'Notify dealer',
    description: 'Sent the confirmation email', dataChanges: [], stateChanges: [],
    externalActions: [{ name: 'Send email', system: 'Mail', request: { to: 'dealer@example.test' }, response: { ok: true } }],
  },
  {
    step: 4, frame: { processId: 'sale', processName: 'Sale', depth: 0 }, elementId: 'End_1', elementName: 'Sale recorded',
    description: 'Sale recorded', dataChanges: [], stateChanges: [{ entity: 'Sale', recordId: 'sale-1', from: 'Draft', to: 'Recorded' }], externalActions: [],
  },
];

export const FAILING_TRACE: readonly TraceStep[] = [
  TRACE[0]!,
  {
    step: 2, frame: { processId: 'auth', processName: 'Check dealer', depth: 1 }, elementId: 'Task_Check', elementName: 'Check dealer status',
    description: 'Dealer is suspended', dataChanges: [], stateChanges: [], externalActions: [],
    failure: { code: 'E-SUSPENDED', message: 'A suspended dealer cannot create a sale' },
  },
];

export const SNAPSHOT: StoreSnapshot = { Sale: [{ id: 'sale-1', amount: '2500.00', state: 'Recorded' }], Dealer: [] };

export const SEMANTIC_ISSUE: Issue = {
  code: 'S-GATEWAY-NO-ELSE', severity: 'warning', locationIds: ['Gateway_1'], message: 'The decision has no way out for amounts of exactly 10,000.',
  affectedBehaviour: 'A sale of exactly 10,000 gets stuck', reproduction: ['Start Small sale', 'Set amount to 10000'],
  suggestion: 'Add an otherwise branch', processId: 'sale', source: 'semantic',
};

/** A scripted run over `trace`: every `step()` hands out the next step. */
export function scriptedRun(trace: readonly TraceStep[], status: 'completed' | 'failed' = 'completed'): BusinessRun {
  const done: TraceStep[] = [];
  return {
    get trace() { return done; },
    get done() { return done.length === trace.length; },
    step() {
      const next = trace[done.length];
      if (next === undefined) return null;
      done.push(next);
      return next;
    },
    runToEnd() { while (this.step() !== null) { /* next */ } return done; },
    snapshot() { return SNAPSHOT; },
    outcome() { return done.length === trace.length ? { status, summary: status === 'completed' ? 'Sale recorded' : 'Dealer is suspended' } : null; },
  };
}

export interface FakeEngine extends BusinessEngine {
  readonly runs: { scenario: Scenario; values: ScenarioValues | undefined }[];
}

export function fakeEngine(options: { model?: BusinessModel; trace?: readonly TraceStep[]; status?: 'completed' | 'failed'; issues?: readonly Issue[]; refuse?: string } = {}): FakeEngine {
  const runs: { scenario: Scenario; values: ScenarioValues | undefined }[] = [];
  return {
    runs,
    loadBusinessProject: async (): Promise<BusinessProject> => ({ model: options.model ?? MODEL }),
    validateProject: () => ({ issues: options.issues ?? [], bounded: 'Bounded check, not exhaustive (fixture).' }),
    createRun: (_p, scenario, values) => {
      if (options.refuse !== undefined) throw new Error(options.refuse);
      runs.push({ scenario, values });
      return scriptedRun(options.trace ?? TRACE, options.status);
    },
  };
}
