/**
 * Read views of a loaded business model for coding agents (EXT-12): the project structure, modules,
 * the executable view of a process (its steps with their bindings), entities with their
 * relationships, state machines, rules, process contracts, cross-module dependencies, scenarios
 * with expected outcomes, and the feature slice (one object plus exactly its transitive
 * dependencies). Pure and deterministic: the same model gives the same JSON.
 */
import type {
  Contract,
  ElementBinding,
  EntityObject,
  FlowBinding,
  ModelObject,
  ModuleObject,
  ProcessBindingObject,
  RuleObject,
  ScenarioObject,
  StateMachineObject,
} from '@bizmodel/model';
import type { BusinessModel, ProcessInfo } from '../project.js';
import { kindOf, objectReferences, ownerModule, type Reference, type RefKind } from './refs.js';

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class UnknownIdError extends Error {
  override readonly name = 'UnknownIdError';
  constructor(
    readonly kind: string,
    readonly id: string,
    readonly known: readonly string[],
  ) {
    super(`unknown ${kind} ${JSON.stringify(id)}; known: ${known.length === 0 ? 'none' : known.join(', ')}`);
  }
}

/* ------------------------------------------------------------ structure */

export interface ProcessSummary {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly module: string | null;
  readonly binding: string | null;
  readonly file: string;
}

export interface ModelStructure {
  readonly name: string;
  readonly manifestVersion: 1 | 2 | 3;
  readonly modules: readonly { readonly id: string; readonly name: string; readonly description: string | null; readonly dependencies: readonly string[] }[];
  readonly processes: readonly ProcessSummary[];
  readonly counts: Readonly<Record<string, number>>;
  readonly problems: BusinessModel['problems'];
  readonly foreign: readonly string[];
}

export function processSummary(model: BusinessModel, p: ProcessInfo): ProcessSummary {
  const b = model.catalog.bindingOf(p.id);
  return { id: p.id, slug: p.slug, name: p.name, module: b?.module ?? null, binding: b?.id ?? null, file: p.file };
}

export function modelStructure(model: BusinessModel): ModelStructure {
  const c = model.catalog;
  return {
    name: model.name,
    manifestVersion: model.version,
    modules: [...c.modules.values()].map((m) => ({ id: m.id, name: m.name, description: m.description ?? null, dependencies: m.dependencies })),
    processes: [...model.processes.values()].map((p) => processSummary(model, p)),
    counts: {
      modules: c.modules.size,
      processes: model.processes.size,
      entities: c.entities.size,
      stateMachines: c.machines.size,
      rules: c.rules.size,
      processBindings: c.bindings.size,
      scenarios: c.scenarios.size,
    },
    problems: model.problems,
    foreign: model.foreign,
  };
}

/* --------------------------------------------------------------- module */

export interface ModuleView {
  readonly module: ModuleObject;
  readonly processes: readonly ProcessSummary[];
  readonly objects: Readonly<Record<'entity' | 'state-machine' | 'rule' | 'process-binding' | 'scenario', readonly string[]>>;
  readonly dependencies: ModuleDependencies;
}

export function moduleView(model: BusinessModel, id: string): ModuleView {
  const m = model.catalog.modules.get(id);
  if (m === undefined) throw new UnknownIdError('module', id, [...model.catalog.modules.keys()]);
  const objects = { entity: [] as string[], 'state-machine': [] as string[], rule: [] as string[], 'process-binding': [] as string[], scenario: [] as string[] };
  for (const o of model.catalog.objects()) if (o.type !== 'module' && o.module === id) objects[o.type].push(o.id);
  return {
    module: m,
    processes: [...model.processes.values()].filter((p) => model.catalog.bindingOf(p.id)?.module === id).map((p) => processSummary(model, p)),
    objects,
    dependencies: moduleDependencies(model).modules.find((d) => d.id === id)!,
  };
}

/* -------------------------------------------------- executable process */

export interface ExecutableFlow {
  readonly flow: string;
  readonly name: string;
  readonly to: string;
  readonly default: boolean;
  /** The bound condition rule; `null` when the flow has none. */
  readonly condition: FlowBinding | null;
}

export interface ExecutableStep {
  readonly id: string;
  readonly name: string;
  /** BPMN element type (`bpmn:ExclusiveGateway`, …). */
  readonly bpmnType: string;
  /** Case engine node type (`start`, `task`, `xor`, `and`, `end`, `timer`, `messageCatch`, `compensationBoundary`, …). */
  readonly kind: string;
  readonly lane: string | null;
  readonly attachedTo: string | null;
  /** The element's binding (actions, call, fail, transaction); `null` when it has none. */
  readonly binding: ElementBinding | null;
  readonly next: readonly ExecutableFlow[];
}

export interface ExecutableProcess {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly module: string | null;
  readonly binding: string | null;
  readonly bpmnProcessId: string;
  readonly start: string | null;
  readonly transaction: boolean;
  readonly contract: Contract | null;
  readonly steps: readonly ExecutableStep[];
  /** Exclusive / inclusive gateways: the business decisions of this process, with their options. */
  readonly decisions: readonly { readonly id: string; readonly name: string; readonly kind: string; readonly options: readonly ExecutableFlow[] }[];
  /** Processes called by this one (directly), by id. */
  readonly calls: readonly string[];
}

const DECISION_KINDS = new Set(['xor', 'or', 'eventGateway']);

export function executableProcess(model: BusinessModel, id: string): ExecutableProcess {
  const p = model.processes.get(id);
  if (p === undefined) throw new UnknownIdError('process', id, [...model.processes.keys()]);
  const b: ProcessBindingObject | undefined = model.catalog.bindingOf(id);
  const flowsFrom = new Map<string, ExecutableFlow[]>();
  for (const [fid, f] of Object.entries(p.graph.flows)) {
    const list = flowsFrom.get(f.from) ?? [];
    list.push({ flow: fid, name: f.name, to: f.to, default: f.isDefault, condition: b?.flows[fid] ?? null });
    flowsFrom.set(f.from, list);
  }
  const steps: ExecutableStep[] = Object.entries(p.graph.nodes).map(([nid, n]) => ({
    id: nid,
    name: n.name,
    bpmnType: p.types[nid] ?? (n.bpmnType || n.type),
    kind: n.type,
    lane: n.lane ?? null,
    attachedTo: n.attachedTo ?? null,
    binding: b?.elements[nid] ?? null,
    next: flowsFrom.get(nid) ?? [],
  }));
  const calls = new Set<string>();
  for (const e of Object.values(b?.elements ?? {})) if (e.call !== undefined) calls.add(e.call.process);
  return {
    id,
    name: p.name,
    slug: p.slug,
    module: b?.module ?? null,
    binding: b?.id ?? null,
    bpmnProcessId: p.bpmnProcessId,
    start: b?.start ?? null,
    transaction: b?.transaction ?? false,
    contract: b?.contract ?? null,
    steps,
    decisions: steps.filter((s) => DECISION_KINDS.has(s.kind)).map((s) => ({ id: s.id, name: s.name, kind: s.kind, options: s.next })),
    calls: [...calls].sort(cmp),
  };
}

/* ------------------------------------------------------------- entities */

export interface EntityRelationship {
  readonly from: string;
  readonly field: string;
  readonly to: string;
  readonly required: boolean;
  readonly unique: boolean;
  readonly onDelete: 'restrict' | 'cascade' | 'nullify';
}

export interface EntitiesView {
  readonly entities: readonly (EntityObject & { readonly stateMachine: string | null })[];
  readonly relationships: readonly EntityRelationship[];
}

export function entitiesView(model: BusinessModel, filter: { module?: string | undefined; entity?: string | undefined } = {}): EntitiesView {
  const c = model.catalog;
  if (filter.module !== undefined && !c.modules.has(filter.module)) throw new UnknownIdError('module', filter.module, [...c.modules.keys()]);
  if (filter.entity !== undefined && !c.entities.has(filter.entity)) throw new UnknownIdError('entity', filter.entity, [...c.entities.keys()]);
  const list = [...c.entities.values()].filter((e) => (filter.module === undefined || e.module === filter.module) && (filter.entity === undefined || e.id === filter.entity));
  const ids = new Set(list.map((e) => e.id));
  const relationships: EntityRelationship[] = [];
  for (const e of c.entities.values()) {
    for (const f of e.fields) {
      if (f.reference === undefined) continue;
      if (!ids.has(e.id) && !ids.has(f.reference.entity)) continue;
      relationships.push({ from: e.id, field: f.key, to: f.reference.entity, required: f.required, unique: f.unique, onDelete: f.reference.onDelete });
    }
  }
  return { entities: list.map((e) => ({ ...e, stateMachine: c.machineOf(e.id)?.id ?? null })), relationships };
}

export function stateMachinesView(model: BusinessModel, filter: { module?: string | undefined; entity?: string | undefined } = {}): readonly StateMachineObject[] {
  const c = model.catalog;
  if (filter.module !== undefined && !c.modules.has(filter.module)) throw new UnknownIdError('module', filter.module, [...c.modules.keys()]);
  if (filter.entity !== undefined && !c.entities.has(filter.entity)) throw new UnknownIdError('entity', filter.entity, [...c.entities.keys()]);
  return [...c.machines.values()].filter((m) => (filter.module === undefined || m.module === filter.module) && (filter.entity === undefined || m.entity === filter.entity));
}

export function rulesView(model: BusinessModel, filter: { module?: string | undefined; kind?: string | undefined } = {}): readonly (RuleObject & { readonly usedBy: readonly string[] })[] {
  const c = model.catalog;
  if (filter.module !== undefined && !c.modules.has(filter.module)) throw new UnknownIdError('module', filter.module, [...c.modules.keys()]);
  const users = usersIndex(model);
  return [...c.rules.values()]
    .filter((r) => (filter.module === undefined || r.module === filter.module) && (filter.kind === undefined || r.kind === filter.kind))
    .map((r) => ({ ...r, usedBy: [...(users.get(r.id) ?? [])].sort(cmp) }));
}

/** id → ids of the objects that reference it. */
function usersIndex(model: BusinessModel): Map<string, Set<string>> {
  const users = new Map<string, Set<string>>();
  for (const o of model.catalog.objects()) {
    for (const r of objectReferences(model, o)) {
      if (r.path === 'module' || r.to === o.id) continue;
      const s = users.get(r.to) ?? new Set<string>();
      s.add(o.id);
      users.set(r.to, s);
    }
  }
  return users;
}

/* ------------------------------------------------------------ contracts */

export interface ProcessContractView {
  readonly process: string;
  readonly name: string;
  readonly module: string | null;
  readonly binding: string | null;
  readonly transaction: boolean;
  readonly contract: Contract | null;
  /** Call activities (in any process) that call this one, with their input/output mappings. */
  readonly callers: readonly { readonly process: string; readonly element: string; readonly inputs: Readonly<Record<string, string>>; readonly outputs: Readonly<Record<string, string>>; readonly transaction: boolean }[];
}

export function processContracts(model: BusinessModel, processId?: string): readonly ProcessContractView[] {
  if (processId !== undefined && !model.processes.has(processId)) throw new UnknownIdError('process', processId, [...model.processes.keys()]);
  const out: ProcessContractView[] = [];
  for (const p of model.processes.values()) {
    if (processId !== undefined && p.id !== processId) continue;
    const b = model.catalog.bindingOf(p.id);
    const callers: ProcessContractView['callers'][number][] = [];
    for (const other of model.catalog.bindings.values()) {
      for (const [el, e] of Object.entries(other.elements)) {
        if (e.call?.process === p.id) callers.push({ process: other.process, element: el, inputs: e.call.inputs, outputs: e.call.outputs, transaction: e.transaction });
      }
    }
    out.push({ process: p.id, name: p.name, module: b?.module ?? null, binding: b?.id ?? null, transaction: b?.transaction ?? false, contract: b?.contract ?? null, callers });
  }
  return out;
}

/* ------------------------------------------------- module dependencies */

export interface CrossModuleUse {
  readonly from: string;
  readonly path: string;
  readonly to: string;
  readonly toKind: RefKind | 'missing';
}

export interface ModuleDependencies {
  readonly id: string;
  readonly name: string;
  readonly declared: readonly string[];
  /** Modules whose objects this module's objects actually reference, with each reference. */
  readonly uses: readonly { readonly module: string; readonly declared: boolean; readonly references: readonly CrossModuleUse[] }[];
  readonly usedBy: readonly string[];
}

export function moduleDependencies(model: BusinessModel): { readonly modules: readonly ModuleDependencies[]; readonly undeclared: readonly CrossModuleUse[] } {
  const c = model.catalog;
  const uses = new Map<string, Map<string, CrossModuleUse[]>>();
  for (const o of c.objects()) {
    const from = ownerModule(model, o.id);
    if (from === undefined) continue;
    for (const r of objectReferences(model, o)) {
      if (o.type === 'module') continue; // declarations are listed as `declared`
      const to = ownerModule(model, r.to);
      if (to === undefined || to === from) continue;
      const byModule = uses.get(from) ?? new Map<string, CrossModuleUse[]>();
      const list = byModule.get(to) ?? [];
      list.push({ from: o.id, path: r.path, to: r.to, toKind: r.kind });
      byModule.set(to, list);
      uses.set(from, byModule);
    }
  }
  const closure = (a: string): Set<string> => {
    const seen = new Set<string>();
    const work = [...(c.modules.get(a)?.dependencies ?? [])];
    while (work.length > 0) {
      const m = work.pop()!;
      if (seen.has(m)) continue;
      seen.add(m);
      work.push(...(c.modules.get(m)?.dependencies ?? []));
    }
    return seen;
  };
  const undeclared: CrossModuleUse[] = [];
  const modules = [...c.modules.values()].map((m) => {
    const reach = closure(m.id);
    const list = [...(uses.get(m.id) ?? new Map<string, CrossModuleUse[]>()).entries()]
      .sort(([a], [b]) => cmp(a, b))
      .map(([module, references]) => {
        const declared = reach.has(module);
        if (!declared) undeclared.push(...references);
        return { module, declared, references };
      });
    const usedBy = [...uses.entries()].filter(([, byModule]) => byModule.has(m.id)).map(([from]) => from).sort(cmp);
    return { id: m.id, name: m.name, declared: m.dependencies, uses: list, usedBy };
  });
  return { modules, undeclared };
}

/* ------------------------------------------------------------ scenarios */

export function scenariosView(model: BusinessModel, filter: { process?: string | undefined; scenario?: string | undefined; module?: string | undefined } = {}): readonly ScenarioObject[] {
  const c = model.catalog;
  if (filter.scenario !== undefined && !c.scenarios.has(filter.scenario)) throw new UnknownIdError('scenario', filter.scenario, [...c.scenarios.keys()]);
  if (filter.process !== undefined && !model.processes.has(filter.process)) throw new UnknownIdError('process', filter.process, [...model.processes.keys()]);
  if (filter.module !== undefined && !c.modules.has(filter.module)) throw new UnknownIdError('module', filter.module, [...c.modules.keys()]);
  return [...c.scenarios.values()].filter(
    (s) => (filter.scenario === undefined || s.id === filter.scenario) && (filter.process === undefined || s.process === filter.process) && (filter.module === undefined || s.module === filter.module),
  );
}

/* --------------------------------------------------------- feature slice */

export interface FeatureSlice {
  /** The object the slice was asked for. */
  readonly root: { readonly id: string; readonly kind: RefKind };
  /** Executable views of the root process (when it is one) and of every process it calls, transitively. */
  readonly processes: readonly ExecutableProcess[];
  readonly processBindings: readonly ProcessBindingObject[];
  readonly entities: readonly EntityObject[];
  readonly stateMachines: readonly StateMachineObject[];
  readonly rules: readonly RuleObject[];
  /** The contracts of the processes in the slice (also inside their bindings). */
  readonly contracts: readonly { readonly process: string; readonly contract: Contract }[];
  /** The modules that own something in the slice (id and name only). */
  readonly modules: readonly { readonly id: string; readonly name: string }[];
  /** References that point at nothing (the model is broken there). */
  readonly missing: readonly Reference[];
  /** Why each object is in the slice: id → the id that pulled it in (the root has none). */
  readonly reasons: Readonly<Record<string, string>>;
}

/**
 * One process (or entity, state machine, rule, process binding) plus exactly what it depends on,
 * transitively, and nothing else. The closure rule:
 * - a process → its binding; a binding → every entity, machine, rule and process it names
 *   (called processes recursively);
 * - an entity → the entities its reference fields point at, its validation rules, its state
 *   machine and the invariant rules scoped to it;
 * - a state machine → its entity and its guard rules (and the ids in its action expressions);
 * - a rule → its entity and the rules and entities its expression names;
 * - an invariant rule without an entity is checked after every step, so it is included when its
 *   expression names an entity already in the slice.
 * Modules are not followed (a module's other objects are not dependencies); scenarios are not
 * included.
 */
export function featureSlice(model: BusinessModel, id: string): FeatureSlice {
  const c = model.catalog;
  const rootKind = kindOf(model, id);
  if (rootKind === 'missing' || rootKind === 'module' || rootKind === 'scenario') {
    const known = [...model.processes.keys(), ...c.entities.keys(), ...c.machines.keys(), ...c.rules.keys(), ...c.bindings.keys()];
    throw new UnknownIdError('process, entity, state machine, rule or process binding', id, known);
  }
  const included = new Map<string, RefKind>();
  const reasons: Record<string, string> = {};
  const missing: Reference[] = [];
  const work: string[] = [];
  const include = (to: string, kind: RefKind, by: string | null): void => {
    if (included.has(to)) return;
    included.set(to, kind);
    if (by !== null) reasons[to] = by;
    work.push(to);
  };
  include(id, rootKind, null);
  const follow = (from: string, refs: readonly Reference[]): void => {
    for (const r of refs) {
      if (r.path === 'module') continue;
      if (r.kind === 'missing') missing.push(r);
      else if (r.kind !== 'module' && r.kind !== 'scenario') include(r.to, r.kind, from);
    }
  };
  const unscopedInvariants = [...c.rules.values()].filter((r) => r.kind === 'invariant' && r.entity === undefined);
  for (;;) {
    while (work.length > 0) {
      const cur = work.shift()!;
      const kind = included.get(cur)!;
      if (kind === 'process') {
        const b = c.bindingOf(cur);
        if (b !== undefined) include(b.id, 'process-binding', cur);
        continue;
      }
      const o = c.get(cur)!;
      follow(cur, objectReferences(model, o));
      if (o.type === 'entity') {
        const m = c.machineOf(o.id);
        if (m !== undefined) include(m.id, 'state-machine', cur);
        for (const r of c.rules.values()) if (r.kind === 'invariant' && r.entity === o.id) include(r.id, 'rule', cur);
      }
    }
    // Unscoped invariants that read an entity of the slice; repeat until nothing new comes in.
    const before = included.size;
    for (const r of unscopedInvariants) {
      if (included.has(r.id)) continue;
      const by = objectReferences(model, r).find((ref) => ref.kind === 'entity' && included.has(ref.to));
      if (by !== undefined) include(r.id, 'rule', by.to);
    }
    if (included.size === before) break;
  }
  const ofKind = <T extends ModelObject>(k: RefKind): T[] =>
    [...included.entries()]
      .filter(([, kind]) => kind === k)
      .map(([i]) => c.get(i) as T)
      .sort((a, b) => cmp(a.id, b.id));
  const processIds = [...included.entries()].filter(([, k]) => k === 'process').map(([i]) => i);
  // A binding root pulls its process in through `process`; keep the root first, then by id.
  const processes = processIds.sort((a, b) => (a === id ? -1 : b === id ? 1 : cmp(a, b))).map((p) => executableProcess(model, p));
  const bindings = ofKind<ProcessBindingObject>('process-binding');
  const owners = new Set<string>();
  for (const [i] of included) {
    const m = ownerModule(model, i);
    if (m !== undefined) owners.add(m);
  }
  return {
    root: { id, kind: rootKind },
    processes,
    processBindings: bindings,
    entities: ofKind<EntityObject>('entity'),
    stateMachines: ofKind<StateMachineObject>('state-machine'),
    rules: ofKind<RuleObject>('rule'),
    contracts: bindings.map((b) => ({ process: b.process, contract: b.contract })).sort((a, b) => cmp(a.process, b.process)),
    modules: [...owners].sort(cmp).map((m) => ({ id: m, name: c.modules.get(m)?.name ?? m })),
    missing,
    reasons,
  };
}
