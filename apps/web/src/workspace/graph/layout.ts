/** Positions for a `GraphSpec` with dagre (MIT): left-to-right or top-to-bottom layers. */
import dagre from '@dagrejs/dagre';
import type { GraphNode, GraphSpec } from './build';

export interface Placed {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The box each node kind is drawn in; the layout and the node components use the same sizes. */
export function nodeSize(node: GraphNode): { width: number; height: number } {
  switch (node.kind) {
    case 'start':
    case 'end':
    case 'event':
      return { width: 36, height: 36 };
    case 'decision':
    case 'parallel':
      return { width: 44, height: 44 };
    case 'entity':
      return { width: 220, height: 44 + 22 * Math.min(node.lines?.length ?? 0, 8) };
    case 'state':
      return { width: 150, height: node.tags !== undefined && node.tags.length > 0 ? 60 : 44 };
    case 'module':
      return { width: 180, height: 52 };
    case 'call':
      // The label, the technical line and the "Open process" button.
      return { width: 180, height: 84 };
    default:
      return { width: 168, height: 60 };
  }
}

export function layoutGraph(spec: GraphSpec): ReadonlyMap<string, Placed> {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: spec.direction, nodesep: 28, ranksep: 52, marginx: 16, marginy: 16 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of spec.nodes) g.setNode(n.id, nodeSize(n));
  const known = new Set(spec.nodes.map((n) => n.id));
  for (const e of spec.edges) {
    if (known.has(e.source) && known.has(e.target)) {
      g.setEdge(e.source, e.target, e.label === undefined ? {} : { label: e.label, width: Math.min(160, 7 * e.label.length), height: 18 }, e.id);
    }
  }
  dagre.layout(g);
  const placed = new Map<string, Placed>();
  for (const n of spec.nodes) {
    const p = g.node(n.id) as unknown as { x: number; y: number; width: number; height: number } | undefined;
    const size = nodeSize(n);
    // dagre gives centres; React Flow wants the top-left corner.
    placed.set(n.id, { x: (p?.x ?? 0) - size.width / 2, y: (p?.y ?? 0) - size.height / 2, ...size });
  }
  return placed;
}
