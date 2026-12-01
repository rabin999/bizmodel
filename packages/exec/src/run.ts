/**
 * The deterministic single-case interpreter (ADR-0001, ADR-0010). It walks the case graph of a
 * process (`graph.ts`: the parsed BPMN plus timers, messages and compensation), one element per
 * step, applying the process binding: actions on the virtual store, rule conditions on gateway
 * flows, called processes in nested frames. It never performs a real side effect and never waits
 * for real: human input and external calls are answered from the scenario, and time is a
 * simulated clock that only moves when nothing else can run.
 *
 * Scheduling, fixed so runs are reproducible:
 * - process instances run in the order they started (the scenario's first; then the ones a
 *   message start event created); inside an instance the innermost frame with work runs first
 *   (a called process runs to its end, or until it waits, before other caller branches move);
 * - inside a frame, tokens run first-in first-out; a parallel split queues its branches in the
 *   order of the BPMN outgoing flows; multi-instance instances run in collection order;
 * - an AND join fires when every incoming flow has a token; an OR join when no other token of the
 *   frame (queued or waiting) can still reach it;
 * - when no frame can move, the clock jumps to the earliest pending moment (timers, tasks that
 *   take time, scenario messages; ties in the order they were armed) and that one fires; when
 *   nothing is pending and something still waits for a message, the run fails and says what is
 *   missing (bounded: checked when nothing else could happen).
 *
 * Failures: every element's actions are atomic (rolled back on failure). A failure is caught by an
 * error boundary event on the element (or an enclosing embedded sub-process); otherwise it ends
 * the frame — a transaction boundary first runs the compensation handlers of its completed
 * activities in reverse order, then rolls back — and propagates to the calling call activity, up
 * to the top, where the run fails.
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
import { DEFAULT_START, formatDuration, formatTime, parseDateTime, parseDuration } from './clock.js';
import type { CaseGraph, CaseNode } from './graph.js';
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
  TraceMessage,
  TraceStep,
} from './trace.js';

export const DEFAULT_MAX_STEPS = 1000;
const MAX_CALL_DEPTH = 32;
/** Most instances one multi-instance activity may start. */
export const MAX_INSTANCES = 1000;

/** A message that arrives from outside the model at a moment of the simulated clock. */
export interface ScenarioMessage {
  readonly name: string;
  readonly at?: string | undefined;
  readonly correlation?: Json | undefined;
  readonly payload?: { readonly [key: string]: Json } | undefined;
}

/** What to run when not running a stored scenario. */
export interface RunInput {
  readonly process: string;
  readonly inputs?: { readonly [key: string]: Json };
  readonly initialStore?: { readonly [entity: string]: readonly { readonly [key: string]: Json }[] };
  readonly humanResponses?: { readonly [key: string]: readonly { readonly [key: string]: Json }[] };
  readonly externalResponses?: { readonly [key: string]: readonly Json[] };
  readonly maxSteps?: number;
  /** Simulated clock start (UTC date-time; default 2000-01-01T00:00:00Z). */
  readonly startAt?: string;
  /** Task element id → simulated time per visit (ISO durations). */
  readonly durations?: { readonly [element: string]: readonly string[] };
  /** Messages from outside, at moments of the simulated clock. */
  readonly messages?: readonly ScenarioMessage[];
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

interface Message {
  readonly name: string;
  readonly key: Json | null;
  readonly payload: { readonly [key: string]: Json };
  readonly from: string;
}

interface Token {
  node: string;
  via: string | undefined;
  /** Multi-instance: 0-based instance; standard loop: 1-based iteration. */
  instance?: number;
  iteration?: number;
  /** A task that took simulated time: its time is over, now it completes. */
  complete?: boolean;
  /** A message delivered to this catch event / receive task. */
  message?: Message;
  /** The event-based gateway whose race this event won. */
  gateway?: { id: string; flow: string };
}

/** Running state of an activity with a loop or multi-instance marker. */
interface Activity {
  readonly kind: 'loop' | 'mi';
  readonly maximum: number;
  readonly items: readonly Value[];
  readonly sequential: boolean;
  readonly as: string;
  done: number;
  next: number;
}

interface Compensable {
  readonly host: string;
  readonly handler: string;
}

type Continuation =
  | { readonly kind: 'continue'; readonly node: string }
  | { readonly kind: 'fail'; readonly error: ElementFailure; readonly base: FailureBase; readonly through: string[]; rolledBack: number };

interface FailureBase {
  readonly code: string;
  readonly message: string;
  readonly element: string;
  readonly process: string;
  readonly explanation: string[];
}

interface Frame {
  readonly id: number;
  readonly depth: number;
  /** 0 for the instance the run started; 1, 2… for instances a message started. */
  readonly instance: number;
  readonly process: ProcessInfo;
  readonly graph: CaseGraph;
  readonly binding: ProcessBindingObject | undefined;
  readonly caseData: Map<string, Value>;
  readonly path: readonly string[];
  /** Tokens ready to run. */
  readonly queue: Token[];
  /** Tokens parked at joins: node id → flow ids that arrived (with repeats). */
  readonly parked: Map<string, string[]>;
  readonly savepoint: Savepoint | undefined;
  /** The caller frame, its call activity and the token that called (loops, instances). */
  readonly caller: { frame: Frame; element: string; token: Token } | undefined;
  /** Running loop / multi-instance activities by node id. */
  readonly activities: Map<string, Activity>;
  /** Completed activities with a compensation handler, in completion order. */
  readonly compensable: Compensable[];
  compensating: { pending: Compensable[]; total: number; then: Continuation } | undefined;
  started: boolean;
  /** Start event to use (message start). */
  startNode?: string;
  startedBy?: Message;
}

interface Wait {
  readonly seq: number;
  readonly frame: Frame | undefined;
  readonly node: string;
  readonly kind: 'timer' | 'task' | 'message' | 'boundary' | 'arrival';
  /** Clock moment it fires (timers, tasks, boundaries, arrivals). */
  readonly due?: number;
  /** Message waits: name and correlation key (`undefined`: any key). */
  readonly message?: { readonly name: string; readonly key: Json | null | undefined };
  /** Event-based gateway race this wait belongs to. */
  readonly group?: number;
  readonly gateway?: { id: string; flow: string };
  /** Boundary timer: the activity it is attached to. */
  readonly host?: string;
  /** Task waits: the token to complete. */
  readonly token?: Token;
  /** Scenario message arrivals. */
  readonly arrival?: Message;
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
  if (qname === undefined || qname === '') return fallback;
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

function sameJson(a: Json | null | undefined, b: Json | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function own<T>(record: { readonly [key: string]: T } | undefined, key: string): T | undefined {
  return record !== undefined && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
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

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  return `${n}${s}`;
}

type Out = { explanation: string[]; external: SimulatedExternalCall[]; human: SimulatedHumanInput[]; notes: string[]; messages: TraceMessage[] };
const newOut = (): Out => ({ explanation: [], external: [], human: [], notes: [], messages: [] });

/** Does the model or the input use the simulated clock? (Then every step carries `at`.) */
function usesClock(model: BusinessModel, input: RunInput): boolean {
  if (input.startAt !== undefined || input.durations !== undefined || input.messages !== undefined) return true;
  for (const p of model.processes.values()) {
    for (const n of Object.values(p.graph.nodes)) if (n.isTimer === true || n.type === 'eventGateway') return true;
  }
  return false;
}

class Interpreter implements Run {
  readonly trace: TraceStep[] = [];
  done = false;
  outcome: Outcome | undefined;
  private readonly store: VirtualStore;
  /** Live frames of every instance, in creation order. */
  private readonly frames: Frame[] = [];
  private readonly waits: Wait[] = [];
  private readonly mailbox: Message[] = [];
  private nextFrameId = 1;
  private nextInstance = 1;
  private nextSeq = 1;
  private failure: Failure | null = null;
  private violations: InvariantViolation[] = [];
  private readonly visited: string[] = [];
  private readonly humanUsed = new Map<string, number>();
  private readonly externalUsed = new Map<string, number>();
  private readonly durationUsed = new Map<string, number>();
  private readonly maxSteps: number;
  private readonly topCase: Map<string, Value>;
  private final: RunResult | undefined;
  private readonly timed: boolean;
  private readonly start: number;
  private clock: number;

  constructor(
    private readonly model: BusinessModel,
    private readonly input: RunInput,
    private readonly scenarioId: string | null,
    options: RunOptions,
  ) {
    this.maxSteps = options.maxSteps ?? input.maxSteps ?? DEFAULT_MAX_STEPS;
    const process = model.processes.get(input.process);
    if (process === undefined) throw new RunSetupError('E-RUN-PROCESS', `unknown process ${input.process}`);
    const start = parseDateTime(input.startAt ?? DEFAULT_START);
    if (start === undefined) throw new RunSetupError('E-RUN-CLOCK', `startAt ${JSON.stringify(input.startAt)} is not a UTC date-time like 2026-01-05T09:00:00Z`);
    this.start = start;
    this.clock = start;
    this.timed = usesClock(model, input);
    for (const [el, list] of Object.entries(input.durations ?? {})) {
      for (const d of list) if (parseDuration(d) === undefined) throw new RunSetupError('E-RUN-CLOCK', `durations.${el}: ${JSON.stringify(d)} is not an ISO 8601 duration of weeks, days, hours, minutes or seconds`);
    }
    for (const [i, m] of (input.messages ?? []).entries()) {
      const at = m.at === undefined ? start : parseDuration(m.at) !== undefined ? start + parseDuration(m.at)! : parseDateTime(m.at);
      if (at === undefined) throw new RunSetupError('E-RUN-CLOCK', `messages[${i}].at ${JSON.stringify(m.at)} is neither a duration (PT2H) nor a UTC date-time`);
      const arrival: Message = { name: m.name, key: m.correlation ?? null, payload: m.payload ?? {}, from: 'scenario' };
      this.waits.push({ seq: this.nextSeq++, frame: undefined, node: '', kind: 'arrival', due: Math.max(at, start), arrival });
    }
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
    this.frames.push(this.newFrame(process, caseData, [], undefined, false, 0));
  }

  private newFrame(process: ProcessInfo, caseData: Map<string, Value>, path: readonly string[], caller: Frame['caller'], transaction: boolean, instance: number): Frame {
    const binding = this.model.catalog.bindingOf(process.id);
    const isTx = transaction || binding?.transaction === true;
    return {
      id: this.nextFrameId++,
      depth: caller === undefined ? 0 : caller.frame.depth + 1,
      instance,
      process,
      graph: process.graph,
      binding,
      caseData,
      path,
      queue: [],
      parked: new Map(),
      savepoint: isTx ? this.store.savepoint() : undefined,
      caller,
      activities: new Map(),
      compensable: [],
      compensating: undefined,
      started: false,
    };
  }

  /* ----------------------------------------------------------- helpers */

  private traceFrame(f: Frame): TraceFrame {
    const module = f.binding?.module ?? null;
    return { depth: f.depth, process: f.process.id, processName: f.process.name, module, path: f.path, ...(f.instance > 0 ? { instance: f.instance } : {}) };
  }

  private traceElement(f: Frame, id: string): TraceElement {
    const node = f.graph.nodes[id];
    return { id, name: node?.name ?? '', type: shortType(f.process.types[id] ?? node?.bpmnType, node?.type ?? 'unknown') };
  }

  private elementBinding(f: Frame, id: string): ElementBinding | undefined {
    return own(f.binding?.elements, id);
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
    const list = own(source, key) as readonly T[] | undefined;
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

  private now(): string {
    return formatTime(this.clock);
  }

  private children(f: Frame): Frame[] {
    return this.frames.filter((g) => g.caller?.frame === f);
  }

  /** Removes `f` and every frame it called (and their waits). Rolls back nothing. */
  private removeTree(f: Frame): void {
    for (const c of this.children(f)) this.removeTree(c);
    const i = this.frames.indexOf(f);
    if (i >= 0) this.frames.splice(i, 1);
    this.removeWaits((w) => w.frame === f);
  }

  private removeWaits(match: (w: Wait) => boolean): Wait[] {
    const removed: Wait[] = [];
    for (let i = this.waits.length - 1; i >= 0; i -= 1) {
      if (match(this.waits[i]!)) removed.unshift(...this.waits.splice(i, 1));
    }
    return removed;
  }

  private addWait(w: Omit<Wait, 'seq'>): Wait {
    const wait = { ...w, seq: this.nextSeq++ } as Wait;
    this.waits.push(wait);
    return wait;
  }

  /* ------------------------------------------------------------ timers */

  /** When the timer at `id` fires, armed now. Throws ElementFailure for a bad definition. */
  private timerDue(f: Frame, id: string): { due: number; text: string } {
    const node = f.graph.nodes[id]!;
    const tb = this.elementBinding(f, id)?.timer;
    const name = quote(node.name, id);
    const duration = tb?.duration ?? (tb === undefined ? node.timerDefinition?.duration : undefined);
    if (duration !== undefined) {
      const ms = parseDuration(duration);
      if (ms === undefined) throw new ElementFailure('E-TIMER-DEFINITION', `timer ${name}: ${JSON.stringify(duration)} is not an ISO 8601 duration of weeks, days, hours, minutes or seconds`);
      return { due: this.clock + ms, text: `after ${formatDuration(ms)} (${duration})` };
    }
    let dateText: string | undefined;
    if (tb?.date !== undefined) {
      const v = this.evalExpr(f, tb.date, `date of timer ${id}`).value;
      if (typeof v !== 'string') throw new ElementFailure('E-TIMER-DEFINITION', `timer ${name}: its date must be a UTC date-time text, got ${JSON.stringify(toJson(v))}`);
      dateText = v;
    } else if (tb === undefined) dateText = node.timerDefinition?.date;
    if (dateText !== undefined) {
      const ms = parseDateTime(dateText);
      if (ms === undefined) throw new ElementFailure('E-TIMER-DEFINITION', `timer ${name}: ${JSON.stringify(dateText)} is not a UTC date-time like 2026-01-05T09:00:00Z`);
      return { due: Math.max(ms, this.clock), text: ms <= this.clock ? `at ${dateText} (already passed: fires at once)` : `at ${dateText}` };
    }
    if (node.timerDefinition?.cycle !== undefined) {
      throw new ElementFailure('E-TIMER-DEFINITION', `timer ${name}: cycles (${node.timerDefinition.cycle}) are not run by the case engine; give a duration or a date`);
    }
    return { due: this.clock, text: 'with no time given (fires at once)' };
  }

  /** Arms the timer boundary events of an activity that is starting. */
  private armBoundaries(f: Frame, host: string): string[] {
    const notes: string[] = [];
    for (const [id, n] of Object.entries(f.graph.nodes)) {
      if (n.attachedTo !== host || n.type !== 'timer') continue;
      const { due, text } = this.timerDue(f, id);
      this.addWait({ frame: f, node: id, kind: 'boundary', due, host });
      notes.push(`deadline ${quote(n.name, id)} armed ${text}, due ${formatTime(due)}`);
    }
    return notes;
  }

  /* ----------------------------------------------------------- actions */

  private runAction(f: Frame, a: Action, out: Out): void {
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

  /* ---------------------------------------------------------- messages */

  private messageName(f: Frame, id: string): string | undefined {
    return this.elementBinding(f, id)?.message?.name ?? f.graph.nodes[id]?.messageName;
  }

  /** The correlation key a receiver waits for (`undefined`: any key). */
  private receiverKey(f: Frame, id: string): Json | null | undefined {
    const c = this.elementBinding(f, id)?.message?.correlation;
    return c === undefined ? undefined : toJson(this.evalExpr(f, c, `correlation of ${id}`).value);
  }

  private matches(name: string, key: Json | null | undefined, m: Message): boolean {
    return m.name === name && (key === undefined || sameJson(key, m.key));
  }

  /** Builds and sends the message of a throw event, end event or send task. */
  private send(f: Frame, id: string, out: Out): void {
    const mb = this.elementBinding(f, id)?.message;
    const name = this.messageName(f, id);
    if (name === undefined) return;
    const key = mb?.correlation === undefined ? null : toJson(this.evalExpr(f, mb.correlation, `correlation of ${id}`).value);
    const payload: { [key: string]: Json } = {};
    for (const [k, src] of Object.entries(mb?.payload ?? {})) payload[k] = toJson(this.evalExpr(f, src, `message field ${k}`).value);
    const message: Message = { name, key, payload, from: f.process.id };
    const delivery = this.deliver(message);
    out.messages.push({ direction: 'sent', name, key, payload, from: f.process.id, delivery });
    out.notes.push(`sent message “${name}”${key === null ? '' : ` (key ${JSON.stringify(key)})`}: ${delivery}`);
  }

  /** Hands a message to a waiting receiver, a message start event or the mailbox. Says which. */
  private deliver(m: Message): string {
    const wait = this.waits.filter((w) => w.kind === 'message' && this.matches(w.message!.name, w.message!.key, m)).sort((a, b) => a.seq - b.seq)[0];
    if (wait !== undefined) {
      const f = wait.frame!;
      this.removeWaits((w) => w === wait || (wait.group !== undefined && w.group === wait.group));
      f.queue.push({ ...(wait.token ?? { node: wait.node, via: wait.gateway?.flow }), message: m, ...(wait.gateway === undefined ? {} : { gateway: wait.gateway }) });
      const node = f.graph.nodes[wait.node]!;
      return `delivered to ${quote(node.name, wait.node)} of process ${quote(f.process.name, f.process.id)}, which was waiting for it`;
    }
    for (const p of this.model.processes.values()) {
      const binding = this.model.catalog.bindingOf(p.id);
      for (const [id, n] of Object.entries(p.graph.nodes)) {
        if (n.type !== 'start' || n.messageRole !== 'start') continue;
        const name = own(binding?.elements, id)?.message?.name ?? n.messageName;
        if (name !== m.name) continue;
        const instance = this.nextInstance++;
        const frame = this.newFrame(p, new Map(), [], undefined, false, instance);
        frame.startNode = id;
        frame.startedBy = m;
        this.frames.push(frame);
        return `started process ${quote(p.name, p.id)} at its message start event ${quote(n.name, id)} (instance ${instance})`;
      }
    }
    this.mailbox.push(m);
    return 'no receiver waits for it yet: kept until one does';
  }

  /** Applies a received message to the case (`outputs`, or the payload as is). */
  private receive(f: Frame, id: string, m: Message, out: Out): void {
    const mb = this.elementBinding(f, id)?.message;
    const message = objectValue(`message ${m.name}`, new Map(Object.entries(m.payload).map(([k, v]) => [k, fromJson(v, `message.${k}`)])));
    if (mb?.outputs !== undefined) {
      for (const [k, src] of Object.entries(mb.outputs)) {
        const ev = this.evalExpr(f, src, `output ${k} of message ${m.name}`, [['message', message]]);
        f.caseData.set(k, ev.value);
        out.explanation.push(`${k} = ${ev.summary}`);
      }
    } else for (const [k, v] of message.fields) f.caseData.set(k, v);
    out.messages.push({ direction: 'received', name: m.name, key: m.key, payload: m.payload, from: m.from });
  }

  /** Takes a matching message out of the mailbox, if one is there. */
  private fromMailbox(name: string, key: Json | null | undefined): Message | undefined {
    const i = this.mailbox.findIndex((m) => this.matches(name, key, m));
    return i < 0 ? undefined : this.mailbox.splice(i, 1)[0];
  }

  /* ---------------------------------------------------------- stepping */

  step(): TraceStep | undefined {
    if (this.done) return undefined;
    if (this.trace.length >= this.maxSteps) {
      const top = this.frames[this.frames.length - 1];
      this.finish('step-limit', {
        code: 'E-STEP-LIMIT',
        message: `stopped after ${this.maxSteps} steps (bounded): the process may loop without end`,
        element: top?.queue[0]?.node ?? '',
        process: top?.process.id ?? this.input.process,
        explanation: [],
      });
      return undefined;
    }
    const number = this.trace.length + 1;
    this.store.step = number;
    const logStart = this.store.changes().length;
    let draft: Draft | undefined;
    let caseBefore = new Map<string, Value>();
    let chosen: Frame | undefined;
    for (;;) {
      const frame = this.pick();
      if (frame !== undefined) {
        chosen = frame;
        caseBefore = new Map(frame.caseData);
        draft = this.advance(frame);
        break;
      }
      const next = this.waits.filter((w) => w.due !== undefined).sort((a, b) => a.due! - b.due! || (a.kind === 'task' ? 0 : 1) - (b.kind === 'task' ? 0 : 1) || a.seq - b.seq)[0];
      if (next !== undefined) {
        this.clock = Math.max(this.clock, next.due!);
        this.removeWaits((w) => w === next);
        if (next.kind === 'arrival') {
          this.deliver(next.arrival!);
          continue;
        }
        chosen = next.frame!;
        caseBefore = new Map(chosen.caseData);
        draft = this.fire(next);
        break;
      }
      const waiting = [...this.waits].sort((a, b) => a.seq - b.seq)[0];
      if (waiting !== undefined) {
        chosen = waiting.frame!;
        caseBefore = new Map(chosen.caseData);
        draft = this.stall(waiting);
        break;
      }
      // Nothing left anywhere (every instance ended).
      this.finish('completed', null);
      return undefined;
    }
    const changes = this.store.changes().slice(logStart);
    const caseChanges: CaseChange[] = [];
    const after = draft.caseFrame.caseData;
    const before = draft.caseFrame === chosen ? caseBefore : draft.caseBefore ?? new Map<string, Value>();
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
      ...(this.timed ? { at: this.now() } : {}),
      ...(draft.messages.length === 0 ? {} : { messages: draft.messages }),
      ...(draft.iteration === undefined ? {} : { iteration: draft.iteration }),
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

  /** The frame that runs next: lowest instance first, innermost frame with work first. */
  private pick(): Frame | undefined {
    const instances = [...new Set(this.frames.map((f) => f.instance))].sort((a, b) => a - b);
    for (const inst of instances) {
      const frames = this.frames.filter((f) => f.instance === inst);
      for (let i = frames.length - 1; i >= 0; i -= 1) if (this.hasWork(frames[i]!)) return frames[i];
    }
    return undefined;
  }

  private hasWork(f: Frame): boolean {
    if (!f.started || f.compensating !== undefined || f.queue.length > 0) return true;
    // Closable: nothing queued, nothing waiting, no called process still running.
    return !this.waits.some((w) => w.frame === f) && this.children(f).length === 0;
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
    if (frame.compensating !== undefined) return this.compensateNext(frame);
    if (frame.queue.length === 0 && frame.parked.size > 0) this.releaseJoins(frame);
    const token = frame.queue.shift();
    if (token === undefined) return this.closeFrame(frame);
    const node = frame.graph.nodes[token.node]!;
    const binding = this.elementBinding(frame, token.node);
    const name = quote(node.name, token.node);
    switch (node.type) {
      case 'start':
        return this.pass(frame, token.node, 'start', `Started at ${name}.`);
      case 'end': {
        const out = newOut();
        try {
          this.send(frame, token.node, out);
        } catch (e) {
          const failure = this.asFailure(e);
          if (failure === undefined) throw e;
          return this.fail(frame, token.node, 'end', `End ${name} could not send its message.`, failure, out);
        }
        if (binding?.fail !== undefined) {
          return this.fail(frame, token.node, 'end', `Reached error end ${name}.`, new ElementFailure(binding.fail.code, binding.fail.message), out);
        }
        const sent = out.notes.length > 0 ? ` ${out.notes.join('; ')}.` : '';
        return this.draft(frame, token.node, 'end', `Reached end ${name}.${sent}`, out);
      }
      case 'terminate': {
        this.clearFrame(frame);
        return this.draft(frame, token.node, 'end', `Reached terminate end ${name}: every other branch of this process stops.`);
      }
      case 'task':
        return this.activity(frame, token, binding);
      case 'xor':
      case 'or':
        return this.gateway(frame, token.node, token.via, node.type);
      case 'and':
        return this.andGateway(frame, token.node, token.via);
      case 'timer':
        return this.timerCatch(frame, token);
      case 'messageCatch':
        return this.messageCatch(frame, token);
      case 'throw': {
        const out = newOut();
        try {
          this.send(frame, token.node, out);
        } catch (e) {
          const failure = this.asFailure(e);
          if (failure === undefined) throw e;
          return this.fail(frame, token.node, 'event', `${name} could not send its message.`, failure, out);
        }
        this.moveOn(frame, token.node);
        return this.draft(frame, token.node, 'event', out.notes.length > 0 ? `${name}: ${out.notes.join('; ')}.` : `Passed event ${name}.`, out);
      }
      case 'errorBoundary':
        return this.pass(frame, token.node, 'boundary', `Error boundary ${name} took over: continuing on its path.`);
      case 'eventGateway':
        return this.eventGateway(frame, token.node);
      case 'compensationThrow':
        return this.compensationThrow(frame, token.node);
      case 'compensationBoundary':
        return this.pass(frame, token.node, 'boundary', `${name} passed.`);
    }
  }

  /** Drops every token, wait, running activity and called process of `frame`. */
  private clearFrame(frame: Frame): void {
    frame.queue.length = 0;
    frame.parked.clear();
    frame.activities.clear();
    frame.compensating = undefined;
    this.removeWaits((w) => w.frame === frame);
    for (const c of this.children(frame)) this.removeTree(c);
  }

  private startFrame(frame: Frame): Draft {
    const g = frame.graph;
    const starts = Object.keys(g.nodes).filter((id) => g.nodes[id]!.type === 'start' && g.nodes[id]!.incoming.length === 0);
    const chosen = frame.startNode ?? frame.binding?.start ?? starts[0];
    const startId = chosen ?? '';
    const contract = frame.binding?.contract;
    const cannot = `Process ${quote(frame.process.name, frame.process.id)} cannot start.`;
    if (chosen === undefined || g.nodes[chosen]?.type !== 'start') {
      return this.fail(frame, startId, 'start', cannot, new ElementFailure('E-NO-START', `no start event ${chosen === undefined ? '' : chosen}`.trim()));
    }
    const out = newOut();
    if (frame.startedBy !== undefined) {
      try {
        this.receive(frame, chosen, frame.startedBy, out);
      } catch (e) {
        const failure = this.asFailure(e);
        if (failure === undefined) throw e;
        return this.fail(frame, startId, 'start', cannot, failure, out);
      }
    }
    for (const input of contract?.inputs ?? []) {
      let v = frame.caseData.get(input.name);
      // Decimal text ("19.90") is how files carry exact numbers: read it as a number.
      if ((input.type === 'decimal' || input.type === 'number') && typeof v === 'string' && Decimal.isDecimalText(v)) {
        v = Decimal.parse(v);
        frame.caseData.set(input.name, v);
      }
      if (input.required && (v === undefined || v === null)) {
        return this.fail(frame, startId, 'start', cannot, new ElementFailure('E-CONTRACT-INPUT', `required input ${input.name} is missing`), out);
      }
      if (v !== undefined && !fitsType(input.type, v)) {
        return this.fail(frame, startId, 'start', cannot, new ElementFailure('E-CONTRACT-INPUT', `input ${input.name} must be ${input.type}`), out);
      }
    }
    this.moveOn(frame, chosen);
    const inputs = [...frame.caseData].map(([k, v]) => `${k} = ${JSON.stringify(toJson(v))}`);
    const by = frame.startedBy === undefined ? '' : ` by message “${frame.startedBy.name}” from ${frame.startedBy.from}`;
    return this.draft(frame, chosen, 'start', `Process ${quote(frame.process.name, frame.process.id)} started at ${quote(g.nodes[chosen]!.name, chosen)}${by}${inputs.length > 0 ? ` with ${inputs.join(', ')}` : ''}.`, out);
  }

  private closeFrame(frame: Frame): Draft {
    const parked = [...frame.parked.keys()];
    if (parked.length > 0) {
      return this.fail(frame, parked[0]!, 'join', `Join ${quote(frame.graph.nodes[parked[0]!]!.name, parked[0]!)} waits forever.`, new ElementFailure('E-DEADLOCK', 'a join waits for branches that can no longer arrive'));
    }
    this.frames.splice(this.frames.indexOf(frame), 1);
    const caller = frame.caller;
    if (caller === undefined) {
      // Scenario messages still to come may start another instance: the run goes on until they arrive.
      const others = this.frames.length > 0 || this.waits.some((w) => w.kind === 'arrival');
      if (!others) this.finish('completed', null);
      const which = frame.instance > 0 ? ` (instance ${frame.instance})` : '';
      return this.draft(frame, this.lastEnd(frame), 'end', `Process ${quote(frame.process.name, frame.process.id)}${which} completed.${this.frames.length > 0 ? ' Other process instances are still running.' : others ? ' Scenario messages are still to arrive.' : ''}`, { closing: true });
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
      this.setInstanceVars(callerFrame, caller.element, caller.token);
      for (const [k, src] of Object.entries(call?.outputs ?? {})) {
        const ev = this.evalExpr(callerFrame, src, `output ${k}`, [['result', result]]);
        explanation.push(`${k} = ${ev.summary}`);
        callerFrame.caseData.set(k, ev.value);
      }
    } catch (e) {
      if (!(e instanceof ElementFailure)) throw e;
      return this.fail(callerFrame, caller.element, 'return', `Returning from ${quote(frame.process.name, frame.process.id)} failed.`, e, { caseBefore: before });
    }
    const node = callerFrame.graph.nodes[caller.element]!;
    let then: string;
    const out = newOut();
    try {
      then = this.executionDone(callerFrame, caller.element, caller.token, out);
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      return this.fail(callerFrame, caller.element, 'return', `Returning from ${quote(frame.process.name, frame.process.id)} failed.`, failure, { caseBefore: before });
    }
    return this.draft(callerFrame, caller.element, 'return', `Returned from ${quote(frame.process.name, frame.process.id)} to ${quote(node.name, caller.element)}.${then}`, {
      explanation: [...explanation, ...out.explanation],
      caseBefore: before,
      closing: true,
      ...this.iterationOf(callerFrame, caller.element, caller.token),
    });
  }

  private lastEnd(frame: Frame): string {
    for (let i = this.trace.length - 1; i >= 0; i -= 1) {
      const s = this.trace[i]!;
      if (s.frame.process === frame.process.id && s.frame.depth === frame.depth && (s.frame.instance ?? 0) === frame.instance) return s.element.id;
    }
    return '';
  }

  /** Queues tokens on every outgoing flow of `id`. */
  private moveOn(frame: Frame, id: string, flows?: readonly string[]): void {
    const node = frame.graph.nodes[id]!;
    for (const flowId of flows ?? node.outgoing) {
      const flow = frame.graph.flows[flowId]!;
      this.arrive(frame, flow.to, flowId);
    }
    // After every token of this move is placed, so an OR join sees its siblings.
    this.releaseJoins(frame);
  }

  private arrive(frame: Frame, to: string, via: string): void {
    const target = frame.graph.nodes[to]!;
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
      const node = frame.graph.nodes[id]!;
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

  /** Can any queued or waiting token (or another parked join) of `frame` still reach `target`? */
  private canStillReach(frame: Frame, target: string): boolean {
    const g = frame.graph;
    const waiting = this.waits.filter((w) => w.frame === frame).map((w) => w.node);
    const running = [...frame.activities.keys(), ...this.children(frame).map((c) => c.caller!.element)];
    const starts = [...frame.queue.map((t) => t.node), ...waiting, ...running, ...[...frame.parked.keys()].filter((k) => k !== target)];
    const seen = new Set<string>();
    const work = [...starts];
    while (work.length > 0) {
      const n = work.pop()!;
      if (n === target) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      for (const f of g.nodes[n]?.outgoing ?? []) work.push(g.flows[f]!.to);
    }
    return false;
  }

  private pass(frame: Frame, id: string, kind: StepKind, description: string): Draft {
    this.moveOn(frame, id);
    return this.draft(frame, id, kind, description);
  }

  /* -------------------------------------------------------- activities */

  /** A token reaches a task or call activity: markers, simulated time, messages, then its actions. */
  private activity(frame: Frame, token: Token, binding: ElementBinding | undefined): Draft {
    const id = token.node;
    const node = frame.graph.nodes[id]!;
    const name = quote(node.name, id);
    const first = token.instance === undefined && token.iteration === undefined && token.complete !== true && token.message === undefined;
    if (first && frame.activities.has(id)) {
      return this.fail(frame, id, 'task', `${name} cannot start again.`, new ElementFailure('E-ACTIVITY-BUSY', `${name} is still running its loop or instances when another token reaches it`));
    }
    if (first) {
      let notes: string[];
      try {
        notes = this.armBoundaries(frame, id);
        if (node.multiInstance !== undefined) return this.startInstances(frame, token, binding, notes);
        if (node.loop !== undefined) {
          const max = binding?.loop?.maximum ?? node.loop.maximum;
          if (binding?.loop === undefined) throw new ElementFailure('E-LOOP-CONDITION', `${name} has a loop marker but no loop condition (bind loop.condition to a condition rule)`);
          if (max === undefined) throw new ElementFailure('E-LOOP-NO-MAX', `${name} has a loop with no maximum (set loop.maximum or the BPMN loopMaximum)`);
          frame.activities.set(id, { kind: 'loop', maximum: max, items: [], sequential: true, as: '', done: 0, next: 1 });
          token = { ...token, iteration: 1 };
        }
      } catch (e) {
        const failure = this.asFailure(e);
        if (failure === undefined) throw e;
        this.cancelActivity(frame, id);
        return this.fail(frame, id, 'task', `${name} could not start.`, failure);
      }
      if (notes.length > 0) return this.execute(frame, token, binding, notes);
    }
    return this.execute(frame, token, binding, []);
  }

  /** Multi-instance activation: evaluates the collection and queues the instances. */
  private startInstances(frame: Frame, token: Token, binding: ElementBinding | undefined, notes: string[]): Draft {
    const id = token.node;
    const node = frame.graph.nodes[id]!;
    const name = quote(node.name, id);
    const mi = binding?.multiInstance;
    const explanation: string[] = [];
    let items: Value[];
    if (mi?.collection !== undefined) {
      const ev = this.evalExpr(frame, mi.collection, `collection of ${id}`);
      explanation.push(`collection = ${ev.summary}`, ...ev.lines);
      if (!Array.isArray(ev.value)) throw new ElementFailure('E-MI-COLLECTION', `${name}: the multi-instance collection must be a list, got ${JSON.stringify(toJson(ev.value))}`);
      items = [...(ev.value as readonly Value[])];
    } else if (node.multiInstance!.cardinality !== undefined) {
      items = Array.from({ length: node.multiInstance!.cardinality }, (_, i) => Decimal.parse(String(i + 1)));
    } else {
      throw new ElementFailure('E-MI-COLLECTION', `${name} has a multi-instance marker but neither a collection (multiInstance.collection) nor a BPMN loopCardinality`);
    }
    if (items.length > MAX_INSTANCES) throw new ElementFailure('E-MI-LIMIT', `${name}: ${items.length} instances, more than the ${MAX_INSTANCES} a case may start`);
    const sequential = node.multiInstance!.sequential;
    const as = mi?.as ?? 'item';
    if (mi?.output !== undefined) frame.caseData.set(mi.output.as, []);
    if (items.length === 0) {
      this.cancelActivity(frame, id);
      this.moveOn(frame, id);
      return this.draft(frame, id, 'task', `${name}: the collection is empty, so no instance runs.`, { explanation });
    }
    frame.activities.set(id, { kind: 'mi', maximum: items.length, items, sequential, as, done: 0, next: sequential ? 1 : items.length });
    if (sequential) frame.queue.push({ node: id, via: token.via, instance: 0 });
    else for (let i = 0; i < items.length; i += 1) frame.queue.push({ node: id, via: token.via, instance: i });
    const how = sequential ? 'one after another' : 'in parallel (run in collection order)';
    const armed = notes.length > 0 ? ` ${notes.join('; ')}.` : '';
    return this.draft(frame, id, 'wait', `${name}: ${items.length} instance${items.length === 1 ? '' : 's'} ${how}.${armed}`, { explanation, bookkeeping: true });
  }

  /** Sets `case.loopCounter` (and the multi-instance item) for the execution of `token`. */
  private setInstanceVars(frame: Frame, id: string, token: Token): void {
    const act = frame.activities.get(id);
    if (act === undefined) return;
    if (act.kind === 'mi' && token.instance !== undefined) {
      frame.caseData.set(act.as, act.items[token.instance]!);
      frame.caseData.set('loopCounter', Decimal.parse(String(token.instance + 1)));
    } else if (act.kind === 'loop' && token.iteration !== undefined) {
      frame.caseData.set('loopCounter', Decimal.parse(String(token.iteration)));
    }
  }

  private iterationOf(frame: Frame, id: string, token: Token): { iteration?: number } {
    if (!frame.activities.has(id) && token.instance === undefined && token.iteration === undefined) return {};
    if (token.instance !== undefined) return { iteration: token.instance + 1 };
    if (token.iteration !== undefined) return { iteration: token.iteration };
    return {};
  }

  /** One execution of an activity (plain, one loop iteration or one instance). */
  private execute(frame: Frame, token: Token, binding: ElementBinding | undefined, notes: string[]): Draft {
    const id = token.node;
    const node = frame.graph.nodes[id]!;
    const name = quote(node.name, id);
    const act = frame.activities.get(id);
    const label = act === undefined ? '' : act.kind === 'mi' ? ` (instance ${token.instance! + 1} of ${act.items.length})` : ` (iteration ${token.iteration})`;
    const iteration = this.iterationOf(frame, id, token);
    const isCall = frame.process.types[id] === 'bpmn:CallActivity' || node.bpmnType === 'bpmn:CallActivity';
    const out = newOut();
    const armed = notes.length > 0 ? ` ${notes.join('; ')}.` : '';
    this.setInstanceVars(frame, id, token);
    // Standard loop, test before: the condition decides whether this iteration runs.
    if (act?.kind === 'loop' && binding?.loop?.testBefore === true && token.complete !== true && token.message === undefined) {
      let ev: Evaluation;
      try {
        ev = this.evalRule(frame, binding.loop.condition, `loop condition of ${id}`);
        if (typeof ev.value !== 'boolean') throw new ElementFailure('E-EXPR-TYPE', `loop condition of ${id} must be true or false`);
      } catch (e) {
        const failure = this.asFailure(e);
        if (failure === undefined) throw e;
        this.cancelActivity(frame, id);
        return this.fail(frame, id, 'task', `${name}${label} failed.`, failure);
      }
      if (ev.value !== true) {
        this.completeActivity(frame, id);
        return this.draft(frame, id, 'task', `${name}: loop condition is false before iteration ${token.iteration}: the loop ends after ${token.iteration! - 1} iteration(s).${armed}`, { explanation: [ev.summary, ...ev.lines], bookkeeping: true, ...iteration });
      }
    }
    // Receive task: wait for its message first.
    if (node.messageRole === 'receive' && token.message === undefined) {
      const r = this.waitForMessage(frame, token, `${name}${label}`);
      if (r.message === undefined) return { ...r.draft, description: `${r.draft.description}${armed}` };
      token = { ...token, message: r.message };
    }
    // Simulated time this visit takes.
    if (token.complete !== true && !isCall) {
      const list = own(this.input.durations, id);
      const n = this.durationUsed.get(id) ?? 0;
      const text = list?.[n];
      if (list !== undefined) this.durationUsed.set(id, n + 1);
      const ms = text === undefined ? 0 : parseDuration(text)!;
      if (ms > 0) {
        const due = this.clock + ms;
        this.addWait({ frame, node: id, kind: 'task', due, token: { ...token, complete: true } });
        return this.draft(frame, id, 'wait', `${name}${label} started; it takes ${formatDuration(ms)} (${text}) and completes at ${formatTime(due)} (simulated).${armed}`, { bookkeeping: true, ...iteration });
      }
    }
    const sp = this.store.savepoint();
    try {
      if (token.message !== undefined) this.receive(frame, id, token.message, out);
      for (const a of binding?.actions ?? []) this.runAction(frame, a, out);
      if (node.messageRole === 'send') this.send(frame, id, out);
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      const undone = this.store.rollback(sp);
      this.cancelActivity(frame, id);
      return this.fail(frame, id, 'task', `${name}${label} failed.`, failure, { ...out, undone });
    }
    if (isCall && binding?.call !== undefined) return this.call(frame, token, binding, out, label + armed);
    let then: string;
    try {
      then = this.executionDone(frame, id, token, out);
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      this.cancelActivity(frame, id);
      return this.fail(frame, id, 'task', `${name}${label} failed.`, failure, out);
    }
    const did = out.notes.length > 0 ? `: ${out.notes.join('; ')}` : binding === undefined ? ' (no business actions bound)' : '';
    const plain = isCall ? ' (a call activity with no called process bound runs as a plain step)' : '';
    const when = token.complete === true ? ' Completed at the end of its simulated time.' : '';
    const got = token.gateway === undefined ? undefined : this.gatewayDecision(frame, token);
    return this.draft(frame, id, 'task', `Did ${name}${label}${did}.${plain}${when}${armed}${then}`, { ...out, ...iteration, ...(got === undefined ? {} : { decision: got }) });
  }

  /**
   * An execution finished: records compensation, collects the multi-instance output, then either
   * queues the next iteration / instance or completes the activity. Returns words for the trace.
   */
  private executionDone(frame: Frame, id: string, token: Token, out: Out): string {
    const g = frame.graph;
    for (const [bid, n] of Object.entries(g.nodes)) {
      if (n.type === 'compensationBoundary' && n.attachedTo === id && n.handler !== undefined) frame.compensable.push({ host: id, handler: n.handler });
    }
    const act = frame.activities.get(id);
    const binding = this.elementBinding(frame, id);
    if (act === undefined) {
      this.completeActivity(frame, id);
      return '';
    }
    if (act.kind === 'mi') {
      const output = binding?.multiInstance?.output;
      if (output !== undefined) {
        this.setInstanceVars(frame, id, token);
        const ev = this.evalExpr(frame, output.value, `output of instance ${token.instance! + 1}`);
        const list = frame.caseData.get(output.as);
        frame.caseData.set(output.as, [...(Array.isArray(list) ? (list as readonly Value[]) : []), ev.value]);
        out.explanation.push(`${output.as} += ${ev.summary}`);
      }
      act.done += 1;
      if (act.done >= act.items.length) {
        this.completeActivity(frame, id);
        return ` All ${act.items.length} instances done.`;
      }
      if (act.sequential && act.next < act.items.length) {
        frame.queue.push({ node: id, via: undefined, instance: act.next });
        act.next += 1;
        return ` Instance ${act.next} of ${act.items.length} follows.`;
      }
      return ` ${act.done} of ${act.items.length} instances done.`;
    }
    // Standard loop.
    const loop = binding!.loop!;
    const k = token.iteration!;
    act.done = k;
    if (loop.testBefore === true) {
      if (k >= act.maximum) {
        this.completeActivity(frame, id);
        return ` The loop stops at its maximum of ${act.maximum} iteration(s).`;
      }
      frame.queue.push({ node: id, via: undefined, iteration: k + 1 });
      return ` Iteration ${k + 1} follows if the loop condition still holds.`;
    }
    const ev = this.evalRule(frame, loop.condition, `loop condition of ${id}`);
    if (typeof ev.value !== 'boolean') throw new ElementFailure('E-EXPR-TYPE', `loop condition of ${id} must be true or false, got ${JSON.stringify(toJson(ev.value))}`);
    out.explanation.push(`loop condition: ${ev.summary}`, ...ev.lines.map((l) => `  ${l}`));
    if (ev.value && k < act.maximum) {
      frame.queue.push({ node: id, via: undefined, iteration: k + 1 });
      return ` Loop condition true: iteration ${k + 1} follows.`;
    }
    this.completeActivity(frame, id);
    return ev.value ? ` Loop condition still true, but the loop stops at its maximum of ${act.maximum} iteration(s).` : ` Loop condition false: the loop ends after ${k} iteration(s).`;
  }

  /** The activity is done: clean its variables, disarm its deadlines, move on. */
  private completeActivity(frame: Frame, id: string): void {
    this.cancelActivity(frame, id);
    this.moveOn(frame, id);
  }

  /** Stops an activity's loop or instances, its deadlines and its pending completions. */
  private cancelActivity(frame: Frame, id: string): void {
    const act = frame.activities.get(id);
    if (act !== undefined) {
      frame.activities.delete(id);
      frame.caseData.delete('loopCounter');
      if (act.kind === 'mi') frame.caseData.delete(act.as);
      const keep = frame.queue.filter((t) => !(t.node === id && (t.instance !== undefined || t.iteration !== undefined)));
      frame.queue.length = 0;
      frame.queue.push(...keep);
    }
    this.removeWaits((w) => w.frame === frame && ((w.kind === 'boundary' && w.host === id) || (w.kind === 'task' && w.node === id) || (w.kind === 'message' && w.node === id)));
  }

  private call(frame: Frame, token: Token, binding: ElementBinding, out: Out, label: string): Draft {
    const id = token.node;
    const call = binding.call!;
    const node = frame.graph.nodes[id]!;
    const callee = this.model.processes.get(call.process);
    if (callee === undefined) {
      this.cancelActivity(frame, id);
      return this.fail(frame, id, 'call', `${quote(node.name, id)} cannot call.`, new ElementFailure('E-REF-MISSING', `called process ${call.process} does not exist`), out);
    }
    if (frame.depth + 1 >= MAX_CALL_DEPTH) {
      this.cancelActivity(frame, id);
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
      this.cancelActivity(frame, id);
      return this.fail(frame, id, 'call', `${quote(node.name, id)} cannot call.`, e, out);
    }
    const calleeFrame = this.newFrame(callee, inputs, [...frame.path, id], { frame, element: id, token }, binding.transaction, frame.instance);
    this.frames.push(calleeFrame);
    const tx = calleeFrame.savepoint === undefined ? '' : ' inside a transaction (rolled back if it fails)';
    const list = [...inputs].map(([k, v]) => `${k} = ${JSON.stringify(toJson(v))}`).join(', ');
    return this.draft(frame, id, 'call', `${quote(node.name, id)}${label} calls process ${quote(callee.name, callee.id)}${list.length > 0 ? ` with ${list}` : ''}${tx}.`, { ...out, ...this.iterationOf(frame, id, token) });
  }

  /* ------------------------------------------------------------ events */

  /** A token reaches an intermediate timer catch event. */
  private timerCatch(frame: Frame, token: Token): Draft {
    const id = token.node;
    const name = quote(frame.graph.nodes[id]!.name, id);
    let t: { due: number; text: string };
    try {
      t = this.timerDue(frame, id);
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      return this.fail(frame, id, 'event', `Timer ${name} could not be armed.`, failure);
    }
    if (t.due <= this.clock) return this.pass(frame, id, 'event', `Timer ${name} ${t.text}: passed at ${this.now()}.`);
    this.addWait({ frame, node: id, kind: 'timer', due: t.due });
    return this.draft(frame, id, 'wait', `Timer ${name} armed ${t.text}: waits until ${formatTime(t.due)} (simulated, nothing waits for real).`, { bookkeeping: true });
  }

  /** Waits for the message of a catch event or receive task, or takes it from the mailbox. */
  private waitForMessage(frame: Frame, token: Token, label: string): { message?: Message; draft: Draft } {
    const id = token.node;
    const name = this.messageName(frame, id);
    if (name === undefined) {
      return { draft: this.fail(frame, id, 'event', `${label} cannot wait.`, new ElementFailure('E-MESSAGE-NAME', `${label} waits for a message but names none (bind message.name, or give the BPMN event a message)`)) };
    }
    let key: Json | null | undefined;
    try {
      key = this.receiverKey(frame, id);
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      return { draft: this.fail(frame, id, 'event', `${label} cannot wait.`, failure) };
    }
    const found = this.fromMailbox(name, key);
    if (found !== undefined) return { message: found, draft: undefined as unknown as Draft };
    this.addWait({ frame, node: id, kind: 'message', message: { name, key }, token });
    const k = key === undefined ? '' : ` with key ${JSON.stringify(key)}`;
    return { draft: this.draft(frame, id, 'wait', `${label} waits for message “${name}”${k}.`, { bookkeeping: true }) };
  }

  /** A token reaches an intermediate message catch event (or one won an event-based gateway race). */
  private messageCatch(frame: Frame, token: Token): Draft {
    const id = token.node;
    const name = quote(frame.graph.nodes[id]!.name, id);
    let message = token.message;
    let fromBox = false;
    if (message === undefined) {
      const r = this.waitForMessage(frame, token, name);
      if (r.message === undefined) return r.draft;
      message = r.message;
      fromBox = true;
    }
    const out = newOut();
    try {
      this.receive(frame, id, message, out);
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      return this.fail(frame, id, 'event', `${name} could not take its message.`, failure, out);
    }
    this.moveOn(frame, id);
    const k = message.key === null ? '' : ` (key ${JSON.stringify(message.key)})`;
    const won = token.gateway === undefined ? '' : ` It arrived first at event-based gateway ${quote(frame.graph.nodes[token.gateway.id]?.name ?? '', token.gateway.id)}; the other events are no longer awaited.`;
    const decision = token.gateway === undefined ? undefined : this.gatewayDecision(frame, token);
    return this.draft(frame, id, 'event', `${name} received message “${message.name}”${k} from ${message.from}${fromBox ? ' (it had arrived before)' : ''} at ${this.now()}.${won}`, {
      ...out,
      ...(decision === undefined ? {} : { decision }),
    });
  }

  private gatewayDecision(frame: Frame, token: Token): Decision {
    const g = token.gateway!;
    const flow = frame.graph.flows[g.flow]!;
    return { taken: [{ flow: g.flow, name: flow.name, to: flow.to }], explanation: [`event-based gateway ${g.id}: ${quote(frame.graph.nodes[flow.to]?.name ?? '', flow.to)} happened first, at ${this.now()}`] };
  }

  /** An event-based gateway: arms its branch events; the first that happens wins. */
  private eventGateway(frame: Frame, id: string): Draft {
    const g = frame.graph;
    const node = g.nodes[id]!;
    const name = quote(node.name, id);
    const label = `Event-based gateway ${name}`;
    if (node.outgoing.length === 0) {
      return this.fail(frame, id, 'gateway', `${label} has nothing to wait for.`, new ElementFailure('E-EVENTGW-NO-EVENTS', 'an event-based gateway needs at least one outgoing flow to a timer or message catch event or a receive task'));
    }
    type Branch = { flow: string; to: string; node: CaseNode; message?: { name: string; key: Json | null | undefined } };
    const branches: Branch[] = [];
    try {
      for (const flowId of node.outgoing) {
        const to = g.flows[flowId]!.to;
        const target = g.nodes[to]!;
        const b: Branch = { flow: flowId, to, node: target };
        if (target.type === 'messageCatch' || (target.type === 'task' && target.messageRole === 'receive')) {
          const mname = this.messageName(frame, to);
          if (mname === undefined) throw new ElementFailure('E-MESSAGE-NAME', `branch ${quote(target.name, to)} waits for a message but names none (bind message.name)`);
          b.message = { name: mname, key: this.receiverKey(frame, to) };
        } else if (target.type !== 'timer') {
          throw new ElementFailure('E-EVENTGW-BRANCH', `branch ${quote(target.name, to)} is a ${target.type}; after an event-based gateway only timer or message catch events and receive tasks may follow`);
        }
        branches.push(b);
      }
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      return this.fail(frame, id, 'gateway', `${label} could not arm its events.`, failure);
    }
    // A message that already arrived wins at once.
    for (const b of branches) {
      if (b.message === undefined) continue;
      const m = this.fromMailbox(b.message.name, b.message.key);
      if (m === undefined) continue;
      frame.queue.push({ node: b.to, via: b.flow, message: m, gateway: { id, flow: b.flow } });
      return this.draft(frame, id, 'gateway', `${label}: message “${m.name}” had already arrived, so ${quote(b.node.name, b.to)} wins at once.`);
    }
    const group = this.nextSeq;
    const armed: string[] = [];
    try {
      for (const b of branches) {
        if (b.message !== undefined) {
          this.addWait({ frame, node: b.to, kind: 'message', message: b.message, group, gateway: { id, flow: b.flow } });
          armed.push(`message “${b.message.name}”${b.message.key === undefined ? '' : ` (key ${JSON.stringify(b.message.key)})`} at ${quote(b.node.name, b.to)}`);
        } else {
          const t = this.timerDue(frame, b.to);
          this.addWait({ frame, node: b.to, kind: 'timer', due: t.due, group, gateway: { id, flow: b.flow } });
          armed.push(`timer ${quote(b.node.name, b.to)} ${t.text}, due ${formatTime(t.due)}`);
        }
      }
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      this.removeWaits((w) => w.group === group);
      return this.fail(frame, id, 'gateway', `${label} could not arm its events.`, failure);
    }
    return this.draft(frame, id, 'gateway', `${label}: waits for the first of ${armed.join('; ')}.`);
  }

  /** The clock reached a timer, a deadline or the end of a task's simulated time. */
  private fire(w: Wait): Draft {
    const frame = w.frame!;
    const node = frame.graph.nodes[w.node]!;
    const name = quote(node.name, w.node);
    if (w.kind === 'task') {
      return this.execute(frame, w.token!, this.elementBinding(frame, w.node), []);
    }
    if (w.kind === 'timer') {
      if (w.group !== undefined) this.removeWaits((x) => x.group === w.group);
      this.moveOn(frame, w.node);
      if (w.gateway !== undefined) {
        const decision = this.gatewayDecision(frame, { node: w.node, via: w.gateway.flow, gateway: w.gateway });
        return this.draft(frame, w.node, 'event', `Timer ${name} fired at ${this.now()} before any other event of event-based gateway ${quote(frame.graph.nodes[w.gateway.id]?.name ?? '', w.gateway.id)}; the others are no longer awaited.`, { decision });
      }
      return this.draft(frame, w.node, 'event', `Timer ${name} fired at ${this.now()}.`);
    }
    // Boundary deadline.
    const host = w.host!;
    const hostName = quote(frame.graph.nodes[host]?.name ?? '', host);
    if (node.interrupting === false) {
      this.moveOn(frame, w.node);
      return this.draft(frame, w.node, 'boundary', `Deadline ${name} passed at ${this.now()}: ${hostName} keeps running and the deadline's path starts too (non-interrupting).`);
    }
    let undone = 0;
    for (const c of this.children(frame).filter((c) => c.caller!.element === host)) {
      if (c.savepoint !== undefined) undone += this.store.rollback(c.savepoint);
      this.removeTree(c);
    }
    this.cancelActivity(frame, host);
    this.moveOn(frame, w.node);
    const rb = undone > 0 ? ` Its transaction was rolled back (${undone} change${undone === 1 ? '' : 's'} undone).` : '';
    return this.draft(frame, w.node, 'boundary', `Deadline ${name} passed at ${this.now()}: ${hostName} is interrupted and the case continues on the deadline's path.${rb}`);
  }

  /** Nothing can run, nothing is due, something still waits for a message: the run fails. */
  private stall(w: Wait): Draft {
    const frame = w.frame!;
    const node = frame.graph.nodes[w.node]!;
    const m = w.message!;
    const key = m.key === undefined ? '' : ` with key ${JSON.stringify(m.key)}`;
    const where = w.gateway === undefined ? quote(node.name, w.node) : `event-based gateway ${quote(frame.graph.nodes[w.gateway.id]?.name ?? '', w.gateway.id)}`;
    const others = this.waits.filter((x) => x.kind === 'message' && x !== w && (w.group === undefined || x.group !== w.group)).length;
    const code = w.gateway === undefined ? 'E-MESSAGE-NEVER-ARRIVES' : 'E-EVENT-NEVER-ARRIVES';
    const text =
      `${where} of process ${frame.process.id} waits for message “${m.name}”${key}, which never arrives: no running process sends it and the scenario's messages do not include it ` +
      `(checked when nothing else could happen, at ${this.now()} after ${this.trace.length} steps; bounded)${others > 0 ? `; ${others} other wait(s) are stuck too` : ''}. Add it to the scenario's messages, or model the process that sends it`;
    this.removeWaits((x) => x === w || (w.group !== undefined && x.group === w.group));
    return this.fail(frame, w.gateway?.id ?? w.node, 'event', `Waiting at ${where}.`, new ElementFailure(code, text));
  }

  /* ------------------------------------------------------ compensation */

  private compensationThrow(frame: Frame, id: string): Draft {
    const node = frame.graph.nodes[id]!;
    const name = quote(node.name, id);
    const target = node.activityRef;
    const pending = frame.compensable.filter((c) => target === undefined || c.host === target).reverse();
    if (pending.length === 0) {
      if (node.isEnd !== true) this.moveOn(frame, id);
      return this.draft(frame, id, node.isEnd === true ? 'end' : 'event', `${name}: compensation thrown, but no completed activity${target === undefined ? '' : ` ${target}`} has a compensation handler: nothing to undo.`);
    }
    for (const p of pending) frame.compensable.splice(frame.compensable.indexOf(p), 1);
    frame.compensating = { pending, total: pending.length, then: { kind: 'continue', node: id } };
    const list = pending.map((p) => quote(frame.graph.nodes[p.host]?.name ?? '', p.host)).join(', ');
    return this.draft(frame, id, node.isEnd === true ? 'end' : 'event', `${name}: compensation thrown; undoing ${pending.length} completed activit${pending.length === 1 ? 'y' : 'ies'} in reverse order: ${list}.`);
  }

  /** Runs the next compensation handler of `frame`. */
  private compensateNext(frame: Frame): Draft {
    const c = frame.compensating!;
    const item = c.pending.shift()!;
    const handler = frame.graph.nodes[item.handler]!;
    const name = quote(handler.name, item.handler);
    const host = quote(frame.graph.nodes[item.host]?.name ?? '', item.host);
    const index = c.total - c.pending.length;
    const out = newOut();
    const sp = this.store.savepoint();
    try {
      for (const a of this.elementBinding(frame, item.handler)?.actions ?? []) this.runAction(frame, a, out);
    } catch (e) {
      const failure = this.asFailure(e);
      if (failure === undefined) throw e;
      const undone = this.store.rollback(sp);
      frame.compensating = undefined;
      return this.fail(frame, item.handler, 'compensation', `Compensation handler ${name} for ${host} failed.`, failure, { ...out, undone });
    }
    const did = out.notes.length > 0 ? `: ${out.notes.join('; ')}` : ' (no business actions bound)';
    let text = `Compensated ${host} with ${name} (${index} of ${c.total}, reverse order)${did}.`;
    if (c.pending.length > 0) return this.draft(frame, item.handler, 'compensation', text, out);
    frame.compensating = undefined;
    const then = c.then;
    if (then.kind === 'continue') {
      const node = frame.graph.nodes[then.node]!;
      if (node.isEnd !== true) this.moveOn(frame, then.node);
      text += ' Compensation done.';
      return this.draft(frame, item.handler, 'compensation', text, out);
    }
    text += ' Compensation done; the transaction now rolls back.';
    return this.propagate(frame, frame, item.handler, 'compensation', text, then.base, then.rolledBack, then.through, out, true);
  }

  /* ---------------------------------------------------------- gateways */

  private gateway(frame: Frame, id: string, via: string | undefined, type: 'xor' | 'or'): Draft {
    const g = frame.graph;
    const node = g.nodes[id]!;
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
        const flow = g.flows[flowId]!;
        if (flow.isDefault) {
          defaultFlow = flowId;
          continue;
        }
        const fb = own(frame.binding?.flows, flowId);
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
      explanation.push(`no condition is true: default flow ${quote(g.flows[defaultFlow]!.name, defaultFlow)}`);
    }
    if (chosen.length === 0) {
      return this.fail(frame, id, 'gateway', `${label} ${name} could not decide.`, new ElementFailure('E-NO-OUTCOME', 'no outgoing condition is true and there is no default flow', explanation), { explanation });
    }
    this.moveOn(frame, id, chosen);
    const decision: Decision = {
      taken: chosen.map((f) => ({ flow: f, name: g.flows[f]!.name, to: g.flows[f]!.to })),
      explanation,
    };
    const names = chosen.map((f) => quote(g.flows[f]!.name, f)).join(' and ');
    return this.draft(frame, id, 'gateway', `${label} ${name}: took ${names}.`, { decision });
  }

  private andGateway(frame: Frame, id: string, via: string | undefined): Draft {
    const g = frame.graph;
    const node = g.nodes[id]!;
    const name = quote(node.name, id);
    void via;
    this.moveOn(frame, id);
    const joined = node.incoming.length > 1 ? 'all branches arrived; ' : '';
    const split = node.outgoing.length > 1 ? `started ${node.outgoing.length} parallel branches in order ${node.outgoing.join(', ')}` : 'continued';
    const decision: Decision = {
      taken: node.outgoing.map((f) => ({ flow: f, name: g.flows[f]!.name, to: g.flows[f]!.to })),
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
    const g = frame.graph;
    const boundaries = Object.keys(g.nodes).filter((n) => g.nodes[n]!.type === 'errorBoundary');
    const hosts = [id];
    const seen = new Set<string>();
    for (let s = g.nodes[id]?.subprocessId; s !== undefined && !seen.has(s); s = g.subprocesses?.[s]?.parent) {
      seen.add(s);
      hosts.push(s);
    }
    for (const host of hosts) {
      const b = boundaries.find((n) => g.nodes[n]!.attachedTo === host);
      if (b !== undefined) return { boundary: b, host };
    }
    return undefined;
  }

  private insideSubprocess(frame: Frame, node: string, sub: string): boolean {
    const g = frame.graph;
    const seen = new Set<string>();
    for (let s = g.nodes[node]?.subprocessId; s !== undefined && !seen.has(s); s = g.subprocesses?.[s]?.parent) {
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
    const base: FailureBase = { code: error.code, message: error.message, element: id, process: frame.process.id, explanation: [...error.explanation] };
    const text = `${description} ${error.message}${/[.!?]$/.test(error.message) ? '' : '.'}`;
    return this.propagate(frame, frame, id, kind, text, base, extra.undone ?? 0, [], extra, false);
  }

  /**
   * The failure loop: from `current` (where element `element` failed) up through the callers until
   * a boundary catches it or the top fails. `resumed`: compensation of `current` already ran.
   */
  private propagate(stepFrame: Frame, current: Frame, element: string, kind: StepKind, text: string, base: FailureBase, rolledBack: number, through: string[], extra: DraftExtra, resumed: boolean): Draft {
    const stepElement = element;
    for (;;) {
      const caught = resumed ? undefined : this.boundaryFor(current, element);
      if (caught !== undefined) {
        const cur = current;
        if (caught.host !== element) {
          const sub = caught.host;
          const keep = cur.queue.filter((t) => !this.insideSubprocess(cur, t.node, sub));
          cur.queue.length = 0;
          cur.queue.push(...keep);
          for (const k of [...cur.parked.keys()]) if (this.insideSubprocess(cur, k, sub)) cur.parked.delete(k);
          this.removeWaits((w) => w.frame === cur && this.insideSubprocess(cur, w.node, sub));
          for (const c of this.children(cur).filter((c) => this.insideSubprocess(cur, c.caller!.element, sub))) this.removeTree(c);
        } else this.cancelActivity(cur, element);
        cur.queue.push({ node: caught.boundary, via: undefined });
        const boundaryNode = cur.graph.nodes[caught.boundary]!;
        text += ` Caught by error boundary ${quote(boundaryNode.name, caught.boundary)}.`;
        const failure: Failure = { ...base, caughtBy: caught.boundary, ...(rolledBack > 0 ? { rolledBack } : {}), ...(through.length > 0 ? { propagatedThrough: through } : {}) };
        return this.draft(stepFrame, stepElement, kind, text, { ...extra, failure });
      }
      // A transaction with completed compensable activities compensates them first.
      if (!resumed && current.savepoint !== undefined && current.compensable.length > 0) {
        const pending = [...current.compensable].reverse();
        current.compensable.length = 0;
        this.clearFrame(current);
        current.compensating = { pending, total: pending.length, then: { kind: 'fail', error: new ElementFailure(base.code, base.message, base.explanation), base, through, rolledBack } };
        const list = pending.map((p) => quote(current.graph.nodes[p.host]?.name ?? '', p.host)).join(', ');
        text += ` The transaction of ${quote(current.process.name, current.process.id)} fails: first compensating ${pending.length} completed activit${pending.length === 1 ? 'y' : 'ies'} in reverse order (${list}), then rolling back.`;
        return this.draft(stepFrame, stepElement, kind, text, { ...extra, failure: { ...base, ...(rolledBack > 0 ? { rolledBack } : {}), ...(through.length > 0 ? { propagatedThrough: through } : {}) } });
      }
      resumed = false;
      // The frame fails.
      if (current.savepoint !== undefined) {
        const n = this.store.rollback(current.savepoint);
        rolledBack += n;
        if (n > 0) text += ` Transaction of ${quote(current.process.name, current.process.id)} rolled back (${n} change${n === 1 ? '' : 's'} undone).`;
      }
      this.removeTree(current);
      through.push(current.process.id);
      const caller = current.caller;
      if (caller === undefined) {
        const failure: Failure = { ...base, ...(rolledBack > 0 ? { rolledBack } : {}), ...(through.length > 1 ? { propagatedThrough: through } : {}) };
        this.finish('failed', failure);
        text += ' The case failed.';
        return this.draft(stepFrame, stepElement, kind, text, { ...extra, failure });
      }
      text += ` The failure goes up to ${quote(caller.frame.graph.nodes[caller.element]!.name, caller.element)}.`;
      this.cancelActivity(caller.frame, caller.element);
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
      messages: extra.messages ?? [],
      failure: extra.failure,
      bookkeeping: extra.closing === true || extra.bookkeeping === true,
      iteration: extra.iteration,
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
      ...(this.timed ? { clock: { start: formatTime(this.start), end: this.now() } } : {}),
      ...(this.mailbox.length === 0 ? {} : { undelivered: this.mailbox.map((m) => ({ name: m.name, key: m.key, from: m.from })) }),
    };
    return this.final;
  }
}

interface DraftExtra {
  decision?: Decision;
  explanation?: string[];
  external?: SimulatedExternalCall[];
  human?: SimulatedHumanInput[];
  messages?: TraceMessage[];
  failure?: Failure;
  caseBefore?: Map<string, Value>;
  undone?: number;
  closing?: boolean;
  bookkeeping?: boolean;
  notes?: string[];
  iteration?: number;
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
  messages: TraceMessage[];
  failure: Failure | undefined;
  /** A completion, return or waiting step: it does not count as executing the element (`visited`). */
  bookkeeping: boolean;
  iteration: number | undefined;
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
    ...(s.startAt === undefined ? {} : { startAt: s.startAt }),
    ...(s.durations === undefined ? {} : { durations: s.durations }),
    ...(s.messages === undefined ? {} : { messages: s.messages }),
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
