/**
 * Entity state machines: applying a transition to a record, or refusing it with a clear reason.
 */
import { evaluate, evaluateRule } from './expr/evaluate.js';
import { ExpressionError } from './expr/parse.js';
import type { Value } from './expr/values.js';
import type { StateMachineObject } from './schema.js';
import type { VirtualStore } from './store.js';

export type TransitionErrorCode = 'E-TRANSITION-UNKNOWN' | 'E-TRANSITION-INVALID' | 'E-GUARD-FAILED' | 'E-STORE-NOT-FOUND';

export class TransitionError extends Error {
  override readonly name = 'TransitionError';
  constructor(
    readonly code: TransitionErrorCode,
    message: string,
    readonly explanation: readonly string[] = [],
  ) {
    super(message);
  }
}

export interface TransitionResult {
  readonly machine: string;
  readonly transition: string;
  readonly entity: string;
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** Guard evaluation lines, when the transition has a guard. */
  readonly explanation: readonly string[];
}

/**
 * Applies transition `transitionId` of `machine` to record `id`. The guard and the field updates
 * see `record` (the record before the transition) and the extra `vars` (e.g. `case`).
 * Throws `TransitionError` or the store's `StoreError`; on a throw nothing changed.
 */
export function applyTransition(
  store: VirtualStore,
  machine: StateMachineObject,
  transitionId: string,
  id: string,
  vars: ReadonlyMap<string, Value> = new Map(),
): TransitionResult {
  const t = machine.transitions.find((x) => x.id === transitionId);
  if (t === undefined) {
    throw new TransitionError('E-TRANSITION-UNKNOWN', `${machine.name} has no transition ${transitionId}`);
  }
  const entityName = store.catalog.entities.get(machine.entity)?.name ?? machine.entity;
  const record = store.get(machine.entity, id);
  const from = store.stateOf(machine.entity, id);
  if (record === null || from === undefined) {
    throw new TransitionError('E-STORE-NOT-FOUND', `${entityName} ${JSON.stringify(id)} does not exist`);
  }
  const label = t.name ?? t.id;
  if (!t.from.includes(from)) {
    const allowed = machine.transitions.filter((x) => x.from.includes(from)).map((x) => x.name ?? x.id);
    const terminal = machine.terminal.includes(from) ? ` "${from}" is a final state.` : '';
    throw new TransitionError(
      'E-TRANSITION-INVALID',
      `cannot "${label}" ${entityName} ${JSON.stringify(id)}: it is "${from}", and "${label}" needs ${t.from.map((s) => `"${s}"`).join(' or ')}.${terminal}` +
        ` Possible from "${from}": ${allowed.length === 0 ? 'nothing' : allowed.map((s) => `"${s}"`).join(', ')}.`,
    );
  }
  const scope = new Map(vars);
  scope.set('record', record);
  let explanation: readonly string[] = [];
  if (t.guard !== undefined) {
    let ev;
    try {
      ev = evaluateRule(t.guard, scope, store);
    } catch (e) {
      if (e instanceof ExpressionError) throw new TransitionError('E-GUARD-FAILED', `guard of "${label}" could not be evaluated: ${e.message}`);
      throw e;
    }
    explanation = [ev.summary, ...ev.lines];
    if (ev.value !== true) {
      const rule = store.catalog.rules.get(t.guard);
      throw new TransitionError(
        'E-GUARD-FAILED',
        `cannot "${label}" ${entityName} ${JSON.stringify(id)}: guard "${rule?.name ?? t.guard}" is not met${rule?.explanation === undefined ? '' : ` (${rule.explanation})`}`,
        explanation,
      );
    }
  }
  const patch = new Map<string, Value>();
  for (const a of t.actions) {
    try {
      patch.set(a.set, evaluate(a.value, scope, store).value);
    } catch (e) {
      if (e instanceof ExpressionError) throw new TransitionError('E-GUARD-FAILED', `"${label}" could not compute ${a.set}: ${e.message}`);
      throw e;
    }
  }
  store.transition(machine.entity, id, t.to, patch, { machine: machine.id, id: t.id, from });
  return { machine: machine.id, transition: t.id, entity: machine.entity, id, from, to: t.to, explanation };
}
