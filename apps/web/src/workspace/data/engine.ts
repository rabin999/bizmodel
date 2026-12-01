/**
 * The real business engine behind the workspace (`@bizmodel/exec`, browser-safe entry): its
 * functions wrapped into the shell's `BusinessEngine`, and its types mapped to the plain view in
 * `types.ts`. Element ids are mapped back to the original BPMN ids, so the diagram highlight lines
 * up with what the trace names; process ids are mapped to the project's process slugs.
 */
import {
  checkScenario,
  createRun,
  loadBusinessProject,
  validateProject,
  type BusinessModel as ExecModel,
  type ChangeEntry,
  type Run,
  type TraceStep as ExecStep,
} from '@bizmodel/exec';
import { strings } from '../../i18n';
import type {
  BusinessEngine,
  BusinessModel,
  BusinessProject,
  BusinessRun,
  DataChange,
  Issue,
  RunOutcome,
  Scenario,
  ScenarioInput,
  ScenarioValues,
  StateChange,
  StoreSnapshot,
  TraceStep,
} from './types';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const rawOf = (project: BusinessProject): ExecModel => project.raw as ExecModel;

export function slugOf(raw: ExecModel, processId: string): string {
  return raw.processes.get(processId)?.slug ?? processId;
}

/** The BPMN id of an IR id (the parser rewrites a few ids, e.g. inside flattened sub-processes). */
export function bpmnIdOf(raw: ExecModel, processId: string, id: string): string {
  return raw.processes.get(processId)?.ir.source.originalIds[id] ?? id;
}

/** `pending` → `Pending`, `on-hold` → `On hold`: a state id read as a word. */
export function stateLabel(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function inputType(v: unknown): ScenarioInput['type'] {
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'number') return 'number';
  return 'text';
}

function expectedText(expected: { outcome: string; failureCode?: string | undefined } | undefined): string | undefined {
  if (expected === undefined) return undefined;
  const S = strings().ws.sim;
  const outcome = S.outcomes[expected.outcome as keyof typeof S.outcomes] ?? expected.outcome;
  return expected.failureCode === undefined ? outcome : `${outcome} (${expected.failureCode})`;
}

/** The engine's loaded model as the plain view the components read. */
export function viewOf(raw: ExecModel): BusinessModel {
  const c = raw.catalog;
  const bindings = [...c.bindings.values()];
  return {
    modules: [...c.modules.values()].map((m) => ({
      id: m.id,
      name: m.name,
      ...(m.description === undefined ? {} : { description: m.description }),
      processIds: bindings.filter((b) => b.module === m.id).map((b) => slugOf(raw, b.process)),
      entityIds: [...c.entities.values()].filter((e) => e.module === m.id).map((e) => e.id),
      ruleIds: [...c.rules.values()].filter((r) => r.module === m.id).map((r) => r.id),
      dependsOn: m.dependencies,
    })),
    entities: [...c.entities.values()].map((e) => {
      const machine = c.machineOf(e.id);
      return {
        id: e.id,
        name: e.name,
        module: e.module,
        ...(e.description === undefined ? {} : { description: e.description }),
        fields: e.fields.map((f) => ({
          id: f.key,
          name: f.name ?? f.key,
          type: f.type,
          required: f.required,
          unique: f.unique,
          ...(f.reference === undefined ? {} : { references: f.reference.entity }),
          ...(f.description === undefined ? {} : { description: f.description }),
        })),
        ...(machine === undefined ? {} : { stateMachineId: machine.id }),
      };
    }),
    stateMachines: [...c.machines.values()].map((m) => ({
      id: m.id,
      name: m.name,
      entityId: m.entity,
      module: m.module,
      initial: m.initial,
      states: m.states.map((s) => ({ id: s, name: stateLabel(s), ...(m.terminal.includes(s) ? { final: true } : {}) })),
      // One transition may leave from several states: one edge per state it leaves from.
      transitions: m.transitions.flatMap((t) => t.from.map((from) => ({
        id: t.from.length === 1 ? t.id : `${t.id}:${from}`,
        name: t.name ?? stateLabel(t.id),
        from,
        to: t.to,
        ...(t.guard === undefined ? {} : { guardRuleId: t.guard }),
      }))),
    })),
    rules: [...c.rules.values()].map((r) => ({
      id: r.id,
      name: r.name,
      description: r.explanation ?? r.description ?? r.name,
      expression: r.expression,
      kind: r.kind,
      module: r.module,
      ...(typeof r['rationale'] === 'string' ? { rationale: r['rationale'] } : {}),
    })),
    scenarios: [...c.scenarios.values()].map((s) => {
      const expected = expectedText(s.expected);
      return {
        id: s.id,
        name: s.name,
        ...(s.description === undefined ? {} : { description: s.description }),
        processId: slugOf(raw, s.process),
        inputs: Object.entries(s.inputs).map(([name, value]) => ({
          name,
          label: name,
          type: inputType(value),
          value: typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : JSON.stringify(value),
        })),
        ...(expected === undefined ? {} : { expectedOutcome: expected }),
        ...(s.expected === undefined ? {} : { expected: s.expected }),
      };
    }),
  };
}

function issuesOf(raw: ExecModel, report: ReturnType<typeof validateProject>): Issue[] {
  return report.issues.map((i) => {
    const l = i.location;
    const process = l.process;
    const element = l.element ?? l.flow;
    const where = [
      element === undefined || process === undefined ? element : bpmnIdOf(raw, process, element),
      l.object,
      l.path,
      l.file,
    ].filter((x): x is string => x !== undefined && x !== '');
    return {
      code: i.code,
      severity: i.severity,
      locationIds: [...new Set(where)],
      message: i.message,
      ...(i.affected === '' ? {} : { affectedBehaviour: i.affected }),
      ...(i.reproduce === '' ? {} : { reproduction: [i.reproduce] }),
      ...(i.fix === '' ? {} : { suggestion: i.fix }),
      ...(process === undefined ? {} : { processId: slugOf(raw, process) }),
      source: /^[EW]-(NOSOP|PARSE|FLUJO|ID-DUPLICADO|REF-INEXISTENTE|GATEWAY-SIN|INALCANZABLE|SIN-START|SIN-END|MSGFLOW|COND|XOR-DEFAULT)/.test(i.code) ? 'structural' : 'semantic',
    };
  });
}

/** Field-level changes of one store entry, with the entity's and fields' names. */
function fieldChanges(raw: ExecModel, e: ChangeEntry): DataChange[] {
  const entity = raw.catalog.entities.get(e.entity);
  const name = entity?.name ?? e.entity;
  const label = (key: string): string => entity?.fields.find((f) => f.key === key)?.name ?? key;
  const before = e.before ?? {};
  const after = e.after ?? {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys
    .filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null))
    .filter((k) => k !== 'state')
    .map((k) => ({ entity: name, recordId: e.id, field: label(k), before: e.before === null ? null : before[k] ?? null, after: e.after === null ? null : after[k] ?? null }));
}

function stateChangesOf(raw: ExecModel, s: ExecStep): StateChange[] {
  const name = (entity: string): string => raw.catalog.entities.get(entity)?.name ?? entity;
  const out: StateChange[] = [];
  for (const e of s.stateChanges) {
    if (e.transition !== undefined) out.push({ entity: name(e.entity), recordId: e.id, from: stateLabel(e.transition.from), to: stateLabel(e.transition.to) });
  }
  // A record created in its machine's initial state.
  for (const e of s.dataChanges) {
    const state = e.after?.['state'];
    if (e.op === 'create' && typeof state === 'string') out.push({ entity: name(e.entity), recordId: e.id, from: null, to: stateLabel(state) });
  }
  return out;
}

export function stepOf(raw: ExecModel, s: ExecStep): TraceStep {
  const S = strings().ws.sim;
  const process = s.frame.process;
  return {
    step: s.step,
    frame: { processId: slugOf(raw, process), processName: s.frame.processName, depth: s.frame.depth, path: s.frame.path, module: s.frame.module },
    kind: s.kind,
    elementId: bpmnIdOf(raw, process, s.element.id),
    elementName: s.element.name.trim() === '' ? s.element.id : s.element.name,
    description: s.description,
    ...(s.decision === undefined ? {} : {
      decision: {
        question: s.element.name.trim() === '' ? s.element.id : s.element.name,
        outcome: s.decision.taken.map((t) => t.name.trim() === '' ? t.to : t.name).join(', ') || S.noWay,
        explanation: s.decision.explanation.join('\n'),
      },
    }),
    explanation: s.explanation,
    caseChanges: s.caseChanges,
    human: s.human,
    ...(s.invariantViolations === undefined ? {} : { invariantViolations: s.invariantViolations.map((v) => ({ ruleName: v.ruleName, message: v.message })) }),
    dataChanges: s.dataChanges.filter((e) => e.op !== 'transition').flatMap((e) => fieldChanges(raw, e)),
    stateChanges: stateChangesOf(raw, s),
    externalActions: s.external.map((x) => ({ name: x.operation, system: x.system, request: x.request, response: x.response })),
    ...(s.failure === undefined ? {} : {
      failure: { code: s.failure.code, message: s.failure.message, ...(s.failure.rolledBack === undefined ? {} : { rolledBack: s.failure.rolledBack }) },
    }),
  };
}

function snapshotOf(raw: ExecModel, snap: ReturnType<Run['snapshot']>): StoreSnapshot {
  return Object.fromEntries(Object.entries(snap).map(([entity, records]) => [
    raw.catalog.entities.get(entity)?.name ?? entity,
    Object.entries(records).map(([id, fields]) => ({ id, ...fields })),
  ]));
}

function sameInputs(scenario: Scenario, values: ScenarioValues | undefined): boolean {
  if (values === undefined) return true;
  return scenario.inputs.every((i) => String(values[i.name] ?? i.value) === String(i.value));
}

/** A form value back in the type the scenario stored it in (decimals stay text). */
function asStored(input: ScenarioInput, value: string | number | boolean): Json {
  if (input.type === 'number' && typeof value === 'string') {
    const n = Number(value.trim());
    return value.trim() !== '' && Number.isFinite(n) ? n : value;
  }
  return value;
}

function wrap(raw: ExecModel, run: Run): BusinessRun {
  const mapped: TraceStep[] = [];
  const sync = (): TraceStep[] => {
    for (let i = mapped.length; i < run.trace.length; i++) mapped.push(stepOf(raw, run.trace[i]!));
    return mapped;
  };
  return {
    get trace() { return sync(); },
    get done() { return run.done; },
    step() {
      const s = run.step();
      sync();
      return s === undefined ? null : mapped[mapped.length - 1] ?? null;
    },
    runToEnd() { run.runToEnd(); return sync(); },
    snapshot() { return snapshotOf(raw, run.snapshot()); },
    outcome(): RunOutcome | null {
      const result = run.result();
      if (result === undefined) return null;
      const last = result.trace[result.trace.length - 1];
      const summary = result.failure?.message ?? result.invariantViolations[0]?.message ?? last?.description ?? '';
      return { status: result.outcome, summary };
    },
  };
}

export const EXEC_ENGINE: BusinessEngine = {
  async loadBusinessProject(files) {
    const raw = await loadBusinessProject(files);
    return { model: viewOf(raw), problems: raw.problems.map((p) => `${p.path}: ${p.message}`), raw };
  },
  validateProject(project) {
    const raw = rawOf(project);
    const report = validateProject(raw);
    return { issues: issuesOf(raw, report), bounded: report.bounded.label };
  },
  createRun(project, scenario, values) {
    const raw = rawOf(project);
    if (sameInputs(scenario, values)) return wrap(raw, createRun(raw, scenario.id));
    const stored = raw.catalog.scenarios.get(scenario.id);
    const inputs: Record<string, Json> = { ...(stored?.inputs ?? {}) };
    for (const input of scenario.inputs) {
      const v = values?.[input.name];
      if (v !== undefined) inputs[input.name] = asStored(input, v);
    }
    return wrap(raw, createRun(raw, {
      process: stored?.process ?? scenario.processId,
      inputs,
      ...(stored === undefined ? {} : {
        initialStore: stored.initialStore,
        humanResponses: stored.humanResponses,
        externalResponses: stored.externalResponses,
        ...(stored.maxSteps === undefined ? {} : { maxSteps: stored.maxSteps }),
        ...(stored.startAt === undefined ? {} : { startAt: stored.startAt }),
        ...(stored.durations === undefined ? {} : { durations: stored.durations }),
        ...(stored.messages === undefined ? {} : { messages: stored.messages }),
      }),
    }));
  },
  checkScenario(project, scenarioId) {
    const check = checkScenario(rawOf(project), scenarioId);
    return { passed: check.passed, mismatches: check.mismatches };
  },
};
