/**
 * Diff of two models by stable id (ADR-0006). Objects are matched by id, never by name or path,
 * so a rename (new name, or a process moved to a new slug) is reported as a rename of the same
 * object, not as one object removed and another added. Inside a process, BPMN elements and
 * sequence flows are matched by their element id.
 */
import type { BusinessModel, ProcessInfo } from '@bizmodel/exec';
import { comparePaths, type ModelFiles } from './canonical.js';
import { changedFields, sameUnit, splitUnits, type Unit, type UnitKind } from './units.js';

export type ChangeKind = 'added' | 'removed' | 'modified';

export interface ElementChange {
  readonly id: string;
  readonly kind: 'node' | 'flow';
  readonly change: ChangeKind;
  readonly name: string;
  readonly previousName?: string;
  readonly renamed: boolean;
  /** What changed: `name`, `type`, `incoming`, `outgoing`, `from`, `to`, `default`, `calledElement`. */
  readonly fields: readonly string[];
}

export interface ModelChange {
  /** Unit key: `catalog:<id>`, `process:<id>`, `manifest` or `file:<path>`. */
  readonly key: string;
  readonly kind: UnitKind;
  readonly id: string;
  readonly change: ChangeKind;
  /** The name now (the old one for a removed object). */
  readonly name: string;
  readonly previousName?: string;
  /** Same id, different name. */
  readonly renamed: boolean;
  readonly module?: string;
  /** Changed top-level members (catalog objects, manifest entries); `bpmn` when the BPMN changed. */
  readonly fields: readonly string[];
  /** Element-level changes of a process's BPMN (by element id). */
  readonly elements?: readonly ElementChange[];
  /** The BPMN changed only in its diagram (layout), not in any element or flow. */
  readonly layoutOnly?: boolean;
}

export interface ModelDiff {
  readonly changes: readonly ModelChange[];
  readonly summary: { readonly added: number; readonly removed: number; readonly modified: number; readonly renamed: number };
}

function ir(model: BusinessModel | undefined, id: string): ProcessInfo | undefined {
  return model?.processes.get(id);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Element changes between two parsed processes, by element id. */
export function diffElements(before: ProcessInfo, after: ProcessInfo): ElementChange[] {
  const out: ElementChange[] = [];
  const nodeIds = new Set([...Object.keys(before.graph.nodes), ...Object.keys(after.graph.nodes)]);
  for (const id of [...nodeIds].sort(comparePaths)) {
    const a = before.graph.nodes[id];
    const b = after.graph.nodes[id];
    if (a === undefined && b !== undefined) out.push({ id, kind: 'node', change: 'added', name: b.name, renamed: false, fields: [] });
    else if (a !== undefined && b === undefined) out.push({ id, kind: 'node', change: 'removed', name: a.name, renamed: false, fields: [] });
    else if (a !== undefined && b !== undefined) {
      const fields: string[] = [];
      if (a.name !== b.name) fields.push('name');
      if (a.type !== b.type || before.types[id] !== after.types[id]) fields.push('type');
      if (!same(a.incoming, b.incoming)) fields.push('incoming');
      if (!same(a.outgoing, b.outgoing)) fields.push('outgoing');
      if (before.calledElements.get(id) !== after.calledElements.get(id)) fields.push('calledElement');
      const rest = (n: typeof a): unknown => ({ lane: n.lane, sub: n.subprocessId, att: n.attachedTo, int: n.interrupting, loop: n.loop, mi: n.multiInstance, timer: n.timerDefinition, msg: n.messageName, handler: n.handler, comp: n.forCompensation, ref: n.activityRef });
      if (!same(rest(a), rest(b))) fields.push('properties');
      if (fields.length > 0) {
        out.push({ id, kind: 'node', change: 'modified', name: b.name, ...(a.name !== b.name ? { previousName: a.name } : {}), renamed: a.name !== b.name, fields });
      }
    }
  }
  const flowIds = new Set([...Object.keys(before.graph.flows), ...Object.keys(after.graph.flows)]);
  for (const id of [...flowIds].sort(comparePaths)) {
    const a = before.graph.flows[id];
    const b = after.graph.flows[id];
    if (a === undefined && b !== undefined) out.push({ id, kind: 'flow', change: 'added', name: b.name, renamed: false, fields: [] });
    else if (a !== undefined && b === undefined) out.push({ id, kind: 'flow', change: 'removed', name: a.name, renamed: false, fields: [] });
    else if (a !== undefined && b !== undefined) {
      const fields: string[] = [];
      if (a.name !== b.name) fields.push('name');
      if (a.from !== b.from) fields.push('from');
      if (a.to !== b.to) fields.push('to');
      if (a.isDefault !== b.isDefault) fields.push('default');
      if (fields.length > 0) {
        out.push({ id, kind: 'flow', change: 'modified', name: b.name, ...(a.name !== b.name ? { previousName: a.name } : {}), renamed: a.name !== b.name, fields });
      }
    }
  }
  return out;
}

function modifiedChange(key: string, a: Unit, b: Unit, before: BusinessModel | undefined, after: BusinessModel | undefined): ModelChange {
  // An unreadable file has no name: that is not a rename.
  const renamed = a.json !== undefined && b.json !== undefined && a.name !== b.name;
  const base = {
    key,
    kind: b.kind,
    id: b.id,
    change: 'modified' as const,
    name: b.json === undefined ? a.name : b.name,
    ...(renamed ? { previousName: a.name } : {}),
    renamed,
    ...(b.module === undefined ? {} : { module: b.module }),
  };
  if (b.kind === 'process') {
    const fields = changedFields(a.json, b.json);
    const bpmnChanged = !sameUnit({ ...a, json: null }, { ...b, json: null });
    const pa = ir(before, a.id);
    const pb = ir(after, b.id);
    let elements: ElementChange[] | undefined;
    if (bpmnChanged) {
      fields.push('bpmn');
      if (pa !== undefined && pb !== undefined) elements = diffElements(pa, pb);
    }
    return {
      ...base,
      fields: fields.sort(comparePaths),
      ...(elements === undefined ? {} : { elements }),
      ...(elements !== undefined && elements.length === 0 && bpmnChanged ? { layoutOnly: true } : {}),
    };
  }
  if (b.kind === 'file') return { ...base, fields: ['content'] };
  const fields = a.json === undefined || b.json === undefined ? ['content'] : changedFields(a.json, b.json);
  return { ...base, fields: fields.length === 0 ? ['formatting'] : fields };
}

/**
 * Compares `before` with `after`. The models (from `loadBusinessProject`) are optional and only
 * used for element-level BPMN changes.
 */
export function diffModels(before: ModelFiles, after: ModelFiles, models: { before?: BusinessModel; after?: BusinessModel } = {}): ModelDiff {
  const a = splitUnits(before).units;
  const b = splitUnits(after).units;
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort(comparePaths);
  const changes: ModelChange[] = [];
  for (const key of keys) {
    const x = a.get(key);
    const y = b.get(key);
    if (x === undefined && y !== undefined) {
      changes.push({ key, kind: y.kind, id: y.id, change: 'added', name: y.name, renamed: false, ...(y.module === undefined ? {} : { module: y.module }), fields: [] });
    } else if (x !== undefined && y === undefined) {
      changes.push({ key, kind: x.kind, id: x.id, change: 'removed', name: x.name, renamed: false, ...(x.module === undefined ? {} : { module: x.module }), fields: [] });
    } else if (x !== undefined && y !== undefined && !sameUnit(x, y)) {
      changes.push(modifiedChange(key, x, y, models.before, models.after));
    }
  }
  return {
    changes,
    summary: {
      added: changes.filter((c) => c.change === 'added').length,
      removed: changes.filter((c) => c.change === 'removed').length,
      modified: changes.filter((c) => c.change === 'modified').length,
      renamed: changes.filter((c) => c.renamed).length,
    },
  };
}
