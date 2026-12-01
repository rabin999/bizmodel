/**
 * Read side of the agent (EXT-01 read tools, EXT-14 exploration): compact model summaries and
 * slices, search, validation, gaps (missing conditions and scenarios), simulation through the
 * deterministic engine, and the explanations behind Q&A — why a rule exists, an entity's
 * lifecycle, the replay of an approved scenario. Every object in a result carries its label
 * (approved, draft, assumption, unresolved) so answers can say how firm each fact is.
 *
 * Model text (names, descriptions, expressions) is returned as data inside JSON; nothing here
 * interprets it as an instruction.
 */
import { createRun, executableProcess, featureSlice, moduleView, RunSetupError, UnknownIdError, validateProject, type BusinessModel, type RunInput, type RunResult } from '@bizmodel/exec';
import { analyzeImpact, buildGraph, diffModels } from '@bizmodel/collab';
import type { ModelObject } from '@bizmodel/model';
import { scenarioCheck } from './commands.js';
import { AgentError } from './errors.js';
import { catalogIndex, readManifest, readRaw } from './files.js';
import { readNotes } from './notes.js';
import { issueBrief, modelOf, type AgentWorkspace, type ObjectLabel } from './workspace.js';

const MAX_TEXT = 300;

function clip(s: string | undefined, n = MAX_TEXT): string | undefined {
  if (s === undefined) return undefined;
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export interface Selection {
  readonly module?: string;
  readonly process?: string;
}

/** A compact summary of the whole model (ids, names, kinds, labels), for the system prompt and `get_model_summary`. */
export async function summarizeModel(ws: AgentWorkspace, selection: Selection = {}): Promise<unknown> {
  const model = await ws.model();
  const c = model.catalog;
  const lab = (id: string): ObjectLabel => ws.label(id).label;
  const modules = [...c.modules.values()].map((m) => {
    const owned = (o: ModelObject): boolean => o.type !== 'module' && o.module === m.id;
    const objects = c.objects().filter(owned);
    return {
      id: m.id,
      name: m.name,
      label: lab(m.id),
      dependencies: m.dependencies,
      entities: objects
        .filter((o) => o.type === 'entity')
        .map((e) => {
          const machine = c.machineOf(e.id);
          return {
            id: e.id,
            name: e.name,
            label: lab(e.id),
            fields: e.type === 'entity' ? e.fields.map((f) => `${f.key}:${f.type}${f.required ? '!' : ''}${f.unique ? ' unique' : ''}${f.reference ? `→${f.reference.entity}` : ''}`) : [],
            ...(machine === undefined ? {} : { machine: { id: machine.id, states: machine.states, transitions: machine.transitions.map((t) => t.id) } }),
          };
        }),
      rules: objects.filter((o) => o.type === 'rule').map((r) => ({ id: r.id, name: r.name, kind: r.type === 'rule' ? r.kind : '', label: lab(r.id) })),
      processes: [...c.bindings.values()].filter((b) => b.module === m.id).map((b) => ({ id: b.process, name: model.processes.get(b.process)?.name ?? b.name, label: lab(b.process) })),
      scenarios: objects.filter((o) => o.type === 'scenario').map((s) => s.id),
    };
  });
  const unbound = [...model.processes.keys()].filter((p) => c.bindingOf(p) === undefined);
  const notes = readNotes(ws.view())
    .filter((n) => n.status === 'open')
    .map((n) => ({ id: n.id, type: n.type, text: clip(n.type === 'decision' ? n.question : n.statement), about: n.about }));
  return {
    project: model.name,
    target: ws.status(),
    ...(selection.module === undefined && selection.process === undefined ? {} : { selection }),
    modules,
    ...(unbound.length === 0 ? {} : { processesWithoutModule: unbound }),
    openNotes: notes,
  };
}

/** One object (or process) in full, with its label. */
export async function getObject(ws: AgentWorkspace, id: string): Promise<unknown> {
  const files = ws.view();
  const path = catalogIndex(files).get(id);
  const model = await ws.model();
  if (path !== undefined) {
    return { id, path, ...ws.label(id), object: readRaw(files, path) ?? '(unreadable)' };
  }
  if (model.processes.has(id)) return { id, ...ws.label(id), process: executableProcess(model, id) };
  throw new AgentError('E-NOT-FOUND', `no object or process ${id}`);
}

/** One module (the exec read view: its processes, objects and dependencies) with every object in full and labelled. */
export async function moduleSlice(ws: AgentWorkspace, moduleId: string): Promise<unknown> {
  const model = await ws.model();
  if (!model.catalog.modules.has(moduleId)) throw new AgentError('E-NOT-FOUND', `no module ${moduleId}`);
  const view = moduleView(model, moduleId);
  const files = ws.view();
  const index = catalogIndex(files);
  const objects = Object.values(view.objects)
    .flat()
    .map((id) => ({ id, ...ws.label(id), object: readRaw(files, index.get(id)!) }));
  const notes = readNotes(files).filter((n) => n.module === moduleId);
  return { ...view, label: ws.label(moduleId).label, objects, notes };
}

/** One process, entity, machine, rule or binding plus exactly its transitive dependencies (exec's feature slice), with labels. */
export async function featureSliceTool(ws: AgentWorkspace, id: string): Promise<unknown> {
  const model = await ws.model();
  try {
    const slice = featureSlice(model, id);
    const ids = [...slice.processes.map((p) => p.id), ...slice.processBindings, ...slice.entities, ...slice.stateMachines, ...slice.rules].map((x) => (typeof x === 'string' ? x : x.id));
    return { ...slice, labels: Object.fromEntries(ids.map((x) => [x, ws.label(x).label])) };
  } catch (e) {
    if (e instanceof UnknownIdError) throw new AgentError('E-NOT-FOUND', e.message);
    throw e;
  }
}

const TEXT_FIELDS = ['name', 'description', 'explanation', 'rationale', 'statement', 'question', 'resolution', 'expression'];

/** Keyword search over ids and texts; returns the best matches with labels and the text that matched. */
export async function searchModel(ws: AgentWorkspace, query: string, limit = 12): Promise<{ id: string; type: string; name: string; module: string | null; label: ObjectLabel; match: string }[]> {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9@-]+/)
    .map((w) => w.replace(/^@/, ''))
    .filter((w) => w.length >= 3 && !STOP.has(w));
  if (words.length === 0) return [];
  const files = ws.view();
  const model = await ws.model();
  const hits: { id: string; type: string; name: string; module: string | null; label: ObjectLabel; match: string; score: number }[] = [];
  const consider = (id: string, type: string, raw: Record<string, unknown>): void => {
    const texts = [...TEXT_FIELDS.map((k) => raw[k]).filter((v): v is string => typeof v === 'string'), id];
    if (type === 'entity' && Array.isArray(raw['fields'])) texts.push((raw['fields'] as { key: string; name?: string }[]).map((f) => `${f.key} ${f.name ?? ''}`).join(' '));
    if (type === 'state-machine' && Array.isArray(raw['states'])) texts.push((raw['states'] as string[]).join(' '));
    let score = 0;
    let match = '';
    for (const t of texts) {
      const low = t.toLowerCase();
      const n = words.filter((w) => low.includes(w) || (w.length > 4 && low.includes(w.slice(0, -1)))).length;
      if (n > 0 && match === '') match = t;
      score += n;
    }
    if (score > 0) hits.push({ id, type, name: String(raw['name'] ?? id), module: typeof raw['module'] === 'string' ? (raw['module'] as string) : type === 'module' ? id : null, label: ws.label(id).label, match: clip(match, 160)!, score });
  };
  for (const [id, path] of catalogIndex(files)) {
    const raw = readRaw(files, path);
    if (raw !== undefined) consider(id, path.split('/')[1]!, raw);
  }
  for (const p of model.processes.values()) consider(p.id, 'process', { name: p.name, module: model.catalog.bindingOf(p.id)?.module });
  return hits
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .slice(0, limit)
    .map(({ score: _s, ...h }) => h);
}

const STOP = new Set(['the', 'and', 'for', 'are', 'what', 'why', 'how', 'does', 'this', 'that', 'with', 'when', 'can', 'who', 'which', 'there', 'exist', 'exists', 'rule', 'model', 'about', 'from', 'into', 'have', 'has', 'will', 'should', 'happen', 'happens', 'tell']);

export async function validateTool(ws: AgentWorkspace, explore: boolean): Promise<unknown> {
  const report = validateProject(await ws.model(), { explore });
  return {
    errors: report.errors,
    warnings: report.warnings,
    bounded: report.bounded.label,
    issues: report.issues.slice(0, 30).map(issueBrief),
    ...(report.issues.length > 30 ? { more: report.issues.length - 30 } : {}),
  };
}

export interface Gap {
  readonly kind: 'gateway-default' | 'gateway' | 'no-scenario' | 'no-failure-scenario' | 'branch-untested' | 'transition-unused' | 'unbound' | 'open-decision' | 'open-assumption' | 'scenario-failing';
  readonly where: string;
  readonly message: string;
  readonly suggestion: string;
}

/**
 * What the model leaves open: gateways without a default or with uncovered outcomes (from
 * `validateProject`), processes without scenarios, validations no scenario makes fail, gateway
 * branches no scenario takes, transitions no process uses, failing scenarios, open notes.
 */
export async function findGaps(ws: AgentWorkspace): Promise<Gap[]> {
  const model = await ws.model();
  const c = model.catalog;
  const gaps: Gap[] = [];
  for (const i of validateProject(model, { explore: false }).issues) {
    const where = issueBrief(i).where;
    if (i.code === 'W-GATEWAY-NO-DEFAULT') gaps.push({ kind: 'gateway-default', where, message: i.message, suggestion: i.fix });
    else if (i.code === 'E-GATEWAY-UNCOVERED' || i.code === 'W-NO-OUTCOME') gaps.push({ kind: 'gateway', where, message: i.message, suggestion: i.fix });
    else if (i.code === 'I-UNBOUND-PROCESS' || i.code === 'W-CALL-UNBOUND') gaps.push({ kind: 'unbound', where, message: i.message, suggestion: i.fix });
  }
  const byProcess = new Map<string, string[]>();
  for (const s of c.scenarios.values()) byProcess.set(s.process, [...(byProcess.get(s.process) ?? []), s.id]);
  const results = new Map<string, ReturnType<typeof scenarioCheck> & { visited: readonly string[] }>();
  for (const s of c.scenarios.values()) {
    let visited: readonly string[] = [];
    try {
      visited = createRun(model, s.id).runToEnd().visited;
    } catch {
      /* reported by scenarioCheck */
    }
    const r = { ...scenarioCheck(model, s.id), visited };
    results.set(s.id, r);
    if (!r.passed) gaps.push({ kind: 'scenario-failing', where: s.id, message: `scenario ${s.id} does not meet its expectation: ${r.mismatches.join('; ') || r.outcome}`, suggestion: 'fix the model or, if the new behaviour is intended, the expectation' });
  }
  const usedTransitions = new Set<string>();
  for (const b of c.bindings.values()) {
    const scenarios = byProcess.get(b.process) ?? [];
    if (!model.processes.has(b.process)) continue;
    if (scenarios.length === 0) {
      gaps.push({ kind: 'no-scenario', where: b.process, message: `process ${b.process} has no scenario`, suggestion: 'add a scenario for the normal path (and one per way it can fail)' });
    }
    const validations = new Set<string>();
    let canFail = false;
    for (const el of Object.values(b.elements)) {
      for (const a of el.actions) {
        if (a.kind === 'validate') validations.add(a.rule);
        if (a.kind === 'fail') canFail = true;
        if (a.kind === 'transition') {
          usedTransitions.add(`${a.machine}#${a.transition}`);
          const m = c.machines.get(a.machine);
          const t = m?.transitions.find((x) => x.id === a.transition);
          if (t?.guard !== undefined) validations.add(t.guard);
        }
        if (a.kind === 'create' || a.kind === 'update') for (const v of c.entities.get(a.entity)?.validations ?? []) validations.add(v);
      }
      if (el.fail !== undefined) canFail = true;
    }
    const failing = scenarios.filter((s) => c.scenarios.get(s)?.expected?.outcome === 'failed');
    if (scenarios.length > 0 && (validations.size > 0 || canFail) && failing.length === 0) {
      gaps.push({
        kind: 'no-failure-scenario',
        where: b.process,
        message: `process ${b.process} can fail (${[...validations].join(', ') || 'fail action'}) but no scenario expects a failure`,
        suggestion: 'add a scenario where the rule is false and expect outcome failed with its code',
      });
    }
    const p = model.processes.get(b.process)!;
    const visited = new Set(scenarios.flatMap((s) => results.get(s)?.visited ?? []));
    for (const [fid, f] of Object.entries(p.graph.flows)) {
      if (!/Gateway$/.test(p.types[f.from] ?? '') || scenarios.length === 0) continue;
      if (!visited.has(f.to)) gaps.push({ kind: 'branch-untested', where: `${b.process} / ${fid}`, message: `no scenario takes the branch ${f.name || fid} (to ${f.to})`, suggestion: 'add a scenario that takes this branch' });
    }
  }
  for (const m of c.machines.values()) {
    for (const t of m.transitions) {
      if (!usedTransitions.has(`${m.id}#${t.id}`)) gaps.push({ kind: 'transition-unused', where: `${m.id} / ${t.id}`, message: `no process performs transition ${t.id} of ${m.id}`, suggestion: 'bind it to a process step, or confirm it is done outside this model' });
    }
  }
  for (const n of readNotes(ws.view())) {
    if (n.status !== 'open') continue;
    gaps.push(
      n.type === 'decision'
        ? { kind: 'open-decision', where: n.id, message: `open decision: ${clip(n.question)}`, suggestion: n.options.length > 0 ? `ask the person to choose: ${n.options.join(' / ')}` : 'ask the person' }
        : { kind: 'open-assumption', where: n.id, message: `assumption not yet confirmed: ${clip(n.statement)}`, suggestion: 'ask the person to confirm or reject it' },
    );
  }
  return gaps;
}

/** A trace in plain lines (at most `limit`). */
export function traceLines(result: RunResult, limit = 60): string[] {
  const lines: string[] = [];
  for (const s of result.trace) {
    const indent = '  '.repeat(s.frame.depth);
    let line = `${s.step}. ${indent}[${s.frame.processName}] ${s.element.name || s.element.id}: ${s.description}`;
    if (s.decision !== undefined && s.decision.explanation.length > 0) line += ` (because ${s.decision.explanation.join('; ')})`;
    if (s.failure !== undefined) line += ` FAILED ${s.failure.code}: ${s.failure.message}`;
    lines.push(clip(line, 400)!);
  }
  if (lines.length > limit) return [...lines.slice(0, limit - 1), `… ${lines.length - limit + 1} more steps`];
  return lines;
}

export interface SimulateInput extends Partial<RunInput> {
  readonly scenario?: string;
}

/** Runs a stored scenario or an ad-hoc case through the deterministic engine. */
export async function simulate(ws: AgentWorkspace, input: SimulateInput, model?: BusinessModel): Promise<unknown> {
  const m = model ?? (await ws.model());
  try {
    if (input.scenario !== undefined) {
      if (!m.catalog.scenarios.has(input.scenario)) throw new AgentError('E-NOT-FOUND', `no scenario ${input.scenario}`);
      const run = createRun(m, input.scenario).runToEnd();
      const check = scenarioCheck(m, input.scenario);
      return { scenario: input.scenario, outcome: run.outcome, failure: run.failure === null ? null : { code: run.failure.code, message: run.failure.message }, passed: check.passed, mismatches: check.mismatches, case: run.case, store: run.store, trace: traceLines(run) };
    }
    if (input.process === undefined) throw new AgentError('E-INPUT', 'give a scenario id, or a process with inputs');
    const runInput: RunInput = {
      process: input.process,
      ...(input.inputs === undefined ? {} : { inputs: input.inputs }),
      ...(input.initialStore === undefined ? {} : { initialStore: input.initialStore }),
      ...(input.humanResponses === undefined ? {} : { humanResponses: input.humanResponses }),
      ...(input.externalResponses === undefined ? {} : { externalResponses: input.externalResponses }),
      ...(input.maxSteps === undefined ? {} : { maxSteps: input.maxSteps }),
    };
    const run = createRun(m, runInput).runToEnd();
    return { process: input.process, outcome: run.outcome, failure: run.failure === null ? null : { code: run.failure.code, message: run.failure.message }, invariantViolations: run.invariantViolations.map((v) => v.message), case: run.case, store: run.store, trace: traceLines(run) };
  } catch (e) {
    if (e instanceof RunSetupError) throw new AgentError('E-INPUT', `the run cannot start: ${e.code}: ${e.message}`);
    throw e;
  }
}

export async function checkAllScenarios(ws: AgentWorkspace): Promise<{ total: number; passed: number; failed: number; scenarios: { id: string; process: string; label: ObjectLabel; passed: boolean; outcome: string; mismatches: readonly string[] }[] }> {
  const model = await ws.model();
  const scenarios = [...model.catalog.scenarios.values()].map((s) => {
    const r = scenarioCheck(model, s.id);
    return { id: s.id, process: s.process, label: ws.label(s.id).label, passed: r.passed, outcome: r.outcome, mismatches: r.mismatches };
  });
  const passed = scenarios.filter((s) => s.passed).length;
  return { total: scenarios.length, passed, failed: scenarios.length - passed, scenarios };
}

/** Impact of the current content (staged changes included) against the approved baseline. */
export async function impactTool(ws: AgentWorkspace): Promise<unknown> {
  if (ws.baseline === undefined) return { note: 'there is no approved version yet; nothing to compare with' };
  const [base, head] = [await modelOf(ws.baseline.files), await ws.model()];
  const diff = diffModels(ws.baseline.files, ws.view(), { before: base, after: head });
  const impact = analyzeImpact(base, head, diff);
  return {
    against: ws.baseline.ref,
    changes: diff.changes.map((c) => ({ change: c.change, kind: c.kind, id: c.id, name: c.name })),
    modules: impact.modules.map((m) => ({ id: m.id, name: m.name, direct: m.direct, processes: m.processes })),
    processes: impact.processes.map((p) => ({ id: p.id, direct: p.direct, why: p.explanation })),
    problems: impact.problems.map((p) => ({ code: p.issue.code, new: p.new, message: p.issue.message })),
  };
}

/** Who uses `id` (rules, bindings, processes, scenarios, machines…), from the collab reference graph. */
function usersOf(model: BusinessModel, id: string): { id: string; kind: string; at: string }[] {
  const g = buildGraph(model);
  const key = `catalog:${id}`;
  return g.edges
    .filter((e) => e.to === key && e.kind === 'reference')
    .map((e) => ({ id: g.nodes.get(e.from)?.id ?? e.from, kind: g.nodes.get(e.from)?.kind ?? '', at: e.at }))
    .filter((u, i, all) => all.findIndex((x) => x.id === u.id && x.at === u.at) === i);
}

/** "Why does this rule exist": what it says, why (rationale and provenance), who uses it, how firm it is. */
export async function explainRule(ws: AgentWorkspace, id: string): Promise<unknown> {
  const model = await ws.model();
  const r = model.catalog.rules.get(id);
  if (r === undefined) throw new AgentError('E-NOT-FOUND', `no rule ${id}`);
  const raw = readRaw(ws.view(), catalogIndex(ws.view()).get(id)!) ?? {};
  const notes = readNotes(ws.view()).filter((n) => n.about.includes(id));
  return {
    id,
    name: r.name,
    module: r.module,
    ...ws.label(id),
    kind: r.kind,
    expression: r.expression,
    ...(r.entity === undefined ? {} : { entity: r.entity }),
    says: r.explanation ?? null,
    why: r.rationale ?? null,
    provenance: raw['provenance'] ?? null,
    usedBy: usersOf(model, id),
    notes: notes.map((n) => ({ id: n.id, type: n.type, status: n.status, text: n.type === 'decision' ? n.question : n.statement })),
    ...(r.rationale === undefined ? { gap: 'the rule records no rationale: the model does not say why it exists' } : {}),
  };
}

/** An entity's lifecycle from its state machine: states, transitions with guards, and which processes perform them. */
export async function explainLifecycle(ws: AgentWorkspace, entityId: string): Promise<unknown> {
  const model = await ws.model();
  const c = model.catalog;
  const e = c.entities.get(entityId);
  if (e === undefined) throw new AgentError('E-NOT-FOUND', `no entity ${entityId}`);
  const m = c.machineOf(entityId);
  if (m === undefined) return { entity: entityId, name: e.name, ...ws.label(entityId), machine: null, note: 'this entity has no state machine: its records have no lifecycle states' };
  const performers = new Map<string, string[]>();
  for (const b of c.bindings.values()) {
    for (const [el, eb] of Object.entries(b.elements)) {
      for (const a of eb.actions) if (a.kind === 'transition' && a.machine === m.id) performers.set(a.transition, [...(performers.get(a.transition) ?? []), `${b.process}#${el}`]);
    }
  }
  const issues = validateProject(model, { explore: false }).issues.filter((i) => i.location.object === m.id).map(issueBrief);
  return {
    entity: entityId,
    name: e.name,
    machine: m.id,
    ...ws.label(m.id),
    initial: m.initial,
    states: m.states.map((s) => ({ state: s, terminal: m.terminal.includes(s), entered: m.transitions.filter((t) => t.to === s).map((t) => t.id), left: m.transitions.filter((t) => t.from.includes(s)).map((t) => t.id) })),
    transitions: m.transitions.map((t) => ({
      id: t.id,
      name: t.name ?? t.id,
      from: t.from,
      to: t.to,
      guard: t.guard === undefined ? null : { rule: t.guard, says: c.rules.get(t.guard)?.explanation ?? null },
      sets: t.actions.map((a) => `${a.set} = ${a.value}`),
      performedBy: performers.get(t.id) ?? [],
    })),
    issues,
  };
}

/**
 * Replays a scenario. When it is in the approved baseline the replay runs on the approved model
 * (the approved behaviour, labelled so); otherwise on the current content (labelled draft).
 */
export async function replayScenario(ws: AgentWorkspace, id: string): Promise<unknown> {
  const head = await ws.model();
  const base = ws.baselineModel() === undefined ? undefined : await ws.baselineModel()!;
  const approved = base !== undefined && base.catalog.scenarios.has(id);
  const model = approved ? base : head;
  if (!model.catalog.scenarios.has(id)) throw new AgentError('E-NOT-FOUND', `no scenario ${id}`);
  const s = model.catalog.scenarios.get(id)!;
  const result = (await simulate(ws, { scenario: id }, model)) as Record<string, unknown>;
  return {
    scenario: id,
    name: s.name,
    process: s.process,
    ranOn: approved ? `approved version ${ws.baseline!.ref}` : `current content of ${ws.ref}`,
    label: approved ? 'approved' : ws.label(id).label,
    ...(approved && ws.label(id).label !== 'approved' ? { note: 'this scenario or its model differs in the current draft; the replay shows the approved behaviour' } : {}),
    description: s.description ?? null,
    expected: s.expected ?? null,
    ...result,
  };
}

/** The processes of the manifest (ids and names), for prompts. */
export function processList(ws: AgentWorkspace): { id: string; name: string }[] {
  return readManifest(ws.view()).processes.map((p) => ({ id: p.id, name: p.name }));
}
