/**
 * The one diagram of the workspace: React Flow (MIT) over a `GraphSpec`, laid out by dagre.
 * Process flows, entity relationships, state machines and module dependencies all use it, in the
 * business and the technical view alike: the view kind only changes how much each node shows.
 *
 * The look: a dotted canvas; a top-to-bottom flow with lanes is drawn as swimlanes (a coloured
 * header and a thin line per lane: the BPMN lane, or the module that owns the step); steps are
 * white rounded cards with a short bar in their lane's colour; decisions are small diamonds with
 * their conditions as chips on the edges; start and end are small pills; a call activity carries
 * an “opens process” badge; simulated outside calls and human input have a corner mark; default
 * and failure paths are dashed. Simulation highlights the active card and animates the edge taken.
 *
 * React Flow's attribution is hidden (`proOptions.hideAttribution`, allowed by its MIT licence);
 * React Flow is credited in THIRD_PARTY_LICENSES.md and on the welcome screen.
 */
import { useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useStrings } from '../../i18n';
import { useViewKind, type ViewKind } from '../common';
import { Icon } from '../Icon';
import type { GraphNode, GraphSpec } from './build';
import { layoutWithLanes, type PlacedLane } from './layout';

export interface GraphHighlight {
  readonly current?: string | null | undefined;
  readonly visited?: readonly string[] | undefined;
  readonly failed?: string | null | undefined;
}

interface Props {
  readonly spec: GraphSpec;
  readonly label: string;
  readonly highlight?: GraphHighlight | undefined;
  readonly selectedId?: string | null | undefined;
  readonly onSelect?: (selection: { kind: 'node' | 'edge'; id: string } | null) => void;
  /** A call activity's card was opened: the BPMN process id it calls. */
  readonly onOpenCall?: ((processId: string) => void) | undefined;
}

type NodeData = {
  node: GraphNode;
  kind: ViewKind;
  state: 'current' | 'visited' | 'failed' | 'idle';
  horizontal: boolean;
  openLabel: string;
  lane: number | null;
  badgeLabels: Record<string, string>;
  onOpenCall?: ((processId: string) => void) | undefined;
} & Record<string, unknown>;

type LaneData = { lane: PlacedLane } & Record<string, unknown>;

const PALETTE = 6;

function FlowNode({ data, selected }: NodeProps<Node<NodeData>>): React.JSX.Element {
  const { node, kind, state, horizontal, openLabel, onOpenCall, lane, badgeLabels } = data;
  const target = horizontal ? Position.Left : Position.Top;
  const source = horizontal ? Position.Right : Position.Bottom;
  const pill = node.kind === 'start' || node.kind === 'end';
  const small = node.kind === 'event' || node.kind === 'decision' || node.kind === 'parallel';
  return (
    <div className="ws-node" data-kind={node.kind} data-state={state} data-dir={horizontal ? 'LR' : 'TB'} data-selected={selected ? 'true' : undefined}
      data-lane={lane === null ? undefined : String(lane % PALETTE)} title={kind === 'technical' ? `${node.label} · ${node.id}` : node.label}>
      <Handle type="target" position={target} className="ws-handle" isConnectable={false} />
      {small && (
        <>
          <span className="ws-node-shape" aria-hidden="true">{node.kind === 'parallel' ? '+' : null}</span>
          <span className="ws-node-outside">
            <span className="ws-node-label">{node.label}</span>
            {kind === 'technical' && <code className="ws-node-meta">{node.id}</code>}
          </span>
        </>
      )}
      {pill && (
        <div className="ws-node-pill">
          <span className="ws-node-dot" aria-hidden="true" />
          <span className="ws-node-label">{node.label}</span>
        </div>
      )}
      {!small && !pill && (
        <div className="ws-node-body">
          <span className="ws-node-label">{node.label}</span>
          {(node.tags ?? []).length > 0 && (
            <span className="ws-node-tags">{node.tags!.map((t) => <span key={t} className="ws-tag">{t}</span>)}</span>
          )}
          {(node.lines ?? []).length > 0 && (
            <ul className="ws-node-lines">{node.lines!.slice(0, 8).map((l) => <li key={l}>{l}</li>)}</ul>
          )}
          {kind === 'technical' && (
            <code className="ws-node-meta">{node.meta !== undefined && node.meta !== node.id ? `${node.meta} · ${node.id}` : node.id}</code>
          )}
          {(node.badges ?? []).length > 0 && (
            <span className="ws-node-badges">
              {node.badges!.map((b) => (
                <span key={b} className="ws-node-badge" data-badge={b} title={badgeLabels[b]} aria-label={badgeLabels[b]} role="img">
                  <Icon name={b === 'external' ? 'external' : 'user'} size={12} />
                </span>
              ))}
            </span>
          )}
          {node.kind === 'call' && node.calls !== undefined && onOpenCall !== undefined && (
            <button type="button" className="ws-node-open nodrag" onClick={(e) => { e.stopPropagation(); onOpenCall(node.calls!); }}>
              <Icon name="external" size={12} />{openLabel}
            </button>
          )}
        </div>
      )}
      <Handle type="source" position={source} className="ws-handle" isConnectable={false} />
    </div>
  );
}

function LaneNode({ data }: NodeProps<Node<LaneData>>): React.JSX.Element {
  const { lane } = data;
  return (
    <div className="ws-lane" data-lane={String(lane.index % PALETTE)} style={{ width: lane.width, height: lane.bottom - lane.top }}>
      <div className="ws-lane-head"><span className="ws-lane-bar" aria-hidden="true" /><span className="ws-lane-label">{lane.label}</span></div>
      <div className="ws-lane-line" aria-hidden="true" />
    </div>
  );
}

type EdgeData = { dashed?: boolean; chip?: boolean } & Record<string, unknown>;

/** A smooth-step edge whose label is a small chip (a decision's condition). */
function ChipEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, markerEnd, style, data }: EdgeProps<Edge<EdgeData>>): React.JSX.Element {
  const [path, lx, ly] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10 });
  return (
    <>
      <BaseEdge id={id} path={path} {...(markerEnd === undefined ? {} : { markerEnd })} style={{ ...style, ...(data?.dashed === true ? { strokeDasharray: '5 4' } : {}) }} />
      {label !== undefined && label !== null && label !== '' && (
        <EdgeLabelRenderer>
          <div className="ws-edge-chip nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}>{label}</div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const NODE_TYPES = { ws: FlowNode, lane: LaneNode };
const EDGE_TYPES = { ws: ChipEdge };

export function Graph(props: Props): React.JSX.Element {
  // A new shape (a step added or removed, another process) mounts a fresh canvas, so it fits again.
  const shape = `${props.spec.nodes.map((n) => n.id).join(',')}|${props.spec.edges.map((e) => e.id).join(',')}`;
  return <ReactFlowProvider key={shape}><GraphInner {...props} /></ReactFlowProvider>;
}

function GraphInner({ spec, label, highlight, selectedId, onSelect, onOpenCall }: Props): React.JSX.Element {
  const S = useStrings();
  const kind = useViewKind();
  const layout = useMemo(() => layoutWithLanes(spec), [spec]);
  const visited = useMemo(() => highlight?.visited ?? [], [highlight?.visited]);
  const current = highlight?.current ?? null;
  const failed = highlight?.failed ?? null;
  const horizontal = spec.direction === 'LR';
  const laneIndex = useMemo(() => new Map(layout.lanes.map((l) => [l.id, l.index])), [layout]);
  const badgeLabels = useMemo(() => ({ external: S.ws.sim.external, human: S.ws.sim.human }), [S]);

  const nodes = useMemo((): Node[] => {
    const seen = new Set(visited);
    const lanes: Node<LaneData>[] = layout.lanes.map((l) => ({
      id: `lane:${l.id}`,
      type: 'lane',
      position: { x: l.x, y: l.top },
      width: l.width,
      height: l.bottom - l.top,
      selectable: false,
      draggable: false,
      connectable: false,
      focusable: false,
      zIndex: -1,
      className: 'ws-lane-node',
      data: { lane: l },
    }));
    const cards: Node<NodeData>[] = spec.nodes.map((n) => {
      const p = layout.nodes.get(n.id)!;
      const state = n.id === failed ? 'failed' : n.id === current ? 'current' : seen.has(n.id) ? 'visited' : 'idle';
      const lane = layout.lanes.length === 0 ? null : laneIndex.get(n.lane ?? layout.lanes[0]!.id) ?? 0;
      return {
        id: n.id,
        type: 'ws',
        position: { x: p.x, y: p.y },
        width: p.width,
        height: p.height,
        selected: n.id === selectedId,
        draggable: false,
        connectable: false,
        ariaLabel: n.label,
        data: { node: n, kind, state, horizontal, openLabel: S.ws.flow.openCalled, onOpenCall, lane, badgeLabels },
      };
    });
    return [...lanes, ...cards];
  }, [spec, layout, laneIndex, visited, current, failed, selectedId, kind, horizontal, S, onOpenCall, badgeLabels]);

  const edges = useMemo((): Edge<EdgeData>[] => {
    // The flow from one visited element to the next is part of the active path; the one that
    // ends at the current element is the one being taken, and it is animated.
    const taken = new Set<string>();
    let moving: string | null = null;
    for (let i = 1; i < visited.length; i++) {
      for (const e of spec.edges) {
        if (e.source === visited[i - 1] && e.target === visited[i]) {
          taken.add(e.id);
          if (i === visited.length - 1) moving = e.id;
        }
      }
    }
    return spec.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      type: 'ws',
      // Edge ids are technical detail of the details card, not of the canvas: labels stay readable.
      ...(e.label !== undefined && e.label !== '' ? { label: e.label } : {}),
      animated: e.id === moving,
      selected: e.id === selectedId,
      ...(taken.has(e.id) ? { className: 'ws-edge-taken' } : {}),
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
      data: { dashed: e.dashed === true },
    }));
  }, [spec, visited, selectedId]);

  return (
    <div className="ws-graph" role="group" aria-label={label} data-lanes={layout.lanes.length > 0 ? 'true' : undefined}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.08, minZoom: 0.3, maxZoom: 1.1 }}
        minZoom={0.15}
        maxZoom={2}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable
        nodesFocusable
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => { if (n.type !== 'lane') onSelect?.({ kind: 'node', id: n.id }); }}
        onEdgeClick={(_, e) => onSelect?.({ kind: 'edge', id: e.id })}
        onPaneClick={() => onSelect?.(null)}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
    </div>
  );
}
