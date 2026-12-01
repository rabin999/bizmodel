/**
 * The deterministic single-case interpreter (ADR-0001). It walks the parsed BPMN of a process,
 * one element per step, applying the process binding: actions on the virtual store, rule
 * conditions on gateway flows, called processes in nested frames. It never performs a real side
 * effect: human input and external calls are answered from the scenario and recorded.
 *
 * Scheduling, fixed so runs are reproducible:
 * - the innermost frame runs first: a call activity's process runs to its end before any other
 *   branch of the caller moves on;
 * - inside a frame, tokens run first-in first-out; a parallel split queues its branches in the
 *   order of the BPMN outgoing flows;
 * - an AND join fires when every incoming flow has a token; an OR join when no other token of the
 *   frame can still reach it.
 *
 * Failures: every element's actions are atomic (rolled back on failure). A failure is caught by an
 * error boundary event on the element (or an enclosing embedded sub-process); otherwise it ends
 * the frame, rolls back a transaction boundary (`transaction` on the call or the binding) and
 * propagates to the calling call activity, up to the top, where the run fails.
 */
import {
  applyTransition,
  Decimal,
  evaluate,
  evaluateRule,
  ExpressionError,
  fromJson,
  objectValue,
  StoreError,
  toJson,
  TransitionError,
  VirtualStore,
  type Action,
  type ElementBinding,
  type Evaluation,
  type Json,
  type ObjectValue,
  type Outcome,
  type ProcessBindingObject,
  type Savepoint,
  type ScenarioObject,
  type StoreSnapshot,
  type Value,
} from '@bizmodel/model';
import type { BusinessModel, ProcessInfo } from './project.js';
import type {
  CaseChange,
  Decision,
  Failure,
  InvariantViolation,
  RunResult,
  SimulatedExternalCall,
  SimulatedHumanInput,
  StepKind,
  TraceElement,
  TraceFrame,
  TraceStep,
} from './trace.js';

export const DEFAULT_MAX_STEPS = 1000;
const MAX_CALL_DEPTH = 32;

/** What to run when not running a stored scenario. */
export interface RunInput {
  readonly process: string;
  readonly inputs?: { readonly [key: string]: Json };
  readonly initialStore?: { readonly [entity: string]: readonly { readonly [key: string]: Json }[] };
  readonly humanResponses?: { readonly [key: string]: readonly { readonly [key: string]: Json }[] };
  readonly externalResponses?: { readonly [key: string]: readonly Json[] };
  readonly maxSteps?: number;
}

export interface RunOptions {
  /** Overrides the scenario's / input's step limit. */
  readonly maxSteps?: number;
}

/** The run cannot start: unknown scenario or process, or an initial store that breaks a constraint. */
export class RunSetupError extends Error {
  override readonly name = 'RunSetupError';
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** A business failure raised while executing an element. */
class ElementFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly explanation: readonly string[] = [],
  ) {
    super(message);
  }
}

interface Frame {
  readonly id: number;
  readonly depth: number;
  readonly process: ProcessInfo;
  readonly binding: ProcessBindingObject | undefined;
  readonly caseData: Map<string, Value>;
  readonly path: readonly string[];
  /** Tokens waiting to run: node id + the flow they came by. */
  readonly queue: { node: string; via: string | undefined }[];
  /** Tokens parked at joins: node id → flow ids that arrived (with repeats). */
  readonly parked: Map<string, string[]>;
  readonly savepoint: Savepoint | undefined;
  /** The caller frame and its call activity, when this frame is a called process. */
  readonly caller: { frame: Frame; element: string } | undefined;
  started: boolean;
}

export interface Run {
  /** Steps so far. */
  readonly trace: readonly TraceStep[];
  readonly done: boolean;
  /** Set once done. */
  readonly outcome: Outcome | undefined;
  /** Runs one element and returns its step; `undefined` once the run is done. */
  step(): TraceStep | undefined;
  /** Runs until the end (or the step limit) and returns the result. */
  runToEnd(): RunResult;
  /** The store as it is now. */
  snapshot(): StoreSnapshot;
  /** The top process's case data as it is now. */
  caseData(): { readonly [key: string]: Json };
  /** The result, once done. */
  result(): RunResult | undefined;
}

function shortType(qname: string | undefined, fallback: string): string {
  if (qname === undefined) return fallback;
  const local = qname.slice(qname.indexOf(':') + 1);
  return local.charAt(0).toLowerCase() + local.slice(1);
}

function quote(name: string, id: string): string {
  return name.trim().length > 0 ? `“${name}”` : id;
}

function jsonObject(m: ReadonlyMap<string, Value>): { [key: string]: Json } {
  const out: { [key: string]: Json } = {};
  for (const [k, v] of m) out[k] = toJson(v);
  return out;
}

function sameJson(a: Json | null, b: Json | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Does `value` fit a contract or human-input field type? (`reference` is a text id.) */
function fitsType(type: string, v: Value): boolean {
  if (v === null || type === 'any') return true;
  switch (type) {
    case 'text':
    case 'date':
    case 'enum':
    case 'reference':
      return typeof v === 'string';
    case 'number':
      return v instanceof Decimal && v.isInteger();
    case 'decimal':
      return v instanceof Decimal;
    case 'boolean':
      return typeof v === 'boolean';
    default:
      return true;
  }
}

class Interpreter implements Run {
  readonly trace: TraceStep[] = [];
  done = false;
  outcome: Outcome | undefined;
  private readonly store: VirtualStore;
  private readonly stack: Frame[] = [];
  private nextFrameId = 1;
  private failure: Failure | null = null;
  private violations: InvariantViolation[] = [];
  private readonly visited: string[] = [];
  private readonly humanUsed = new Map<string, number>();
  private readonly externalUsed = new Map<string, number>();
  private readonly maxSteps: number;
  private topCase: Map<string, Value> = new Map();
  private final: RunResult | undefined;

  constructor(
    private readonly model: BusinessModel,
    private readonly input: RunInput,
    private readonly scenarioId: string | null,
    options: RunOptions,
  ) {
    this.maxSteps = options.maxSteps ?? input.maxSteps ?? DEFAULT_MAX_STEPS;
    const process = model.processes.get(input.process);
    if (process === undefined) throw new RunSetupError('E-RUN-PROCESS', `unknown process ${input.process}`);
    this.store = new VirtualStore(model.catalog);
    try {
      this.store.load(input.initialStore ?? {});
    } catch (e) {
      if (e instanceof StoreError) throw new RunSetupError(e.code, `initial store: ${e.message}`);
      throw e;
    }
    const caseData = new Map<string, Value>();
    for (const [k, v] of Object.entries(input.inputs ?? {})) {
      try {
        caseData.set(k, fromJson(v, `case.${k}`));
      } catch (e) {
        throw new RunSetupError('E-RUN-INPUT', `input ${k}: ${(e as Error).message}`);
      }
    }
    this.topCase = caseData;
    this.stack.push(this.newFrame(process, caseData, [], undefined, false));
  }

  private newFrame(process: ProcessInfo, caseData: Map<string, Value>, path: readonly string[], caller: Frame['caller'], transaction: boolean): Frame {
    const binding = this.model.catalog.bindingOf(process.id);
    const isTx = transaction || binding?.transaction === true;
    return {
      id: this.nextFrameId++,
      depth: caller === undefined ? 0 : caller.frame.depth + 1,
      process,
      binding,
      caseData,
      path,
      queue: [],
      parked: new Map(),
      savepoint: isTx ? this.store.savepoint() : undefined,
      caller,
      started: false,
    };
  }

  /* ----------------------------------------------------------- helpers */

  private traceFrame(f: Frame): TraceFrame {
    const module = f.binding?.module ?? null;
    return { depth: f.depth, process: f.process.id, processName: f.process.name, module, path: f.path };
  }

  private traceElement(f: Frame, id: string): TraceElement {
    const node = f.process.ir.nodes[id];
    return { id, name: node?.name ?? '', type: shortType(f.process.types[id], node?.type ?? 'unknown') };
  }

  private elementBinding(f: Frame, id: string): ElementBinding | undefined {
    const elements = f.binding?.elements;
    return elements !== undefined && Object.prototype.hasOwnProperty.call(elements, id) ? elements[id] : undefined;
  }

  private vars(f: Frame, extra: [string, Value][] = []): Map<string, Value> {
    const m = new Map<string, Value>([['case', objectValue('case', f.caseData)]]);
    for (const [k, v] of extra) m.set(k, v);
    return m;
  }

  private evalExpr(f: Frame, source: string, what: string, extra: [string, Value][] = []): Evaluation {
    try {
      return evaluate(source, this.vars(f, extra), this.store);
    } catch (e) {
      if (e instanceof ExpressionError) throw new ElementFailure(e.code, `${what}: ${e.message}`);
      throw e;
    }
  }

  private evalRule(f: Frame, ruleId: string, what: string, extra: [string, Value][] = []): Evaluation {
    try {
      return evaluateRule(ruleId, this.vars(f, extra), this.store);
    } catch (e) {
      if (e instanceof ExpressionError) throw new ElementFailure(e.code, `${what}: ${e.message}`);
      throw e;
    }
  }

  private recordId(f: Frame, source: string, what: string): string {
    const v = this.evalExpr(f, source, what).value;
    if (typeof v !== 'string') throw new ElementFailure('E-EXPR-TYPE', `${what}: the record id must be text, got ${JSON.stringify(toJson(v))}`);
    return v;
  }

  private nextResponse<T>(kind: 'human' | 'external', key: string): T {
    const used = kind === 'human' ? this.humanUsed : this.externalUsed;
    const source = kind === 'human' ? this.input.humanResponses : this.input.externalResponses;
    const list = source !== undefined && Object.prototype.hasOwnProperty.call(source, key) ? (source[key] as readonly T[]) : undefined;
    const n = used.get(key) ?? 0;
    if (list === undefined || n >= list.length) {
      const what = kind === 'human' ? 'human input' : 'external call';
      throw new ElementFailure(
        'E-MISSING-RESPONSE',
        `the scenario has no ${n === 0 ? '' : `${n + 1}th `}simulated response for ${what} "${key}" (add it to ${kind === 'human' ? 'humanResponses' : 'externalResponses'}.${key})`,
      );
    }
    used.set(key, n + 1);
    return list[n]!;
  }

  /* ----------------------------------------------------------- actions */

  private runAction(f: Frame, a: Action, out: { explanation: string[]; external: SimulatedExternalCall[]; human: SimulatedHumanInput[]; notes: string[] }): void {
    const catalog = this.model.catalog;
    const entityName = (id: string): string => catalog.entities.get(id)?.name ?? id;
    switch (a.kind) {
      case 'create': {
        const values = new Map<string, Value>();
        for (const [k, src] of Object.entries(a.values)) values.set(k, this.evalExpr(f, src, `value of ${k}`).value);
        const id = this.store.create(a.entity, values);
        if (a.as !== undefined) f.caseData.set(a.as, id);
        out.notes.push(`created ${entityName(a.entity)} ${JSON.stringify(id)}`);
        return;
      }
      case 'read': {
        const id = this.recordId(f, a.id, `id of the ${entityName(a.entity)} to read`);
        if (!catalog.entities.has(a.entity)) throw new ElementFailure('E-STORE-ENTITY', `unknown entity ${a.entity}`);
        const record = this.store.get(a.entity, id);
        if (record === null && a.required) {
          throw new ElementFailure('E-STORE-NOT-FOUND', `${entityName(a.entity)} ${JSON.stringify(id)} does not exist`);
        }
        f.caseData.set(a.as, record);
        out.notes.push(record === null ? `found no ${entityName(a.entity)} ${JSON.stringify(id)}` : `read ${record.label}`);
        return;
      }
      case 'update': {
        const id = this.recordId(f, a.id, `id of the ${entityName(a.entity)} to update`);
        const values = new Map<string, Value>();
        const current = this.store.get(a.entity, id);
        for (const [k, src] of Object.entries(a.values)) {
          values.set(k, this.evalExpr(f, src, `value of ${k}`, current === null ? [] : [['record', current]]).value);
        }
        this.store.update(a.entity, id, values);
        out.notes.push(`updated ${entityName(a.entity)} ${JSON.stringify(id)} (${Object.keys(a.values).join(', ')})`);
        return;
      }
      case 'delete': {
        const id = this.recordId(f, a.id, `id of the ${entityName(a.entity)} to delete`);
        this.store.delete(a.entity, id);
        out.notes.push(`deleted ${entityName(a.entity)} ${JSON.stringify(id)}`);
        return;
      }
      case 'transition': {
        const machine = catalog.machines.get(a.machine);
        if (machine === undefined) throw new ElementFailure('E-REF-MISSING', `unknown state machine ${a.machine}`);
        const id = this.recordId(f, a.id, `id of the ${entityName(machine.entity)} to change`);
        const r = applyTransition(this.store, machine, a.transition, id, this.vars(f));
        out.explanation.push(...r.explanation);
        out.notes.push(`${entityName(machine.entity)} ${JSON.stringify(id)}: ${r.from} → ${r.to}`);
        return;
      }
      case 'calculate': {
        const ev = a.rule !== undefined ? this.evalRule(f, a.rule, `calculation ${a.rule}`) : this.evalExpr(f, a.expression!, `calculation of ${a.as}`);
        f.caseData.set(a.as, ev.value);
        out.explanation.push(ev.summary, ...ev.lines);
        out.notes.push(`calculated ${a.as}`);
        return;
      }
      case 'validate': {
        const rule = catalog.rules.get(a.rule);
        const ev = this.evalRule(f, a.rule, `validation ${a.rule}`);
        out.explanation.push(ev.summary, ...ev.lines);
        if (ev.value !== true) {
          const why = rule?.explanation === undefined ? '' : `: ${rule.explanation}`;
          throw new ElementFailure('E-VALIDATION-FAILED', `rule "${rule?.name ?? a.rule}" is not met${why}`, [ev.summary, ...ev.lines]);
        }
        out.notes.push(`checked “${rule?.name ?? a.rule}”`);
        return;
      }
      case 'humanInput': {
        const response = this.nextResponse<{ readonly [key: string]: Json }>('human', a.key);
        for (const field of a.fields) {
          const has = Object.prototype.hasOwnProperty.call(response, field.name);
          if (!has && field.required) throw new ElementFailure('E-HUMAN-INPUT', `human input "${a.key}" lacks ${field.name}`);
          if (!has) continue;
          const v = fromJson(response[field.name]!, `case.${field.name}`);
          if (!fitsType(field.type, v)) throw new ElementFailure('E-HUMAN-INPUT', `human input "${a.key}": ${field.name} must be ${field.type}`);
          f.caseData.set(field.name, v);
        }
        for (const k of Object.keys(response)) {
          if (!a.fields.some((x) => x.name === k)) throw new ElementFailure('E-HUMAN-INPUT', `human input "${a.key}" has an unexpected field ${k}`);
        }
        out.human.push({ key: a.key, prompt: a.prompt ?? null, response });
        out.notes.push(`human input “${a.key}” (simulated)`);
        return;
      }
      case 'externalCall': {
        const request: { [key: string]: Json } = {};
        for (const [k, src] of Object.entries(a.request)) request[k] = toJson(this.evalExpr(f, src, `request field ${k}`).value);
        const response = this.nextResponse<Json>('external', a.key);
        if (a.as !== undefined) f.caseData.set(a.as, fromJson(response, `case.${a.as}`));
        out.external.push({ key: a.key, system: a.system, operation: a.operation, request, response, simulated: true });
        out.notes.push(`simulated ${a.system}: ${a.operation} (not performed)`);
        return;
      }
      case 'fail':
        throw new ElementFailure(a.code, a.message);
    }
  }

  /* ---------------------------------------------------------- stepping */

  step(): TraceStep | undefined {
    if (this.done) return undefined;
    if (this.trace.length >= this.maxSteps) {
      const top = this.stack[this.stack.length - 1]!;
      this.finish('step-limit', {
        code: 'E-STEP-LIMIT',
        message: `stopped after ${this.maxSteps} steps (bounded): the process may loop without end`,
        element: top.queue[0]?.node ?? '',
        process: top.process.id,
        explanation: [],
      });
      return undefined;
    }
    const number = this.trace.length + 1;
    this.store.step = number;
    const logStart = this.store.changes().length;
    const frame = this.stack[this.stack.length - 1]!;
    const caseBefore = new Map(frame.caseData);
    const draft = this.advance(frame);
    const changes = this.store.changes().slice(logStart);
    const caseChanges: CaseChange[] = [];
    const after = draft.caseFrame.caseData;
    const before = draft.caseFrame === frame ? caseBefore : draft.caseBefore ?? new Map<string, Value>();
    for (const k of new Set([...before.keys(), ...after.keys()])) {
      const b = before.has(k) ? toJson(before.get(k)!) : null;
      const a = after.has(k) ? toJson(after.get(k)!) : null;
      if (!sameJson(b, a) || before.has(k) !== after.has(k)) caseChanges.push({ name: k, before: b, after: a });
    }
    const violations = this.checkInvariants();
    const step: TraceStep = {
      step: number,
      frame: this.traceFrame(draft.frame),
      element: this.traceElement(draft.frame, draft.element),
      kind: draft.kind,
      description: draft.description,
      ...(draft.decision === undefined ? {} : { decision: draft.decision }),
      explanation: draft.explanation,
      caseChanges,
      dataChanges: changes.filter((c) => c.op !== 'transition'),
      stateChanges: changes.filter((c) => c.op === 'transition'),
      external: draft.external,
      human: draft.human,
      ...(draft.failure === undefined ? {} : { failure: draft.failure }),
      ...(violations.length === 0 ? {} : { invariantViolations: violations }),
    };
    if (!draft.bookkeeping) this.visited.push(draft.element);
    this.trace.push(step);
    if (violations.length > 0) this.violations = violations;
    if (violations.length > 0 && this.outcome !== 'failed') {
      const first = violations[0]!;
      this.finish('invariant-violated', {
        code: 'E-INVARIANT',
        message: first.message,
        element: draft.element,
        process: draft.frame.process.id,
        explanation: first.explanation,
      });
    }
    return step;
  }

  private checkInvariants(): InvariantViolation[] {
    const out: InvariantViolation[] = [];
    for (const rule of this.model.catalog.rules.values()) {
      if (rule.kind !== 'invariant') continue;
      const targets: { entity?: string; id?: string; vars: Map<string, Value> }[] = [];
      if (rule.entity !== undefined) {
        for (const record of this.store.records(rule.entity)) {
          const id = record.fields.get('id');
          targets.push({ entity: rule.entity, id: typeof id === 'string' ? id : record.label, vars: new Map([['record', record]]) });
        }
      } else targets.push({ vars: new Map() });
      for (const t of targets) {
        let ev: Evaluation | undefined;
        let error: string | undefined;
        try {
          ev = evaluateRule(rule.id, t.vars, this.store);
        } catch (e) {
          if (!(e instanceof ExpressionError)) throw e;
          error = e.message;
        }
        if (ev?.value === true) continue;
        const where = t.entity === undefined ? '' : ` for ${this.model.catalog.entities.get(t.entity)?.name ?? t.entity} ${JSON.stringify(t.id)}`;
        const why = rule.explanation === undefined ? '' : `: ${rule.explanation}`;
        out.push({
          rule: rule.id,
          ruleName: rule.name,
          ...(t.entity === undefined ? {} : { entity: t.entity, id: t.id! }),
          message: error === undefined ? `invariant “${rule.name}” is broken${where}${why}` : `invariant “${rule.name}” could not be evaluated${where}: ${error}`,
          explanation: ev === undefined ? [] : [ev.summary, ...ev.lines],
        });
      }
    }
    return out;
  }

  private finish(outcome: Outcome, failure: Failure | null): void {
    this.done = true;
    this.outcome = outcome;
    this.failure = failure;
  }

  /** Executes one element of `frame` (or closes it). */
  private advance(frame: Frame): Draft {
    if (!frame.started) {
      frame.started = true;
      return this.startFrame(frame);
    }
    if (frame.queue.length === 0 && frame.parked.size > 0) this.releaseJoins(frame);
    const token = frame.queue.shift();
    if (token === undefined) return this.closeFrame(frame);
    const node = frame.process.ir.nodes[token.node]!;
    const binding = this.elementBinding(frame, token.node);
    const name = quote(node.name, token.node);
    switch (node.type) {
      case 'start':
        return this.pass(frame, token.node, 'start', `Started at ${name}.`);
      case 'end': {
        if (binding?.fail !== undefined) {
          return this.fail(frame, token.node, 'end', `Reached error end ${name}.`, new ElementFailure(binding.fail.code, binding.fail.message));
        }
        return this.draft(frame, token.node, 'end', `Reached end ${name}.`);
      }
      case 'terminate': {
        frame.queue.length = 0;
        frame.parked.clear();
        return this.draft(frame, token.node, 'end', `Reached terminate end ${name}: every other branch of this process stops.`);
      }
      case 'task':
        return this.task(frame, token.node, binding);
      case 'xor':
      case 'or':
        return this.gateway(frame, token.node, token.via, node.type);
      case 'and':
        return this.andGateway(frame, token.node, token.via);
      case 'timer':
        return this.pass(frame, token.node, 'event', `${name}: timer or catch event passed at once (time is not simulated in a case run).`);
      case 'throw':
        return this.pass(frame, token.node, 'event', `Passed event ${name}.`);
      case 'errorBoundary':
        return this.pass(frame, token.node, 'boundary', `Error boundary ${name} took over: continuing on its path.`);
      case 'eventGateway':
        return this.fail(
          frame,
          token.node,
          'gateway',
          `Event-based gateway ${name}.`,
          new ElementFailure('E-UNSUPPORTED', 'event-based gateways are not supported by the case engine yet; model the choice with an exclusive gateway and rules'),
        );
    }
  }

  private startFrame(frame: Frame): Draft {
    const ir = frame.process.ir;
    const starts = Object.keys(ir.nodes).filter((id) => ir.nodes[id]!.type === 'start' && ir.nodes[id]!.incoming.length === 0);
    const chosen = frame.binding?.start ?? starts[0];
    const startId = chosen ?? '';
    const contract = frame.binding?.contract;
    if (chosen === undefined || ir.nodes[chosen]?.type !== 'start') {
      return this.fail(frame, startId, 'start', `Process ${quote(frame.process.name, frame.process.id)} cannot start.`, new ElementFailure('E-NO-START', `no start event ${chosen === undefined ? '' : chosen}`.trim()));
    }
    for (const input of contract?.inputs ?? []) {
      let v = frame.caseData.get(input.name);
      // Decimal text ("19.90") is how files carry exact numbers: read it as a number.
      if ((input.type === 'decimal' || input.type === 'number') && typeof v === 'string' && Decimal.isDecimalText(v)) {
        v = Decimal.parse(v);
        frame.caseData.set(input.name, v);
      }
      if (input.required && (v === undefined || v === null)) {
        return this.fail(frame, startId, 'start', `Process ${quote(frame.process.name, frame.process.id)} cannot start.`, new ElementFailure('E-CONTRACT-INPUT', `required input ${input.name} is missing`));
      }
      if (v !== undefined && !fitsType(input.type, v)) {
        return this.fail(frame, startId, 'start', `Process ${quote(frame.process.name, frame.process.id)} cannot start.`, new ElementFailure('E-CONTRACT-INPUT', `input ${input.name} must be ${input.type}`));
      }
    }
    this.moveOn(frame, chosen);
    const inputs = [...frame.caseData].map(([k, v]) => `${k} = ${JSON.stringify(toJson(v))}`);
    return this.draft(frame, chosen, 'start', `Process ${quote(frame.process.name, frame.process.id)} started at ${quote(ir.nodes[chosen]!.name, chosen)}${inputs.length > 0 ? ` with ${inputs.join(', ')}` : ''}.`);
  }

  private closeFrame(frame: Frame): Draft {
    const parked = [...frame.parked.keys()];
    if (parked.length > 0) {
      return this.fail(frame, parked[0]!, 'join', `Join ${quote(frame.process.ir.nodes[parked[0]!]!.name, parked[0]!)} waits forever.`, new ElementFailure('E-DEADLOCK', 'a join waits for branches that can no longer arrive'));
    }
    this.stack.pop();
    const caller = frame.caller;
    if (caller === undefined) {
      this.finish('completed', null);
      return this.draft(frame, this.lastEnd(frame), 'end', `Process ${quote(frame.process.name, frame.process.id)} completed.`, { closing: true });
    }
    const callerFrame = caller.frame;
    const before = new Map(callerFrame.caseData);
    const call = this.elementBinding(callerFrame, caller.element)?.call;
    const explanation: string[] = [];
    try {
      const outputs = frame.binding?.contract.outputs ?? [];
      for (const o of outputs) {
        if (o.required && (frame.caseData.get(o.name) ?? null) === null) {
          throw new ElementFailure('E-CONTRACT-OUTPUT', `called process ${frame.process.id} did not produce required output ${o.name}`);
        }
      }
      const result = objectValue(`result of ${frame.process.name}`, frame.caseData);
      for (const [k, src] of Object.entries(call?.outputs ?? {})) {
        const ev = this.evalExpr(callerFrame, src, `output ${k}`, [['result', result]]);
        explanation.push(`${k} = ${ev.summary}`);
        callerFrame.caseData.set(k, ev.value);
      }
    } catch (e) {
      if (!(e instanceof ElementFailure)) throw e;
      return this.fail(callerFrame, caller.element, 'return', `Returning from ${quote(frame.process.name, frame.process.id)} failed.`, e, { caseBefore: before });
    }
    this.moveOn(callerFrame, caller.element);
    const node = callerFrame.process.ir.nodes[caller.element]!;
    return this.draft(callerFrame, caller.element, 'return', `Returned from ${quote(frame.process.name, frame.process.id)} to ${quote(node.name, caller.element)}.`, {
      explanation,
      caseBefore: before,
      closing: true,
    });
  }

  private lastEnd(frame: Frame): string {
    for (let i = this.trace.length - 1; i >= 0; i -= 1) {
      const s = this.trace[i]!;
      if (s.frame.process === frame.process.id && s.frame.depth === frame.depth) return s.element.id;
    }
    return '';
  }

  /** Queues tokens on every outgoing flow of `id`. */
  private moveOn(frame: Frame, id: string, flows?: readonly string[]): void {
    const node = frame.process.ir.nodes[id]!;
    for (const flowId of flows ?? node.outgoing) {
      const flow = frame.process.ir.flows[flowId]!;
      this.arrive(frame, flow.to, flowId);
    }
    // After every token of this move is placed, so an OR join sees its siblings.
    this.releaseJoins(frame);
  }

  private arrive(frame: Frame, to: string, via: string): void {
    const target = frame.process.ir.nodes[to]!;
    const isJoin = target.incoming.length > 1 && (target.type === 'and' || target.type === 'or');
    if (!isJoin) {
      frame.queue.push({ node: to, via });
      return;
    }
    const list = frame.parked.get(to) ?? [];
    list.push(via);
    frame.parked.set(to, list);
  }

  /** Moves ready joins from parked to the queue. */
  private releaseJoins(frame: Frame): void {
    for (const [id, arrived] of [...frame.parked]) {
      const node = frame.process.ir.nodes[id]!;
      let ready = false;
      if (node.type === 'and') ready = node.incoming.every((f) => arrived.includes(f));
      else ready = !this.canStillReach(frame, id);
      if (!ready) continue;
      if (node.type === 'and') {
        for (const f of node.incoming) arrived.splice(arrived.indexOf(f), 1);
        if (arrived.length === 0) frame.parked.delete(id);
      } else frame.parked.delete(id);
      frame.queue.push({ node: id, via: undefined });
    }
  }

  /** Can any queued token (or another parked join) of `frame` still reach `target`? */
  private canStillReach(frame: Frame, target: string): boolean {
    const ir = frame.process.ir;
    const starts = [...frame.queue.map((t) => t.node), ...[...frame.parked.keys()].filter((k) => k !== target)];
    const seen = new Set<string>();
    const work = [...starts];
    while (work.length > 0) {
      const n = work.pop()!;
      if (n === target) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      for (const f of ir.nodes[n]?.outgoing ?? []) work.push(ir.flows[f]!.to);
    }
    return false;
  }

  private pass(frame: Frame, id: string, kind: StepKind, description: string): Draft {
    this.moveOn(frame, id);
    return this.draft(frame, id, kind, description);
  }

  private task(frame: Frame, id: string, binding: ElementBinding | undefined): Draft {
    const node = frame.process.ir.nodes[id]!;
    const name = quote(node.name, id);
    const isCall = frame.process.types[id] === 'bpmn:CallActivity';
    const out = { explanation: [] as string[], external: [] as SimulatedExternalCall[], human: [] as SimulatedHumanInput[], notes: [] as string[] };
    const sp = this.store.savepoint();
    try {
      for (const a of binding?.actions ?? []) this.runAction(frame, a, out);
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      const undone = this.store.rollback(sp);
      return this.fail(frame, id, 'task', `${name} failed.`, failure, { ...out, undone });
    }
    if (isCall && binding?.call !== undefined) return this.call(frame, id, binding, out);
    this.moveOn(frame, id);
    const did = out.notes.length > 0 ? `: ${out.notes.join('; ')}` : binding === undefined ? ' (no business actions bound)' : '';
    const plain = isCall ? ' (a call activity with no called process bound runs as a plain step)' : '';
    return this.draft(frame, id, 'task', `Did ${name}${did}.${plain}`, out);
  }

  private call(frame: Frame, id: string, binding: ElementBinding, out: { explanation: string[]; external: SimulatedExternalCall[]; human: SimulatedHumanInput[]; notes: string[] }): Draft {
    const call = binding.call!;
    const node = frame.process.ir.nodes[id]!;
    const callee = this.model.processes.get(call.process);
    if (callee === undefined) {
      return this.fail(frame, id, 'call', `${quote(node.name, id)} cannot call.`, new ElementFailure('E-REF-MISSING', `called process ${call.process} does not exist`), out);
    }
    if (this.stack.length >= MAX_CALL_DEPTH) {
      return this.fail(frame, id, 'call', `${quote(node.name, id)} cannot call.`, new ElementFailure('E-CALL-DEPTH', `calls nested deeper than ${MAX_CALL_DEPTH} (recursive processes?)`), out);
    }
    const inputs = new Map<string, Value>();
    try {
      for (const [k, src] of Object.entries(call.inputs)) {
        const ev = this.evalExpr(frame, src, `input ${k} of ${callee.id}`);
        inputs.set(k, ev.value);
        out.explanation.push(`${k} = ${ev.summary}`);
      }
    } catch (e) {
      if (!(e instanceof ElementFailure)) throw e;
      return this.fail(frame, id, 'call', `${quote(node.name, id)} cannot call.`, e, out);
    }
    const calleeFrame = this.newFrame(callee, inputs, [...frame.path, id], { frame, element: id }, binding.transaction);
    this.stack.push(calleeFrame);
    const tx = calleeFrame.savepoint === undefined ? '' : ' inside a transaction (rolled back if it fails)';
    const list = [...inputs].map(([k, v]) => `${k} = ${JSON.stringify(toJson(v))}`).join(', ');
    return this.draft(frame, id, 'call', `${quote(node.name, id)} calls process ${quote(callee.name, callee.id)}${list.length > 0 ? ` with ${list}` : ''}${tx}.`, out);
  }

  private gateway(frame: Frame, id: string, via: string | undefined, type: 'xor' | 'or'): Draft {
    const ir = frame.process.ir;
    const node = ir.nodes[id]!;
    const name = quote(node.name, id);
    const label = type === 'xor' ? 'Exclusive gateway' : 'Inclusive gateway';
    if (node.outgoing.length <= 1) {
      void via;
      return this.pass(frame, id, 'gateway', `${label} ${name}: merged.`);
    }
    const explanation: string[] = [];
    const trueFlows: string[] = [];
    let defaultFlow: string | undefined;
    try {
      for (const flowId of node.outgoing) {
        const flow = ir.flows[flowId]!;
        if (flow.isDefault) {
          defaultFlow = flowId;
          continue;
        }
        const fb = frame.binding?.flows !== undefined && Object.prototype.hasOwnProperty.call(frame.binding.flows, flowId) ? frame.binding.flows[flowId] : undefined;
        if (fb === undefined) {
          throw new ElementFailure('E-NO-CONDITION', `flow ${quote(flow.name, flowId)} has no condition and is not the default flow`, explanation);
        }
        const ev = this.evalRule(frame, fb.condition, `condition of flow ${flowId}`);
        if (typeof ev.value !== 'boolean') {
          throw new ElementFailure('E-EXPR-TYPE', `condition of flow ${flowId} must be true or false, got ${JSON.stringify(toJson(ev.value))}`, [ev.summary, ...ev.lines]);
        }
        const taken = fb.negate ? !ev.value : ev.value;
        explanation.push(`${quote(flow.name, flowId)}: ${fb.negate ? 'not ' : ''}${ev.summary}${fb.negate ? ` → ${taken}` : ''}`, ...ev.lines.map((l) => `  ${l}`));
        if (taken) trueFlows.push(flowId);
      }
    } catch (e) {
      if (!(e instanceof ElementFailure)) throw e;
      return this.fail(frame, id, 'gateway', `${label} ${name} could not decide.`, e, { explanation });
    }
    let chosen: string[];
    if (type === 'xor') {
      chosen = trueFlows.slice(0, 1);
      if (trueFlows.length > 1) {
        explanation.push(`note: ${trueFlows.length} conditions are true; an exclusive gateway takes the first in BPMN order (${trueFlows[0]})`);
      }
    } else chosen = trueFlows;
    if (chosen.length === 0 && defaultFlow !== undefined) {
      chosen = [defaultFlow];
      explanation.push(`no condition is true: default flow ${quote(ir.flows[defaultFlow]!.name, defaultFlow)}`);
    }
    if (chosen.length === 0) {
      return this.fail(frame, id, 'gateway', `${label} ${name} could not decide.`, new ElementFailure('E-NO-OUTCOME', 'no outgoing condition is true and there is no default flow', explanation), { explanation });
    }
    this.moveOn(frame, id, chosen);
    const decision: Decision = {
      taken: chosen.map((f) => ({ flow: f, name: ir.flows[f]!.name, to: ir.flows[f]!.to })),
      explanation,
    };
    const names = chosen.map((f) => quote(ir.flows[f]!.name, f)).join(' and ');
    return this.draft(frame, id, 'gateway', `${label} ${name}: took ${names}.`, { decision });
  }

  private andGateway(frame: Frame, id: string, via: string | undefined): Draft {
    const ir = frame.process.ir;
    const node = ir.nodes[id]!;
    const name = quote(node.name, id);
    void via;
    this.moveOn(frame, id);
    const joined = node.incoming.length > 1 ? 'all branches arrived; ' : '';
    const split = node.outgoing.length > 1 ? `started ${node.outgoing.length} parallel branches in order ${node.outgoing.join(', ')}` : 'continued';
    const decision: Decision = {
      taken: node.outgoing.map((f) => ({ flow: f, name: ir.flows[f]!.name, to: ir.flows[f]!.to })),
      explanation: ['parallel gateway: every outgoing flow is taken'],
    };
    return this.draft(frame, id, node.incoming.length > 1 ? 'join' : 'gateway', `Parallel gateway ${name}: ${joined}${split}.`, { decision });
  }

  private asFailure(e: unknown): ElementFailure | undefined {
    if (e instanceof ElementFailure) return e;
    if (e instanceof StoreError) return new ElementFailure(e.code, e.message, e.explanation);
    if (e instanceof TransitionError) return new ElementFailure(e.code, e.message, e.explanation);
    if (e instanceof ExpressionError) return new ElementFailure(e.code, e.message);
    return undefined;
  }

  /** Error boundaries that catch a failure at `id`: on the element, then on enclosing sub-processes. */
  private boundaryFor(frame: Frame, id: string): { boundary: string; host: string } | undefined {
    const ir = frame.process.ir;
    const boundaries = Object.keys(ir.nodes).filter((n) => ir.nodes[n]!.type === 'errorBoundary');
    const hosts = [id];
    const seen = new Set<string>();
    for (let s = ir.nodes[id]?.subprocessId; s !== undefined && !seen.has(s); s = ir.subprocesses?.[s]?.parent) {
      seen.add(s);
      hosts.push(s);
    }
    for (const host of hosts) {
      const b = boundaries.find((n) => ir.nodes[n]!.attachedTo === host);
      if (b !== undefined) return { boundary: b, host };
    }
    return undefined;
  }

  private insideSubprocess(frame: Frame, node: string, sub: string): boolean {
    const ir = frame.process.ir;
    const seen = new Set<string>();
    for (let s = ir.nodes[node]?.subprocessId; s !== undefined && !seen.has(s); s = ir.subprocesses?.[s]?.parent) {
      if (s === sub) return true;
      seen.add(s);
    }
    return false;
  }

  /**
   * Handles a failure at element `id` of `frame`: a boundary catches it, or the frame ends and
   * the failure goes up to the caller. Returns the step draft (recorded in `frame`).
   */
  private fail(frame: Frame, id: string, kind: StepKind, description: string, error: ElementFailure, extra: DraftExtra = {}): Draft {
    let current = frame;
    let element = id;
    let rolledBack = extra.undone ?? 0;
    const through: string[] = [];
    const base = { code: error.code, message: error.message, element: id, process: frame.process.id, explanation: [...error.explanation] };
    let text = `${description} ${error.message}${/[.!?]$/.test(error.message) ? '' : '.'}`;
    for (;;) {
      const caught = this.boundaryFor(current, element);
      if (caught !== undefined) {
        if (caught.host !== element) {
          const sub = caught.host;
          const keep = current.queue.filter((t) => !this.insideSubprocess(current, t.node, sub));
          current.queue.length = 0;
          current.queue.push(...keep);
          for (const k of [...current.parked.keys()]) if (this.insideSubprocess(current, k, sub)) current.parked.delete(k);
        }
        current.queue.push({ node: caught.boundary, via: undefined });
        const boundaryNode = current.process.ir.nodes[caught.boundary]!;
        text += ` Caught by error boundary ${quote(boundaryNode.name, caught.boundary)}.`;
        const failure: Failure = { ...base, caughtBy: caught.boundary, ...(rolledBack > 0 ? { rolledBack } : {}), ...(through.length > 0 ? { propagatedThrough: through } : {}) };
        return this.draft(frame, id, kind, text, { ...extra, failure });
      }
      // The frame fails.
      if (current.savepoint !== undefined) {
        const n = this.store.rollback(current.savepoint);
        rolledBack += n;
        if (n > 0) text += ` Transaction of ${quote(current.process.name, current.process.id)} rolled back (${n} change${n === 1 ? '' : 's'} undone).`;
      }
      const idx = this.stack.indexOf(current);
      if (idx >= 0) this.stack.splice(idx);
      through.push(current.process.id);
      const caller = current.caller;
      if (caller === undefined) {
        const failure: Failure = { ...base, ...(rolledBack > 0 ? { rolledBack } : {}), ...(through.length > 1 ? { propagatedThrough: through } : {}) };
        this.finish('failed', failure);
        text += ' The case failed.';
        return this.draft(frame, id, kind, text, { ...extra, failure });
      }
      text += ` The failure goes up to ${quote(caller.frame.process.ir.nodes[caller.element]!.name, caller.element)}.`;
      current = caller.frame;
      element = caller.element;
    }
  }

  private draft(frame: Frame, element: string, kind: StepKind, description: string, extra: DraftExtra = {}): Draft {
    return {
      frame,
      caseFrame: frame,
      caseBefore: extra.caseBefore,
      element,
      kind,
      description,
      decision: extra.decision,
      explanation: extra.explanation ?? [],
      external: extra.external ?? [],
      human: extra.human ?? [],
      failure: extra.failure,
      bookkeeping: extra.closing === true,
    };
  }

  runToEnd(): RunResult {
    while (!this.done) this.step();
    return this.result()!;
  }

  snapshot(): StoreSnapshot {
    return this.store.snapshot();
  }

  caseData(): { readonly [key: string]: Json } {
    return jsonObject(this.topCase);
  }

  result(): RunResult | undefined {
    if (!this.done) return undefined;
    this.final ??= {
      outcome: this.outcome!,
      scenario: this.scenarioId,
      process: this.input.process,
      steps: this.trace.length,
      failure: this.failure,
      invariantViolations: this.violations,
      visited: [...this.visited],
      case: this.caseData(),
      store: this.snapshot(),
      trace: this.trace,
    };
    return this.final;
  }
}

interface DraftExtra {
  decision?: Decision;
  explanation?: string[];
  external?: SimulatedExternalCall[];
  human?: SimulatedHumanInput[];
  failure?: Failure;
  caseBefore?: Map<string, Value>;
  undone?: number;
  started?: boolean;
  closing?: boolean;
  notes?: string[];
}

interface Draft {
  frame: Frame;
  caseFrame: Frame;
  caseBefore: Map<string, Value> | undefined;
  element: string;
  kind: StepKind;
  description: string;
  decision: Decision | undefined;
  explanation: string[];
  external: SimulatedExternalCall[];
  human: SimulatedHumanInput[];
  failure: Failure | undefined;
  /** A completion or return step: it executes no element, so it is not in `visited`. */
  bookkeeping: boolean;
}

/** The scenario's run input. */
export function scenarioInput(s: ScenarioObject): RunInput {
  return {
    process: s.process,
    inputs: s.inputs,
    initialStore: s.initialStore,
    humanResponses: s.humanResponses,
    externalResponses: s.externalResponses,
    ...(s.maxSteps === undefined ? {} : { maxSteps: s.maxSteps }),
  };
}

/**
 * Starts a run of a stored scenario (by id) or of explicit inputs. Nothing executes until `step()`
 * or `runToEnd()`. Throws `RunSetupError` when the run cannot start.
 */
export function createRun(model: BusinessModel, what: string | RunInput, options: RunOptions = {}): Run {
  if (typeof what === 'string') {
    const s = model.catalog.scenarios.get(what);
    if (s === undefined) throw new RunSetupError('E-RUN-SCENARIO', `unknown scenario ${what}`);
    return new Interpreter(model, scenarioInput(s), s.id, options);
  }
  return new Interpreter(model, what, null, options);
}

/** A record view as JSON (for callers that hold `ObjectValue`s). */
export function recordJson(v: ObjectValue): { [key: string]: Json } {
  return jsonObject(v.fields);
}
