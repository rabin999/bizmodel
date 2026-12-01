/**
 * Impact analysis (EXT-09, ADR-0006): what a change (head vs base) affects. The affected set is
 * the reverse closure of the changed objects over the reference graph of both models, plus the
 * data flow through entities (see `graph.ts`). Broken references and incompatible contracts come
 * from `validateProject` (structural checks only, no exploration), compared with the base.
 */
import { validateProject, type BusinessModel, type Issue } from '@bizmodel/exec';
import { comparePaths } from './canonical.js';
import type { ModelDiff } from './diff.js';
import { buildGraph, unionGraph, type Edge, type NodeInfo } from './graph.js';

export type ImpactReason = 'changed' | 'reference' | 'data';

export interface AffectedItem {
  /** Unit key (`catalog:<id>` or `process:<id>`). */
  readonly key: string;
  /** `process`, `rule`, `entity`, `state-machine`, `process-binding`, `scenario`, `module`… */
  readonly kind: string;
  readonly id: string;
  readonly name: string;
  readonly module?: string;
  /** `changed`: the object itself changed; `reference`: it uses an affected object; `data`: it reads records an affected process writes. */
  readonly reason: ImpactReason;
  /** The change kind, for changed objects. */
  readonly change?: 'added' | 'removed' | 'modified';
  /** Changed objects and the objects that use them directly. */
  readonly direct: boolean;
  /** Steps from the nearest changed object (0 for the changed object). */
  readonly distance: number;
  /** Ids from the changed object to this one, the changed object first; an entity reached through its records is marked `(records)`. */
  readonly via: readonly string[];
  /** Why, in words. */
  readonly explanation: string;
}

export interface AffectedModule {
  readonly id: string;
  readonly name: string;
  /** It owns a changed object or an object that uses one directly. */
  readonly direct: boolean;
  /** Affected objects of this module, by kind. */
  readonly processes: readonly string[];
  readonly objects: readonly string[];
}

export interface ImpactProblem {
  readonly kind: 'broken-reference' | 'incompatible-contract' | 'load' | 'other';
  readonly issue: Issue;
  /** Not present in the base. */
  readonly new: boolean;
}

export interface ImpactReport {
  readonly changed: readonly AffectedItem[];
  readonly affected: readonly AffectedItem[];
  readonly modules: readonly AffectedModule[];
  readonly processes: readonly AffectedItem[];
  readonly entities: readonly AffectedItem[];
  readonly rules: readonly AffectedItem[];
  readonly stateMachines: readonly AffectedItem[];
  readonly scenarios: readonly AffectedItem[];
  readonly problems: readonly ImpactProblem[];
  readonly validation: { readonly errors: number; readonly warnings: number; readonly newErrors: number };
}

const REFERENCE_CODES = /^(E-REF-|E-DEP-|E-BINDING-|E-TRANSITION-UNKNOWN|E-CATALOG-|E-MANIFEST|W-CALLED-ELEMENT|W-CALL-UNBOUND)/;
const CONTRACT_CODES = /^E-CONTRACT-/;

function problemKind(code: string): ImpactProblem['kind'] {
  if (CONTRACT_CODES.test(code)) return 'incompatible-contract';
  if (/^(E-CATALOG-|E-MANIFEST)/.test(code)) return 'load';
  if (REFERENCE_CODES.test(code)) return 'broken-reference';
  return 'other';
}

function issueKey(i: Issue): string {
  return `${i.code}|${JSON.stringify(i.location)}|${i.message}`;
}

interface Reach {
  distance: number;
  reason: ImpactReason;
  /** Ids from the changed object to this one; data steps are marked `(records)`. */
  via: string[];
  /** For entities: their definition is affected (not just their records). */
  schema: boolean;
}

/** Kinds whose behaviour depends on data at run time (an entity's definition or a machine's do not). */
const DATA_USERS = new Set(['rule', 'process-binding', 'process', 'scenario']);

/**
 * Impact of going from `base` to `head`, given their diff. Removed objects are judged on the base
 * graph, added ones on the head graph; edges of both count.
 *
 * Two passes, breadth first so each object gets its shortest explanation: (1) the reverse closure
 * over references (whoever uses a changed object, and so on); (2) from the entities whose records
 * the affected processes write, the closure over data readers (rules, bindings, their processes
 * and scenarios). Objects found in pass 2 are always indirect, reason `data`.
 */
export function analyzeImpact(base: BusinessModel, head: BusinessModel, diff: ModelDiff): ImpactReport {
  const graph = unionGraph(buildGraph(base), buildGraph(head));
  const users = new Map<string, Edge[]>();
  const writes = new Map<string, Edge[]>();
  for (const e of graph.edges) {
    if (e.kind === 'reference') users.set(e.to, [...(users.get(e.to) ?? []), e]);
    else writes.set(e.from, [...(writes.get(e.from) ?? []), e]);
  }
  const reach = new Map<string, Reach>();
  const changeOf = new Map<string, ModelDiff['changes'][number]>();
  const idOf = (key: string): string => graph.nodes.get(key)?.id ?? key.replace(/^[a-z]+:/, '');
  let queue: string[] = [];
  for (const c of diff.changes) {
    if (!c.key.startsWith('catalog:') && !c.key.startsWith('process:')) continue;
    changeOf.set(c.key, c);
    reach.set(c.key, { distance: 0, reason: 'changed', via: [c.id], schema: true });
    queue.push(c.key);
  }
  // Pass 1: references.
  while (queue.length > 0) {
    const key = queue.shift()!;
    const r = reach.get(key)!;
    for (const e of users.get(key) ?? []) {
      if (reach.has(e.from)) continue;
      reach.set(e.from, { distance: r.distance + 1, reason: 'reference', via: [...r.via, idOf(e.from)], schema: true });
      queue.push(e.from);
    }
  }
  // Pass 2: data written by affected processes and bindings.
  queue = [];
  const fromWrites = (key: string, r: Reach): void => {
    for (const e of writes.get(key) ?? []) {
      if (reach.has(e.to)) continue;
      reach.set(e.to, { distance: r.distance + 1, reason: 'data', via: [...r.via, `${idOf(e.to)} (records)`], schema: false });
      queue.push(e.to);
    }
  };
  for (const [key, r] of [...reach]) fromWrites(key, r);
  while (queue.length > 0) {
    const key = queue.shift()!;
    const r = reach.get(key)!;
    for (const e of users.get(key) ?? []) {
      if (reach.has(e.from) || !DATA_USERS.has(graph.nodes.get(e.from)?.kind ?? '')) continue;
      reach.set(e.from, { distance: r.distance + 1, reason: 'data', via: [...r.via, idOf(e.from)], schema: true });
      queue.push(e.from);
    }
    fromWrites(key, r);
  }
  const describe = (key: string, r: Reach): string => {
    if (r.reason === 'changed') return `${changeOf.get(key)?.change ?? 'changed'} in this change`;
    const chain = r.via.slice(0, -1).join(' → ');
    if (graph.nodes.get(key)?.kind === 'entity' && !r.schema) return `its records may change: written through ${chain}`;
    if (r.reason === 'data') return `reads records affected through ${chain}`;
    return `uses ${chain}`;
  };
  const items: AffectedItem[] = [];
  for (const [key, r] of reach) {
    const n: NodeInfo | undefined = graph.nodes.get(key);
    const c = changeOf.get(key);
    const id = n?.id ?? c?.id ?? key;
    items.push({
      key,
      kind: n?.kind ?? c?.kind ?? 'unknown',
      id,
      name: n?.name ?? c?.name ?? id,
      ...(n?.module === undefined ? (c?.module === undefined ? {} : { module: c.module }) : { module: n.module }),
      reason: r.reason,
      ...(c === undefined ? {} : { change: c.change }),
      direct: r.distance <= 1 && r.reason !== 'data',
      distance: r.distance,
      via: r.via,
      explanation: describe(key, r),
    });
  }
  items.sort((a, b) => a.distance - b.distance || comparePaths(a.kind, b.kind) || comparePaths(a.id, b.id));
  const changed = items.filter((i) => i.reason === 'changed');
  const affected = items.filter((i) => i.reason !== 'changed');

  const modules = new Map<string, { direct: boolean; processes: Set<string>; objects: Set<string> }>();
  for (const i of items) {
    const mod = i.kind === 'module' ? i.id : i.module;
    if (mod === undefined) continue;
    const m = modules.get(mod) ?? { direct: false, processes: new Set<string>(), objects: new Set<string>() };
    if (i.direct) m.direct = true;
    if (i.kind === 'process') m.processes.add(i.id);
    else if (i.kind !== 'module') m.objects.add(i.id);
    modules.set(mod, m);
  }
  const moduleName = (id: string): string => head.catalog.modules.get(id)?.name ?? base.catalog.modules.get(id)?.name ?? id;

  const before = validateProject(base, { explore: false });
  const after = validateProject(head, { explore: false });
  const old = new Set(before.issues.map(issueKey));
  const problems: ImpactProblem[] = after.issues
    .filter((i) => i.severity !== 'info')
    .map((issue) => ({ kind: problemKind(issue.code), issue, new: !old.has(issueKey(issue)) }));

  const ofKind = (kind: string): AffectedItem[] => items.filter((i) => i.kind === kind);
  return {
    changed,
    affected,
    modules: [...modules.entries()]
      .sort((a, b) => comparePaths(a[0], b[0]))
      .map(([id, m]) => ({ id, name: moduleName(id), direct: m.direct, processes: [...m.processes].sort(comparePaths), objects: [...m.objects].sort(comparePaths) })),
    processes: ofKind('process'),
    entities: ofKind('entity'),
    rules: ofKind('rule'),
    stateMachines: ofKind('state-machine'),
    scenarios: ofKind('scenario'),
    problems,
    validation: { errors: after.errors, warnings: after.warnings, newErrors: problems.filter((p) => p.new && p.issue.severity === 'error').length },
  };
}
