/**
 * The trace of a run: one `TraceStep` per executed element, in order. Plain JSON-compatible data,
 * so two runs with the same inputs serialize to identical bytes.
 */
import type { ChangeEntry, Json, Outcome, StoreSnapshot } from '@bizmodel/model';

export type StepKind =
  | 'start'
  | 'task'
  | 'call'
  | 'return'
  | 'gateway'
  | 'join'
  | 'event'
  | 'boundary'
  | 'end'
  /** A token starts waiting: a timer, a message, a task that takes simulated time, an event-based gateway. */
  | 'wait'
  /** A compensation handler ran. */
  | 'compensation';

export interface TraceFrame {
  /** 0 for the process the run started, +1 per call activity. */
  readonly depth: number;
  /** Stable process id. */
  readonly process: string;
  readonly processName: string;
  /** The module that owns the process (through its binding), or null. */
  readonly module: string | null;
  /** Call activity ids from the top process down to this frame. */
  readonly path: readonly string[];
  /** Process instances started by a message: 1, 2… (absent for the instance the run started). */
  readonly instance?: number;
}

export interface TraceElement {
  readonly id: string;
  readonly name: string;
  /** BPMN type without prefix: `task`, `callActivity`, `exclusiveGateway`, `endEvent`… */
  readonly type: string;
}

export interface Decision {
  /** Flows taken, in order. */
  readonly taken: readonly { readonly flow: string; readonly name: string; readonly to: string }[];
  /** Why: every condition evaluated, with its value. */
  readonly explanation: readonly string[];
}

export interface CaseChange {
  readonly name: string;
  readonly before: Json | null;
  readonly after: Json | null;
}

/** A simulated call to an external system. Recorded, never performed. */
export interface SimulatedExternalCall {
  readonly key: string;
  readonly system: string;
  readonly operation: string;
  readonly request: { readonly [key: string]: Json };
  readonly response: Json;
  readonly simulated: true;
}

/** A simulated human input, taken from the scenario. */
export interface SimulatedHumanInput {
  readonly key: string;
  readonly prompt: string | null;
  readonly response: { readonly [key: string]: Json };
}

export interface Failure {
  readonly code: string;
  readonly message: string;
  /** Element where it happened. */
  readonly element: string;
  readonly process: string;
  /** Rule evaluation lines that explain it, when a rule was involved. */
  readonly explanation: readonly string[];
  /** Boundary event that caught it, if any. */
  readonly caughtBy?: string;
  /** Number of store changes undone because of it (element atomicity, transaction boundaries). */
  readonly rolledBack?: number;
  /** Frames the failure left, innermost first (process ids), when it crossed call activities. */
  readonly propagatedThrough?: readonly string[];
}

/** A message sent or received in a step (simulated, between processes of the model or from the scenario). */
export interface TraceMessage {
  readonly direction: 'sent' | 'received';
  readonly name: string;
  /** Correlation key, or null. */
  readonly key: Json | null;
  readonly payload: { readonly [key: string]: Json };
  /** Who sent it: a process id, or `scenario` for a message from outside. */
  readonly from: string;
  /** Sent: what happened to it (delivered to a waiting receiver, started a process, kept in the mailbox). */
  readonly delivery?: string;
}

export interface InvariantViolation {
  readonly rule: string;
  readonly ruleName: string;
  /** `entity` + `id` when the invariant is checked per record. */
  readonly entity?: string;
  readonly id?: string;
  readonly message: string;
  readonly explanation: readonly string[];
}

export interface TraceStep {
  readonly step: number;
  readonly frame: TraceFrame;
  readonly element: TraceElement;
  readonly kind: StepKind;
  /** What happened, in plain language. */
  readonly description: string;
  readonly decision?: Decision;
  /** Rule evaluations made by the element's actions (calculations, validations, guards). */
  readonly explanation: readonly string[];
  readonly caseChanges: readonly CaseChange[];
  /** Creates, updates, deletes and undos made in this step. */
  readonly dataChanges: readonly ChangeEntry[];
  /** State machine transitions made in this step. */
  readonly stateChanges: readonly ChangeEntry[];
  readonly external: readonly SimulatedExternalCall[];
  readonly human: readonly SimulatedHumanInput[];
  readonly failure?: Failure;
  readonly invariantViolations?: readonly InvariantViolation[];
  /** The simulated clock (UTC) when the step happened; present when the run uses time. */
  readonly at?: string;
  /** Messages sent or received in this step. */
  readonly messages?: readonly TraceMessage[];
  /** Multi-instance: which instance (1-based); standard loop: which iteration. */
  readonly iteration?: number;
}

export interface RunResult {
  readonly outcome: Outcome;
  /** The scenario run, when the run came from one. */
  readonly scenario: string | null;
  readonly process: string;
  readonly steps: number;
  readonly failure: Failure | null;
  readonly invariantViolations: readonly InvariantViolation[];
  /** Element ids executed, in order, every frame included. */
  readonly visited: readonly string[];
  /** The top process's case data at the end. */
  readonly case: { readonly [key: string]: Json };
  readonly store: StoreSnapshot;
  readonly trace: readonly TraceStep[];
  /** The simulated clock at the start and the end; present when the run uses time. */
  readonly clock?: { readonly start: string; readonly end: string };
  /** Messages sent that no receiver took (left in the mailbox at the end), when there are any. */
  readonly undelivered?: readonly { readonly name: string; readonly key: Json | null; readonly from: string }[];
}
