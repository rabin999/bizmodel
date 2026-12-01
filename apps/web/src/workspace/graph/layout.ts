/**
 * Positions for a `GraphSpec` with dagre (MIT): left-to-right or top-to-bottom layers. A
 * top-to-bottom flow with lanes is then laid out as swimlanes: one column per lane (actor: a BPMN
 * lane, or the module that owns the step), dagre's rows kept, steps of a row side by side inside
 * their lane.
 */
import dagre from '@dagrejs/dagre';
import type { GraphNode, GraphSpec } from './build';

export interface Placed {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PlacedLane {
  readonly id: string;
  readonly label: string;
  /** Position in the lane palette. */
  readonly index: number;
  readonly x: number;
  readonly width: number;
  readonly top: number;
  readonly bottom: number;
}

/** The box each node kind is drawn in; the layout and the node components use the same sizes. */
export function nodeSize(node: GraphNode): { width: number; height: number } {
  switch (node.kind) {
    case 'start':
    case 'end':
      return { width: 112, height: 30 };
    case 'event':
      return { width: 32, height: 32 };
    case 'decision':
    case 'parallel':
      return { width: 32, height: 32 };
    case 'entity':
      return { width: 232, height: 50 + 22 * Math.min(node.lines?.length ?? 0, 8) };
    case 'state':
      return { width: 148, height: node.tags !== undefined && node.tags.length > 0 ? 58 : 42 };
    case 'module':
      return { width: 188, height: 50 };
    case 'call':
      return { width: 196, height: 68 };
    default:
      return { width: 184, height: 58 };
  }
}

const LANE_GAP = 40;
const LANE_MIN = 220;
const ROW_GAP = 20;
const HEADER = 44;

export function layoutGraph(spec: GraphSpec): ReadonlyMap<string, Placed> {
  return layoutWithLanes(spec).nodes;
}

export function layoutWithLanes(spec: GraphSpec): { nodes: ReadonlyMap<string, Placed>; lanes: readonly PlacedLane[] } {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: spec.direction, nodesep: 32, ranksep: 56, marginx: 24, marginy: 24 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of spec.nodes) g.setNode(n.id, nodeSize(n));
  const known = new Set(spec.nodes.map((n) => n.id));
  for (const e of spec.edges) {
    if (known.has(e.source) && known.has(e.target)) {
      g.setEdge(e.source, e.target, e.label === undefined ? {} : { label: e.label, width: Math.min(160, 7 * e.label.length), height: 20 }, e.id);
    }
  }
  dagre.layout(g);
  const placed = new Map<string, Placed>();
  for (const n of spec.nodes) {
    const p = g.node(n.id) as unknown as { x: number; y: number } | undefined;
    const size = nodeSize(n);
    // dagre gives centres; React Flow wants the top-left corner.
    placed.set(n.id, { x: (p?.x ?? 0) - size.width / 2, y: (p?.y ?? 0) - size.height / 2, ...size });
  }
  const lanes = spec.lanes ?? [];
  if (spec.direction !== 'TB' || lanes.length === 0 || spec.nodes.length === 0) return { nodes: placed, lanes: [] };

  // Rows: nodes whose centres dagre put on the same height.
  const laneOf = (n: GraphNode): string => (n.lane !== undefined && lanes.some((l) => l.id === n.lane) ? n.lane : lanes[0]!.id);
  const centre = (n: GraphNode): number => { const p = placed.get(n.id)!; return Math.round(p.y + p.height / 2); };
  const groups = new Map<string, GraphNode[]>();
  for (const n of spec.nodes) {
    const key = `${laneOf(n)}|${centre(n)}`;
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const widthOf = (list: readonly GraphNode[]): number => list.reduce((w, n) => w + nodeSize(n).width, 0) + ROW_GAP * (list.length - 1);
  const laneWidth = new Map<string, number>(lanes.map((l) => [l.id, LANE_MIN]));
  for (const [key, list] of groups) {
    const lane = key.split('|')[0]!;
    laneWidth.set(lane, Math.max(laneWidth.get(lane)!, widthOf(list) + 32));
  }
  const top = Math.min(...[...placed.values()].map((p) => p.y)) - HEADER;
  const bottom = Math.max(...[...placed.values()].map((p) => p.y + p.height)) + 24;
  const placedLanes: PlacedLane[] = [];
  let x = 24;
  lanes.forEach((l, index) => {
    const width = laneWidth.get(l.id)!;
    placedLanes.push({ id: l.id, label: l.label, index, x, width, top, bottom });
    x += width + LANE_GAP;
  });
  const out = new Map<string, Placed>();
  for (const [key, list] of groups) {
    const lane = placedLanes.find((l) => l.id === key.split('|')[0])!;
    const sorted = [...list].sort((a, b) => placed.get(a.id)!.x - placed.get(b.id)!.x);
    let cx = lane.x + (lane.width - widthOf(sorted)) / 2;
    for (const n of sorted) {
      const p = placed.get(n.id)!;
      out.set(n.id, { ...p, x: cx });
      cx += p.width + ROW_GAP;
    }
  }
  return { nodes: out, lanes: placedLanes };
}
