/**
 * Pure builders: the model → a small graph description (`GraphSpec`) that `Graph.tsx` draws with
 * React Flow. One builder per picture: a process's business flow (from the parsed BPMN IR, the
 * same IR the engine runs on, so the business and technical views never diverge), entity
 * relationships, a state machine, and module dependencies.
 */
import type { ProcessIR } from '@lila-modeler/engine';
import type { BusinessModel, StateMachine } from '../data';

export type GraphNodeKind = 'start' | 'end' | 'task' | 'decision' | 'parallel' | 'event' | 'call' | 'entity' | 'state' | 'module';

export interface GraphNode {
  readonly id: string;
  readonly kind: GraphNodeKind;
  readonly label: string;
  /** Extra lines under the label (entity fields, a state's tags). */
  readonly lines?: readonly string[];
  /** A call activity: the process it calls (BPMN process id), for navigation. */
  readonly calls?: string;
  readonly tags?: readonly string[];
  /** Technical detail: the BPMN element type (`bpmn:UserTask`), a field type… */
  readonly meta?: string;
}

export interface GraphEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly label?: string;
}

export interface GraphSpec {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly direction: 'LR' | 'TB';
}

const NODE_KIND: Readonly<Record<string, GraphNodeKind>> = {
  start: 'start',
  end: 'end',
  terminate: 'end',
  task: 'task',
  xor: 'decision',
  or: 'decision',
  eventGateway: 'decision',
  and: 'parallel',
  timer: 'event',
  throw: 'event',
  errorBoundary: 'event',
};

/** `<callActivity id calledElement>` pairs of a BPMN document. The IR flattens call activities into tasks. */
export function calledElements(xml: string): ReadonlyMap<string, string> {
  const calls = new Map<string, string>();
  for (const m of xml.matchAll(/<(?:\w+:)?callActivity\b([^>]*)>/g)) {
    const attrs = m[1] ?? '';
    const id = /\bid="([^"]+)"/.exec(attrs)?.[1];
    const called = /\bcalledElement="([^"]+)"/.exec(attrs)?.[1];
    if (id !== undefined) calls.set(id, called ?? '');
  }
  return calls;
}

/** `id → BPMN element type` (`bpmn:userTask`) of every element with an id in a BPMN document. */
export function elementTypes(xml: string): ReadonlyMap<string, string> {
  const types = new Map<string, string>();
  for (const m of xml.matchAll(/<(?:\w+:)?(\w+)\b([^>]*?)\/?>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[2] ?? '')?.[1];
    if (id !== undefined && !types.has(id)) types.set(id, `bpmn:${m[1]!}`);
  }
  return types;
}

/**
 * The business flow of a process. Node ids are the ORIGINAL BPMN ids (what a trace step names),
 * labels fall back to a plain kind word when an element has no name.
 */
export function flowGraph(ir: ProcessIR, xml: string, unnamed: (kind: GraphNodeKind) => string): GraphSpec {
  const original = (id: string): string => ir.source.originalIds[id] ?? id;
  const calls = calledElements(xml);
  const types = elementTypes(xml);
  const nodes: GraphNode[] = Object.entries(ir.nodes).map(([id, node]) => {
    const bpmnId = original(id);
    const call = calls.get(bpmnId);
    const kind: GraphNodeKind = call !== undefined ? 'call' : NODE_KIND[node.type] ?? 'task';
    const label = node.name.trim() === '' ? unnamed(kind) : node.name.trim();
    const meta = types.get(bpmnId) ?? node.type;
    return { id: bpmnId, kind, label, meta, ...(call !== undefined && call !== '' ? { calls: call } : {}) };
  });
  const edges: GraphEdge[] = Object.entries(ir.flows).map(([id, flow]) => ({
    id: original(id),
    source: original(flow.from),
    target: original(flow.to),
    ...(flow.name.trim() === '' ? {} : { label: flow.name.trim() }),
  }));
  // Top to bottom: a process reads like a list of steps, and fits a tall canvas and a phone.
  return { nodes, edges, direction: 'TB' };
}

export function entityGraph(model: BusinessModel, fieldLine: (name: string, type: string, required: boolean) => string): GraphSpec {
  const known = new Set(model.entities.map((e) => e.id));
  const nodes: GraphNode[] = model.entities.map((e) => ({
    id: e.id,
    kind: 'entity',
    label: e.name,
    meta: e.id,
    lines: e.fields.map((f) => fieldLine(f.name, f.type, f.required === true)),
  }));
  const edges: GraphEdge[] = model.entities.flatMap((e) => e.fields
    .filter((f) => f.references !== undefined && known.has(f.references))
    .map((f) => ({ id: `${e.id}:${f.id}`, source: e.id, target: f.references!, label: f.name })));
  return { nodes, edges, direction: 'LR' };
}

export function stateGraph(machine: StateMachine, initialTag: string, finalTag: string): GraphSpec {
  const known = new Set(machine.states.map((s) => s.id));
  const nodes: GraphNode[] = machine.states.map((s) => ({
    id: s.id,
    kind: 'state',
    label: s.name,
    meta: s.id,
    tags: [...(s.id === machine.initial ? [initialTag] : []), ...(s.final === true ? [finalTag] : [])],
  }));
  const edges: GraphEdge[] = machine.transitions
    .filter((t) => known.has(t.from) && known.has(t.to))
    .map((t) => ({ id: t.id, source: t.from, target: t.to, label: t.name }));
  return { nodes, edges, direction: 'LR' };
}

export function moduleGraph(model: BusinessModel): GraphSpec {
  const known = new Set(model.modules.map((m) => m.id));
  return {
    nodes: model.modules.map((m) => ({ id: m.id, kind: 'module', label: m.name, meta: m.id })),
    edges: model.modules.flatMap((m) => (m.dependsOn ?? [])
      .filter((d) => known.has(d))
      .map((d) => ({ id: `${m.id}->${d}`, source: m.id, target: d }))),
    direction: 'LR',
  };
}
