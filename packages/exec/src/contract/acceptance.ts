/**
 * Conformance contract (EXT-13): acceptance cases derived from the model's scenarios, the result an
 * implementation reports for a case, and the comparison of the two. Technology-independent: a case
 * is plain JSON (initial records, inputs, the business action, simulated answers) and so is the
 * result (outcome, decisions, state transitions, final records, outputs).
 *
 * The expected values come from executing the model (the deterministic engine) on the scenario;
 * a case is derived only when that run meets the scenario's own expectation. Pure: no I/O.
 */
import { Decimal, type ChangeEntry, type Json, type StoreSnapshot } from '@bizmodel/model';
import { z } from 'zod';
import type { BusinessModel } from '../project.js';
import { createRun, RunSetupError, scenarioInput } from '../run.js';
import { checkScenario } from '../scenario.js';
import type { RunResult } from '../trace.js';

export const CONFORMANCE_FORMAT = 1 as const;

const JsonValue = z.json();
const Record_ = z.record(z.string(), JsonValue);
const Store = z.record(z.string(), z.record(z.string(), Record_));

export const DecisionSchema = z.strictObject({
  process: z.string(),
  decision: z.string().describe('Gateway id in the executable view.'),
  name: z.string(),
  taken: z.array(z.strictObject({ flow: z.string(), name: z.string(), to: z.string() })),
});

export const TransitionSchema = z.strictObject({
  entity: z.string(),
  id: z.string(),
  machine: z.string(),
  transition: z.string(),
  from: z.string(),
  to: z.string(),
});

export const DataChangeSchema = z.strictObject({
  entity: z.string(),
  id: z.string(),
  op: z.enum(['create', 'update', 'delete']),
  /** Field keys whose value differs (all fields for create and delete). */
  fields: z.array(z.string()),
  before: Record_.nullable(),
  after: Record_.nullable(),
});

export const AcceptanceCaseSchema = z.strictObject({
  conformanceFormat: z.literal(CONFORMANCE_FORMAT),
  id: z.string().describe('The scenario id the case was derived from.'),
  name: z.string(),
  description: z.string().nullable(),
  module: z.string(),
  process: z.string(),
  processName: z.string(),
  action: z.strictObject({
    process: z.string().describe('The business action: run this process with `inputs`.'),
    name: z.string(),
    inputs: Record_,
  }),
  entities: z.record(
    z.string(),
    z.strictObject({
      name: z.string(),
      businessId: z.string().nullable(),
      stateMachine: z.string().nullable(),
      fields: z.record(z.string(), z.string()).describe('field key → type (text, number, decimal, boolean, date, enum, reference)'),
    }),
  ),
  initialState: Store.describe('entity id → record id → fields. Numbers and decimals are decimal text; `state` is the machine state.'),
  inputs: Record_,
  humanResponses: z.record(z.string(), z.array(Record_)),
  externalResponses: z.record(z.string(), z.array(JsonValue)),
  expected: z.strictObject({
    outcome: z.enum(['completed', 'failed', 'invariant-violated', 'step-limit']),
    failureCode: z.string().nullable(),
    decisions: z.array(DecisionSchema),
    transitions: z.array(TransitionSchema).describe('Committed state transitions, in order (rolled-back ones are left out).'),
    dataChanges: z.array(DataChangeSchema).describe('Net record changes from initialState to the final state, by entity then id.'),
    outputs: Record_.describe('Expected case values at the end (contract outputs and the values the scenario names).'),
  }),
  derivation: z.strictObject({
    method: z.literal('model-execution'),
    modelHash: z.string(),
    scenarioExpectation: z.enum(['met', 'none']),
    steps: z.int(),
    note: z.string(),
  }),
});
export type AcceptanceCase = z.output<typeof AcceptanceCaseSchema>;

/** What an implementation reports for one case. */
export const ActualResultSchema = z.looseObject({
  outcome: z.enum(['completed', 'failed', 'invariant-violated', 'step-limit']),
  failureCode: z.string().nullable().optional(),
  decisions: z
    .array(z.looseObject({ process: z.string().optional(), decision: z.string(), taken: z.array(z.string()).describe('flow ids taken') }))
    .optional(),
  transitions: z.array(z.looseObject({ entity: z.string(), id: z.string(), from: z.string(), to: z.string() })).optional(),
  finalState: Store.optional().describe('entity id → record id → fields, for every entity of initialState and every entity it created records of.'),
  outputs: Record_.optional(),
});
export type ActualResult = z.output<typeof ActualResultSchema>;

export const CHECKS = ['outcome', 'decisions', 'transitions', 'data', 'outputs'] as const;
export type Check = (typeof CHECKS)[number];

const NOTE =
  'Expected values come from running the model with the deterministic engine on this scenario; the run met the ' +
  "scenario's own expectation. A case checks one path; passing every case is not a proof of correctness.";

export interface SkippedScenario {
  readonly scenario: string;
  readonly reason: string;
}

function committedTransitions(result: RunResult): z.output<typeof TransitionSchema>[] {
  const stack: ChangeEntry[] = [];
  for (const s of result.trace) {
    const all = [...s.dataChanges, ...s.stateChanges];
    for (const c of all) if (c.op !== 'undo') stack.push(c);
    for (const c of all) {
      if (c.op !== 'undo') continue;
      // Undo entries pop the journal newest first; match by record to stay safe.
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]!.entity === c.entity && stack[i]!.id === c.id) {
          stack.splice(i, 1);
          break;
        }
      }
    }
  }
  return stack
    .filter((c) => c.op === 'transition' && c.transition !== undefined)
    .map((c) => ({ entity: c.entity, id: c.id, machine: c.transition!.machine, transition: c.transition!.id, from: c.transition!.from, to: c.transition!.to }));
}

function same(a: Json | undefined, b: Json | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function storeChanges(before: StoreSnapshot, after: StoreSnapshot): z.output<typeof DataChangeSchema>[] {
  const out: z.output<typeof DataChangeSchema>[] = [];
  const entities = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const entity of entities) {
    const b = before[entity] ?? {};
    const a = after[entity] ?? {};
    for (const id of [...new Set([...Object.keys(b), ...Object.keys(a)])].sort()) {
      const rb = Object.prototype.hasOwnProperty.call(b, id) ? b[id]! : null;
      const ra = Object.prototype.hasOwnProperty.call(a, id) ? a[id]! : null;
      if (rb === null && ra !== null) out.push({ entity, id, op: 'create', fields: Object.keys(ra).sort(), before: null, after: ra });
      else if (rb !== null && ra === null) out.push({ entity, id, op: 'delete', fields: Object.keys(rb).sort(), before: rb, after: null });
      else if (rb !== null && ra !== null) {
        const fields = [...new Set([...Object.keys(rb), ...Object.keys(ra)])].filter((k) => !same(rb[k], ra[k])).sort();
        if (fields.length > 0) out.push({ entity, id, op: 'update', fields, before: rb, after: ra });
      }
    }
  }
  return out;
}

/** One acceptance case per scenario whose model run meets its expectation; the others are skipped with the reason. */
export function deriveAcceptanceCases(model: BusinessModel, modelHash: string): { cases: AcceptanceCase[]; skipped: SkippedScenario[] } {
  const cases: AcceptanceCase[] = [];
  const skipped: SkippedScenario[] = [];
  const c = model.catalog;
  for (const s of c.scenarios.values()) {
    let initial: StoreSnapshot;
    let check;
    try {
      initial = createRun(model, s.id).snapshot();
      check = checkScenario(model, s.id);
    } catch (e) {
      skipped.push({ scenario: s.id, reason: e instanceof RunSetupError ? `${e.code}: ${e.message}` : (e as Error).message });
      continue;
    }
    if (!check.passed) {
      skipped.push({ scenario: s.id, reason: `the model does not meet this scenario's expectation: ${check.mismatches.join('; ')}` });
      continue;
    }
    const r = check.result;
    const dataChanges = storeChanges(initial, r.store);
    const entityIds = [...new Set([...Object.keys(initial), ...dataChanges.map((d) => d.entity)])].sort();
    const entities: AcceptanceCase['entities'] = {};
    for (const id of entityIds) {
      const e = c.entities.get(id);
      if (e === undefined) continue;
      entities[id] = {
        name: e.name,
        businessId: e.businessId ?? null,
        stateMachine: c.machineOf(id)?.id ?? null,
        fields: Object.fromEntries(e.fields.map((f) => [f.key, f.type])),
      };
    }
    const binding = c.bindingOf(s.process);
    const outputKeys = new Set([...(binding?.contract.outputs ?? []).map((o) => o.name), ...Object.keys(s.expected?.case ?? {})]);
    const outputs: Record<string, Json> = {};
    for (const k of [...outputKeys].sort()) if (r.case[k] !== undefined) outputs[k] = r.case[k]!;
    const input = scenarioInput(s);
    const processName = model.processes.get(s.process)?.name ?? s.process;
    cases.push({
      conformanceFormat: CONFORMANCE_FORMAT,
      id: s.id,
      name: s.name,
      description: s.description ?? null,
      module: s.module,
      process: s.process,
      processName,
      action: { process: s.process, name: processName, inputs: input.inputs ?? {} },
      entities,
      initialState: initial,
      inputs: s.inputs,
      humanResponses: s.humanResponses,
      externalResponses: s.externalResponses,
      expected: {
        outcome: r.outcome,
        failureCode: r.failure?.code ?? null,
        decisions: r.trace
          .filter((t) => t.decision !== undefined && /^(exclusive|inclusive|eventBased)Gateway$/.test(t.element.type))
          .map((t) => ({ process: t.frame.process, decision: t.element.id, name: t.element.name, taken: [...t.decision!.taken] })),
        transitions: committedTransitions(r),
        dataChanges,
        outputs,
      },
      derivation: { method: 'model-execution', modelHash, scenarioExpectation: s.expected === undefined ? 'none' : 'met', steps: r.steps, note: NOTE },
    });
  }
  return { cases, skipped };
}

/* ------------------------------------------------------------ comparison */

export interface CaseComparison {
  readonly case: string;
  readonly passed: boolean;
  /** Per check: `pass`, `fail` or `skipped` (not asked for). */
  readonly checks: Readonly<Record<Check, 'pass' | 'fail' | 'skipped'>>;
  readonly mismatches: readonly { readonly check: Check; readonly message: string }[];
}

function show(v: unknown): string {
  return v === undefined ? 'nothing' : JSON.stringify(v);
}

/** Numbers and decimal fields compare by decimal value (`2`, `"2"` and `"2.0"` are equal). */
function sameValue(type: string | undefined, expected: Json | undefined, actual: Json | undefined): boolean {
  if (expected === undefined || actual === undefined) return expected === actual;
  if ((type === 'number' || type === 'decimal' || type === undefined) && typeof expected === 'string' && Decimal.isDecimalText(expected)) {
    const a = typeof actual === 'number' && Number.isFinite(actual) ? Decimal.fromNumber(actual) : typeof actual === 'string' && Decimal.isDecimalText(actual) ? Decimal.parse(actual) : undefined;
    if (a !== undefined) return a.eq(Decimal.parse(expected));
    return false;
  }
  return JSON.stringify(expected) === JSON.stringify(actual);
}

export function compareCase(expectedCase: AcceptanceCase, actual: ActualResult, checks: readonly Check[] = CHECKS): CaseComparison {
  const e = expectedCase.expected;
  const mismatches: { check: Check; message: string }[] = [];
  const status: Record<Check, 'pass' | 'fail' | 'skipped'> = { outcome: 'skipped', decisions: 'skipped', transitions: 'skipped', data: 'skipped', outputs: 'skipped' };
  const run = (check: Check, fn: () => string[]): void => {
    if (!checks.includes(check)) return;
    const found = fn();
    status[check] = found.length === 0 ? 'pass' : 'fail';
    for (const m of found) mismatches.push({ check, message: m });
  };
  run('outcome', () => {
    const out: string[] = [];
    if (actual.outcome !== e.outcome) out.push(`outcome: expected ${e.outcome}, got ${actual.outcome}`);
    const code = actual.failureCode ?? null;
    if (code !== e.failureCode) out.push(`failure code: expected ${e.failureCode ?? 'none'}, got ${code ?? 'none'}`);
    return out;
  });
  run('decisions', () => {
    if (actual.decisions === undefined) return ['decisions: the result reports none (expected a `decisions` list)'];
    const fmt = (d: { process?: string | undefined; decision: string; taken: readonly string[] }): string => `${d.decision} → [${[...d.taken].sort().join(', ')}]`;
    const want = e.decisions.map((d) => ({ process: d.process, decision: d.decision, taken: d.taken.map((t) => t.flow) }));
    const out: string[] = [];
    const n = Math.max(want.length, actual.decisions.length);
    for (let i = 0; i < n; i++) {
      const w = want[i];
      const a = actual.decisions[i];
      if (w === undefined) out.push(`decision ${i + 1}: unexpected ${fmt(a!)}`);
      else if (a === undefined) out.push(`decision ${i + 1}: expected ${fmt(w)} (${e.decisions[i]!.name}: ${e.decisions[i]!.taken.map((t) => t.name || t.to).join(', ')}), got nothing`);
      else if (fmt(w) !== fmt(a) || (a.process !== undefined && a.process !== w.process)) out.push(`decision ${i + 1}: expected ${fmt(w)}, got ${fmt(a)}${a.process === undefined ? '' : ` in ${a.process}`}`);
    }
    return out;
  });
  run('transitions', () => {
    if (actual.transitions === undefined) return ['transitions: the result reports none (expected a `transitions` list)'];
    const fmt = (t: { entity: string; id: string; from: string; to: string }): string => `${t.entity}/${t.id} ${t.from} → ${t.to}`;
    const out: string[] = [];
    const n = Math.max(e.transitions.length, actual.transitions.length);
    for (let i = 0; i < n; i++) {
      const w = e.transitions[i];
      const a = actual.transitions[i];
      if (w === undefined) out.push(`transition ${i + 1}: unexpected ${fmt(a!)}`);
      else if (a === undefined) out.push(`transition ${i + 1}: expected ${fmt(w)}, got nothing`);
      else if (fmt(w) !== fmt(a)) out.push(`transition ${i + 1}: expected ${fmt(w)}, got ${fmt(a)}`);
    }
    return out;
  });
  run('data', () => {
    const fs = actual.finalState;
    if (fs === undefined) return ['data: the result has no `finalState`'];
    const out: string[] = [];
    const typeOf = (entity: string, key: string): string | undefined => expectedCase.entities[entity]?.fields[key];
    const entities = new Set([...Object.keys(expectedCase.initialState), ...e.dataChanges.filter((d) => d.op === 'create').map((d) => d.entity)]);
    for (const entity of [...entities].sort()) {
      if (fs[entity] === undefined) out.push(`finalState has no entity ${entity} (it must list every entity of initialState and every one the case creates)`);
    }
    // Compare the final records the model expects with the reported ones, for every entity reported or expected.
    const expectedFinal: Record<string, Record<string, Record<string, Json>>> = {};
    for (const [entity, recs] of Object.entries(expectedCase.initialState)) expectedFinal[entity] = { ...recs };
    for (const d of e.dataChanges) {
      const t = (expectedFinal[d.entity] ??= {});
      if (d.after === null) delete t[d.id];
      else t[d.id] = d.after;
    }
    for (const entity of [...new Set([...Object.keys(expectedFinal), ...Object.keys(fs)])].sort()) {
      const want = expectedFinal[entity] ?? {};
      const got = fs[entity];
      if (got === undefined) continue;
      for (const id of [...new Set([...Object.keys(want), ...Object.keys(got)])].sort()) {
        const w = Object.prototype.hasOwnProperty.call(want, id) ? want[id] : undefined;
        const g = Object.prototype.hasOwnProperty.call(got, id) ? got[id] : undefined;
        if (w === undefined && g !== undefined) {
          out.push(`${entity}/${id}: expected no record, but the implementation has ${show(g)}`);
          continue;
        }
        if (w !== undefined && g === undefined) {
          const created = e.dataChanges.some((d) => d.entity === entity && d.id === id && d.op === 'create');
          out.push(`${entity}/${id}: expected ${created ? 'the record to be created' : 'the record to exist'} (${show(w)}), found none`);
          continue;
        }
        for (const k of [...new Set([...Object.keys(w!), ...Object.keys(g!)])].sort()) {
          if (!sameValue(typeOf(entity, k), w![k], g![k])) {
            const init = expectedCase.initialState[entity]?.[id]?.[k];
            out.push(`${entity}/${id}.${k}: expected ${show(w![k])}, got ${show(g![k])}${init === undefined ? '' : ` (initially ${show(init)})`}`);
          }
        }
      }
    }
    return out;
  });
  run('outputs', () => {
    const out: string[] = [];
    for (const [k, v] of Object.entries(e.outputs)) {
      const a = actual.outputs?.[k];
      if (!sameValue(undefined, v, a)) out.push(`output ${k}: expected ${show(v)}, got ${show(a)}`);
    }
    return out;
  });
  return { case: expectedCase.id, passed: mismatches.length === 0, checks: status, mismatches };
}
