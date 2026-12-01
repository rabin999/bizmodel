/**
 * The reference graph of a model, over stable ids (ADR-0006). Nodes are unit keys
 * (`catalog:<id>`, `process:<id>`); an edge `from → to` means "`from` uses `to`": when `to`
 * changes, `from` may behave differently.
 *
 * Two kinds of edges:
 * - `reference`: a direct use by id (a rule's `@rule-x`/`@entity-x`, a binding's actions and flow
 *   conditions, a machine's entity and guards, a call activity's called process, a scenario's
 *   process and initial records). A changed target affects every user.
 * - `writes`: a process writes records of an entity (create, update, delete, a transition). This
 *   is not a use but a data flow: when the process is affected, the entity's *records* may differ,
 *   so the rules and bindings that read that entity are affected too (`data` in the impact report),
 *   while the entity's definition, its machine and the scenarios that only load records are not.
 */
import type { BusinessModel } from '@bizmodel/exec';
import { expressionRefs, parseExpression, type Action, type ModelObject } from '@bizmodel/model';

export type EdgeKind = 'reference' | 'writes';

export interface Edge {
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
  /** Where the use is, in words (`elements.authorize.call`, `expression`, …). */
  readonly at: string;
}

export interface NodeInfo {
  readonly key: string;
  readonly kind: string;
  readonly id: string;
  readonly name: string;
  readonly module?: string;
}

export interface ReferenceGraph {
  readonly nodes: ReadonlyMap<string, NodeInfo>;
  readonly edges: readonly Edge[];
}

function exprIds(src: string | undefined): string[] {
  if (src === undefined) return [];
  try {
    return [...expressionRefs(parseExpression(src)).ids];
  } catch {
    return []; // a broken expression is a validation error, reported by validateProject
  }
}

function cat(id: string): string {
  return `catalog:${id}`;
}

function actionRefs(model: BusinessModel, a: Action, add: (to: string, kind: EdgeKind, at: string) => void, at: string): void {
  switch (a.kind) {
    case 'create':
      add(cat(a.entity), 'reference', at);
      add(cat(a.entity), 'writes', at);
      for (const e of Object.values(a.values)) for (const id of exprIds(e)) add(cat(id), 'reference', at);
      return;
    case 'update':
      add(cat(a.entity), 'reference', at);
      add(cat(a.entity), 'writes', at);
      for (const e of [a.id, ...Object.values(a.values)]) for (const id of exprIds(e)) add(cat(id), 'reference', at);
      return;
    case 'delete':
      add(cat(a.entity), 'reference', at);
      add(cat(a.entity), 'writes', at);
      for (const id of exprIds(a.id)) add(cat(id), 'reference', at);
      return;
    case 'read':
      add(cat(a.entity), 'reference', at);
      for (const id of exprIds(a.id)) add(cat(id), 'reference', at);
      return;
    case 'transition': {
      add(cat(a.machine), 'reference', at);
      const m = model.catalog.machines.get(a.machine);
      if (m !== undefined) add(cat(m.entity), 'writes', at);
      for (const id of exprIds(a.id)) add(cat(id), 'reference', at);
      return;
    }
    case 'calculate':
      if (a.rule !== undefined) add(cat(a.rule), 'reference', at);
      for (const id of exprIds(a.expression)) add(cat(id), 'reference', at);
      return;
    case 'validate':
      add(cat(a.rule), 'reference', at);
      return;
    case 'externalCall':
      for (const e of Object.values(a.request)) for (const id of exprIds(e)) add(cat(id), 'reference', at);
      return;
    case 'humanInput':
    case 'fail':
      return;
  }
}

function objectEdges(model: BusinessModel, o: ModelObject, add: (to: string, kind: EdgeKind, at: string) => void): void {
  switch (o.type) {
    case 'module':
      return; // ownership, not use: a module is affected when one of its objects is
    case 'entity':
      for (const f of o.fields) if (f.reference !== undefined) add(cat(f.reference.entity), 'reference', `fields.${f.key}.reference`);
      for (const r of o.validations) add(cat(r), 'reference', 'validations');
      return;
    case 'state-machine':
      add(cat(o.entity), 'reference', 'entity');
      for (const t of o.transitions) {
        if (t.guard !== undefined) add(cat(t.guard), 'reference', `transitions.${t.id}.guard`);
        for (const s of t.actions) for (const id of exprIds(s.value)) add(cat(id), 'reference', `transitions.${t.id}.actions`);
      }
      return;
    case 'rule':
      if (o.entity !== undefined) add(cat(o.entity), 'reference', 'entity');
      for (const id of exprIds(o.expression)) add(cat(id), 'reference', 'expression');
      return;
    case 'process-binding':
      add(`process:${o.process}`, 'reference', 'process');
      for (const [el, b] of Object.entries(o.elements)) {
        b.actions.forEach((a, i) => actionRefs(model, a, add, `elements.${el}.actions[${i}]`));
        if (b.call !== undefined) {
          add(`process:${b.call.process}`, 'reference', `elements.${el}.call`);
          for (const e of [...Object.values(b.call.inputs), ...Object.values(b.call.outputs)]) for (const id of exprIds(e)) add(cat(id), 'reference', `elements.${el}.call`);
        }
      }
      for (const [flow, f] of Object.entries(o.flows)) add(cat(f.condition), 'reference', `flows.${flow}.condition`);
      return;
    case 'scenario':
      add(`process:${o.process}`, 'reference', 'process');
      for (const entity of Object.keys(o.initialStore)) add(cat(entity), 'reference', `initialStore.${entity}`);
      return;
  }
}

/** Builds the graph of one model. */
export function buildGraph(model: BusinessModel): ReferenceGraph {
  const nodes = new Map<string, NodeInfo>();
  const edges: Edge[] = [];
  const seen = new Set<string>();
  const push = (from: string) => (to: string, kind: EdgeKind, at: string): void => {
    const k = `${from}|${to}|${kind}|${at}`;
    if (seen.has(k) || from === to) return;
    seen.add(k);
    edges.push({ from, to, kind, at });
  };
  for (const o of model.catalog.objects()) {
    nodes.set(cat(o.id), { key: cat(o.id), kind: o.type, id: o.id, name: o.name, ...(o.type === 'module' ? {} : { module: o.module }) });
    objectEdges(model, o, push(cat(o.id)));
  }
  const byBpmnId = new Map<string, string[]>();
  for (const p of model.processes.values()) byBpmnId.set(p.bpmnProcessId, [...(byBpmnId.get(p.bpmnProcessId) ?? []), p.id]);
  for (const p of model.processes.values()) {
    const binding = model.catalog.bindingOf(p.id);
    const key = `process:${p.id}`;
    nodes.set(key, { key, kind: 'process', id: p.id, name: p.name, ...(binding === undefined ? {} : { module: binding.module }) });
    const add = push(key);
    // A process behaves as its binding says, so it uses its binding (and through it, everything
    // the binding uses); its binding's writes are its writes.
    for (const b of model.catalog.bindings.values()) {
      if (b.process !== p.id) continue;
      add(cat(b.id), 'reference', 'binding');
    }
    for (const [el, called] of p.calledElements) {
      for (const target of byBpmnId.get(called) ?? []) add(`process:${target}`, 'reference', `${el} (call activity)`);
    }
  }
  // Writes belong to the process too: a binding's write edges are copied onto its process.
  for (const e of [...edges]) {
    if (e.kind !== 'writes' || !e.from.startsWith('catalog:')) continue;
    const b = model.catalog.bindings.get(e.from.slice('catalog:'.length));
    if (b !== undefined) push(`process:${b.process}`)(e.to, 'writes', e.at);
  }
  return { nodes, edges };
}

/** Merges graphs (a change is judged on both the old and the new model). */
export function unionGraph(...graphs: ReferenceGraph[]): ReferenceGraph {
  const nodes = new Map<string, NodeInfo>();
  const edges: Edge[] = [];
  const seen = new Set<string>();
  // Later graphs win for node labels: pass the newer model last.
  for (const g of graphs) for (const [k, n] of g.nodes) nodes.set(k, n);
  for (const g of graphs) {
    for (const e of g.edges) {
      const k = `${e.from}|${e.to}|${e.kind}|${e.at}`;
      if (seen.has(k)) continue;
      seen.add(k);
      edges.push(e);
    }
  }
  return { nodes, edges };
}
