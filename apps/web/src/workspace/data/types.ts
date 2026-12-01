/**
 * The shapes the workspace shell reads (ADR-0005): a plain view of the public API of
 * `@bizmodel/exec` (`loadBusinessProject(files)`, `validateProject(model)`, `createRun(model,
 * scenario)` with `step()` / `runToEnd()` / `trace` / `snapshot()`, `checkScenario`). The mapping
 * from the engine's own types lives in `engine.ts`; components only see these.
 */

/** Stable ids (`<kind>-<random>`) are the only keys; names are labels. */
export type Id = string;

// ── Business model ────────────────────────────────────────────────────────────────────────────

export interface EntityField {
  readonly id: Id;
  readonly name: string;
  /** `text`, `number`, `decimal`, `boolean`, `date`, `enum`, `reference`… as the model defines. */
  readonly type: string;
  readonly required?: boolean;
  readonly unique?: boolean;
  /** For a `reference` field: the entity it points to. */
  readonly references?: Id;
  readonly description?: string;
}

export interface Entity {
  readonly id: Id;
  readonly name: string;
  readonly description?: string;
  readonly fields: readonly EntityField[];
  readonly module?: Id;
  /** The state machine that governs this entity's records, if any. */
  readonly stateMachineId?: Id;
}

export interface MachineState {
  readonly id: Id;
  readonly name: string;
  readonly description?: string;
  readonly final?: boolean;
}

export interface Transition {
  readonly id: Id;
  readonly name: string;
  readonly from: Id;
  readonly to: Id;
  /** The rule that must hold for the transition to be allowed. */
  readonly guardRuleId?: Id;
  readonly description?: string;
}

export interface StateMachine {
  readonly id: Id;
  readonly name: string;
  readonly entityId: Id;
  readonly module?: Id;
  readonly initial: Id;
  readonly states: readonly MachineState[];
  readonly transitions: readonly Transition[];
}

export interface Rule {
  readonly id: Id;
  readonly name: string;
  /** What the rule means, in plain language (the business view shows this). */
  readonly description: string;
  /** The rule's expression in the model's rule language (the technical view shows this). */
  readonly expression: string;
  readonly kind?: 'condition' | 'calculation' | 'invariant' | 'validation';
  /** Why the rule exists (policy, source). */
  readonly rationale?: string;
  readonly module?: Id;
}

export interface BusinessModule {
  readonly id: Id;
  readonly name: string;
  readonly description?: string;
  /** Process ids of the project that belong to this module. */
  readonly processIds: readonly Id[];
  readonly entityIds: readonly Id[];
  readonly ruleIds: readonly Id[];
  readonly dependsOn?: readonly Id[];
}

export interface ScenarioInput {
  readonly name: string;
  readonly label: string;
  readonly type: 'text' | 'number' | 'boolean' | 'choice';
  readonly options?: readonly string[];
  readonly value: string | number | boolean;
}

export interface Scenario {
  readonly id: Id;
  readonly name: string;
  readonly description?: string;
  /** The process the scenario starts. */
  readonly processId: Id;
  readonly inputs: readonly ScenarioInput[];
  readonly expectedOutcome?: string;
  /** The scenario's expectation as stored (technical view). */
  readonly expected?: unknown;
}

export interface BusinessModel {
  readonly modules: readonly BusinessModule[];
  readonly entities: readonly Entity[];
  readonly stateMachines: readonly StateMachine[];
  readonly rules: readonly Rule[];
  readonly scenarios: readonly Scenario[];
}

/** What `loadBusinessProject` returns; the shell reads its model, the engine keeps its own handle. */
export interface BusinessProject {
  readonly model: BusinessModel;
  /** Problems found while loading (bad JSON, schema errors…), in words. */
  readonly problems?: readonly string[];
  /** The engine's own loaded model; opaque to the components. */
  readonly raw?: unknown;
}

// ── Validation ────────────────────────────────────────────────────────────────────────────────

export type Severity = 'error' | 'warning' | 'info';

export interface Issue {
  readonly code: string;
  readonly severity: Severity;
  /** Ids of the elements or model objects involved (the first one is the main one). */
  readonly locationIds: readonly Id[];
  readonly message: string;
  /** Which behaviour goes wrong because of this, in plain language. */
  readonly affectedBehaviour?: string;
  /** Steps that reproduce it (bounded exploration). */
  readonly reproduction?: readonly string[];
  readonly suggestion?: string;
  /** The process the issue belongs to, when it belongs to one. */
  readonly processId?: Id;
  /** `structural` = BPMN checks that exist today; `semantic` = the business engine's. */
  readonly source: 'structural' | 'semantic';
}

// ── Execution trace ───────────────────────────────────────────────────────────────────────────

export interface DataChange {
  readonly entity: string;
  readonly recordId: Id;
  readonly field: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface StateChange {
  readonly entity: string;
  readonly recordId: Id;
  readonly from: string | null;
  readonly to: string;
}

export interface Decision {
  readonly question: string;
  readonly outcome: string;
  readonly explanation: string;
}

/** An action against an outside system. Simulated: it never has a real side effect. */
export interface ExternalAction {
  readonly name: string;
  readonly system?: string;
  readonly request?: unknown;
  readonly response?: unknown;
}

export interface Failure {
  readonly code?: string;
  readonly message: string;
  /** How many store changes were undone because of it. */
  readonly rolledBack?: number;
}

export interface TraceStep {
  readonly step: number;
  /** The process being executed and how deep in call activities it is (0 = the scenario's own). */
  readonly frame: {
    readonly processId: Id;
    readonly processName: string;
    readonly depth: number;
    /** Call activity ids from the top process down to this frame. */
    readonly path?: readonly Id[];
    readonly module?: string | null;
  };
  /** `start`, `task`, `call`, `return`, `gateway`, `join`, `event`, `boundary`, `end`. */
  readonly kind?: string;
  readonly elementId: Id;
  readonly elementName: string;
  /** What happened, in plain language ("Dealer submitted a sale"). */
  readonly description: string;
  readonly decision?: Decision;
  /** Rule evaluations behind the step, one line each. */
  readonly explanation?: readonly string[];
  /** Changes to the case data (the process's own variables). */
  readonly caseChanges?: readonly { readonly name: string; readonly before: unknown; readonly after: unknown }[];
  /** Simulated human input, answered from the scenario. */
  readonly human?: readonly { readonly key: string; readonly prompt: string | null; readonly response: unknown }[];
  readonly invariantViolations?: readonly { readonly ruleName: string; readonly message: string }[];
  readonly dataChanges: readonly DataChange[];
  readonly stateChanges: readonly StateChange[];
  readonly externalActions: readonly ExternalAction[];
  readonly failure?: Failure;
}

export interface RunOutcome {
  readonly status: 'completed' | 'failed' | 'invariant-violated' | 'step-limit';
  readonly summary: string;
}

/** The virtual store after a step: records per entity name. */
export type StoreSnapshot = Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;

export interface BusinessRun {
  readonly trace: readonly TraceStep[];
  readonly done: boolean;
  /** Executes one more step; `null` when the run already ended. */
  step(): TraceStep | null;
  runToEnd(): readonly TraceStep[];
  snapshot(): StoreSnapshot;
  /** `null` while the run has not ended. */
  outcome(): RunOutcome | null;
}

/** Input values the user typed in the scenario form, by input name. */
export type ScenarioValues = Readonly<Record<string, string | number | boolean>>;

export interface ValidationSummary {
  readonly issues: readonly Issue[];
  /** What the bounded exploration covered, in words ("Bounded check, not exhaustive: …"). */
  readonly bounded?: string;
}

/** Expected against actual for a stored scenario. */
export interface ScenarioCheck {
  readonly passed: boolean;
  readonly mismatches: readonly string[];
}

/** The engine surface the shell needs. */
export interface BusinessEngine {
  loadBusinessProject(files: Readonly<Record<string, string>>): Promise<BusinessProject>;
  validateProject(project: BusinessProject): ValidationSummary;
  /** Throws (with a plain message) when the run cannot start. */
  createRun(project: BusinessProject, scenario: Scenario, values?: ScenarioValues): BusinessRun;
  checkScenario?(project: BusinessProject, scenarioId: Id): ScenarioCheck;
}
