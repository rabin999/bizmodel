/**
 * The one diagram of the workspace: React Flow (MIT) over a `GraphSpec`, laid out by dagre.
 * Process flows, entity relationships, state machines and module dependencies all use it, in the
 * business and the technical view alike: the view kind only changes how much each node shows.
 *
 * React Flow's attribution stays visible (`proOptions` is not used to hide it).
 */
import { useMemo } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useStrings } from '../../i18n';
import { useViewKind, type ViewKind } from '../common';
import type { GraphNode, GraphSpec } from './build';
import { layoutGraph } from './layout';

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
  onOpenCall?: ((processId: string) => void) | undefined;
} & Record<string, unknown>;

function FlowNode({ data, selected }: NodeProps<Node<NodeData>>): React.JSX.Element {
  const { node, kind, state, horizontal, openLabel, onOpenCall } = data;
  const target = horizontal ? Position.Left : Position.Top;
  const source = horizontal ? Position.Right : Position.Bottom;
  const round = node.kind === 'start' || node.kind === 'end' || node.kind === 'event';
  const diamond = node.kind === 'decision' || node.kind === 'parallel';
  return (
    <div className="ws-node" data-kind={node.kind} data-state={state} data-dir={horizontal ? 'LR' : 'TB'} data-selected={selected ? 'true' : undefined}
      title={kind === 'technical' ? `${node.label} · ${node.id}` : node.label}>
      <Handle type="target" position={target} className="ws-handle" isConnectable={false} />
      {round || diamond
        ? (
          <>
            <span className="ws-node-shape" aria-hidden="true">{node.kind === 'parallel' ? '+' : null}</span>
            <span className="ws-node-outside">
              <span className="ws-node-label">{node.label}</span>
              {kind === 'technical' && <code className="ws-node-meta">{node.id}</code>}
            </span>
          </>
        )
        : (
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
            {node.kind === 'call' && node.calls !== undefined && onOpenCall !== undefined && (
              <button type="button" className="ws-node-open nodrag" onClick={(e) => { e.stopPropagation(); onOpenCall(node.calls!); }}>
                {openLabel}
              </button>
            )}
          </div>
        )}
      <Handle type="source" position={source} className="ws-handle" isConnectable={false} />
    </div>
  );
}

const NODE_TYPES = { ws: FlowNode };

export function Graph(props: Props): React.JSX.Element {
  // A new shape (a step added or removed, another process) mounts a fresh canvas, so it fits again.
  const shape = `${props.spec.nodes.map((n) => n.id).join(',')}|${props.spec.edges.map((e) => e.id).join(',')}`;
  return <ReactFlowProvider key={shape}><GraphInner {...props} /></ReactFlowProvider>;
}

function GraphInner({ spec, label, highlight, selectedId, onSelect, onOpenCall }: Props): React.JSX.Element {
  const S = useStrings();
  const kind = useViewKind();
  const placed = useMemo(() => layoutGraph(spec), [spec]);
  const visited = useMemo(() => highlight?.visited ?? [], [highlight?.visited]);
  const current = highlight?.current ?? null;
  const failed = highlight?.failed ?? null;
  const horizontal = spec.direction === 'LR';

  const nodes = useMemo((): Node<NodeData>[] => {
    const seen = new Set(visited);
    return spec.nodes.map((n) => {
      const p = placed.get(n.id)!;
      const state = n.id === failed ? 'failed' : n.id === current ? 'current' : seen.has(n.id) ? 'visited' : 'idle';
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
        data: { node: n, kind, state, horizontal, openLabel: S.ws.flow.openCalled, onOpenCall },
      };
    });
  }, [spec, placed, visited, current, failed, selectedId, kind, horizontal, S, onOpenCall]);

  const edges = useMemo((): Edge[] => {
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
    return spec.edges.map((e) => {
      // Edge ids are technical detail of the details card, not of the canvas: labels stay readable.
      const text = e.label;
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'smoothstep',
        ...(text !== undefined && text !== '' ? { label: text } : {}),
        animated: e.id === moving,
        selected: e.id === selectedId,
        ...(taken.has(e.id) ? { className: 'ws-edge-taken' } : {}),
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        labelBgPadding: [6, 2] as [number, number],
        labelBgBorderRadius: 4,
      };
    });
  }, [spec, visited, kind, selectedId]);

  return (
    <div className="ws-graph" role="group" aria-label={label}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.12, minZoom: 0.55, maxZoom: 1.1 }}
        minZoom={0.2}
        maxZoom={2}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable
        nodesFocusable
        onNodeClick={(_, n) => onSelect?.({ kind: 'node', id: n.id })}
        onEdgeClick={(_, e) => onSelect?.({ kind: 'edge', id: e.id })}
        onPaneClick={() => onSelect?.(null)}
      >
        <Background gap={20} size={1} />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
    </div>
  );
}
