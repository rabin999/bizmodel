/**
 * A process as a business flow: the one React Flow diagram, read from the parsed BPMN. In Build
 * mode a small editor beside it changes the process through the engine's structured edit
 * operations (rename, add a step after, connect, delete, set a condition label); the diagram is
 * laid out again after every change. No free-form drawing.
 */
import { useEffect, useMemo, useState } from 'react';
import { useLocale, useStrings } from '../../i18n';
import { EmptyState, useViewKind } from '../common';
import { editProcessXml, newStepId, processGraph, ProcessEditError, type EditOperation, type ProcessItem } from '../data';
import type { GraphNodeKind, GraphSpec } from '../graph/build';
import { Graph, type GraphHighlight } from '../graph/Graph';

type Selection = { kind: 'node' | 'edge'; id: string } | null;

/** Loads the graph of `xml`; `error` when it cannot be read. */
export function useProcessGraph(xml: string | null): { spec: GraphSpec | null; error: string | null } {
  const S = useStrings();
  const [state, setState] = useState<{ spec: GraphSpec | null; error: string | null }>({ spec: null, error: null });
  useEffect(() => {
    if (xml === null) { setState({ spec: null, error: null }); return undefined; }
    let alive = true;
    const unnamed = (k: GraphNodeKind): string => S.ws.flow.unnamed[k];
    processGraph(xml, unnamed)
      .then((spec) => { if (alive) setState({ spec, error: null }); })
      .catch((e: unknown) => { if (alive) setState({ spec: null, error: e instanceof Error ? e.message : String(e) }); });
    return () => { alive = false; };
  }, [xml, S]);
  return state;
}

interface Props {
  readonly process: ProcessItem;
  readonly processes: readonly ProcessItem[];
  readonly editable: boolean;
  readonly highlight?: GraphHighlight | undefined;
  readonly onChange?: ((xml: string) => void) | undefined;
  readonly onOpenProcess?: ((processId: string) => void) | undefined;
}

export function FlowView({ process, processes, editable, highlight, onChange, onOpenProcess }: Props): React.JSX.Element {
  const S = useStrings();
  const { spec, error } = useProcessGraph(process.xml);
  const [selection, setSelection] = useState<Selection>(null);
  useEffect(() => { setSelection(null); }, [process.id]);

  const openCall = (bpmnId: string): void => {
    const target = processes.find((p) => p.bpmnId === bpmnId || p.id === bpmnId);
    if (target !== undefined) onOpenProcess?.(target.id);
  };

  if (error !== null) return <EmptyState icon="alert" title={S.ws.flow.unreadable} text={error} />;
  if (spec === null) return <p className="ws-loading" role="status">{S.ws.loading}</p>;

  return (
    <div className="ws-flow" data-editing={editable ? 'true' : undefined}>
      <div className="ws-flow-canvas">
        {spec.nodes.length === 0
          ? <EmptyState icon="flow" title={S.ws.flow.emptyTitle} text={editable ? S.ws.flow.emptyBuild : S.ws.flow.emptyText} />
          : <Graph spec={spec} label={S.ws.flow.diagramLabel(process.name)} highlight={highlight} selectedId={selection?.id ?? null}
              onSelect={setSelection} onOpenCall={openCall} />}
      </div>
      {editable
        ? <FlowEditor xml={process.xml} spec={spec} selection={selection} onSelect={setSelection} onChange={(xml) => onChange?.(xml)} />
        : selection !== null && <ElementCard spec={spec} selection={selection} onClose={() => setSelection(null)} />}
    </div>
  );
}

function ElementCard({ spec, selection, onClose }: { spec: GraphSpec; selection: NonNullable<Selection>; onClose: () => void }): React.JSX.Element | null {
  const S = useStrings();
  const kind = useViewKind();
  const node = selection.kind === 'node' ? spec.nodes.find((n) => n.id === selection.id) : undefined;
  const edge = selection.kind === 'edge' ? spec.edges.find((e) => e.id === selection.id) : undefined;
  if (node === undefined && edge === undefined) return null;
  const name = (id: string): string => spec.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <aside className="ws-side-card" aria-label={S.ws.flow.details}>
      <header className="ws-card-head">
        <h3 className="ws-card-title">{node?.label ?? (edge!.label ?? S.ws.flow.connection)}</h3>
        <button type="button" className="ws-text-button" onClick={onClose}>{S.ws.close}</button>
      </header>
      {node !== undefined && <p className="ws-muted">{S.ws.flow.kinds[node.kind]}</p>}
      {edge !== undefined && <p className="ws-muted">{S.ws.flow.fromTo(name(edge.source), name(edge.target))}</p>}
      {kind === 'technical' && (
        <dl className="ws-facts">
          <dt>{S.ws.flow.id}</dt><dd><code className="ws-id">{node?.id ?? edge!.id}</code></dd>
          {node?.meta !== undefined && <><dt>{S.ws.flow.bpmnType}</dt><dd><code className="ws-id">{node.meta}</code></dd></>}
          {node?.calls !== undefined && <><dt>{S.ws.flow.calls}</dt><dd><code className="ws-id">{node.calls}</code></dd></>}
        </dl>
      )}
    </aside>
  );
}

const ADD_TYPES = ['task', 'userTask', 'serviceTask', 'xor', 'and', 'callActivity'] as const;

function FlowEditor({ xml, spec, selection, onSelect, onChange }: {
  xml: string; spec: GraphSpec; selection: Selection; onSelect: (s: Selection) => void; onChange: (xml: string) => void;
}): React.JSX.Element {
  const S = useStrings();
  const locale = useLocale();
  const kind = useViewKind();
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const node = selection?.kind === 'node' ? spec.nodes.find((n) => n.id === selection.id) : undefined;
  const edge = selection?.kind === 'edge' ? spec.edges.find((e) => e.id === selection.id) : undefined;
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<(typeof ADD_TYPES)[number]>('task');
  const [target, setTarget] = useState('');
  useEffect(() => {
    setName(node?.label ?? '');
    setLabel(edge?.label ?? '');
    setTarget('');
    setProblems([]);
  }, [selection?.id, node?.label, edge?.label]);

  const targets = useMemo(() => spec.nodes.filter((n) => n.id !== node?.id && n.kind !== 'start'), [spec, node?.id]);

  async function run(ops: readonly EditOperation[], select: Selection = selection): Promise<void> {
    setBusy(true);
    setProblems([]);
    try {
      const next = await editProcessXml(xml, ops, locale);
      onChange(next);
      onSelect(select);
    } catch (error) {
      setProblems(error instanceof ProcessEditError ? error.messages : [String(error)]);
    } finally {
      setBusy(false);
    }
  }

  const addStep = (after?: string): void => {
    const id = newStepId();
    const step = { id, type: newType, ...(newName.trim() === '' ? {} : { name: newName.trim() }) };
    setNewName('');
    void run([after === undefined ? { op: 'add', step } : { op: 'add', step, after }], { kind: 'node', id });
  };

  return (
    <aside className="ws-side-card ws-editor" aria-label={S.ws.edit.title} aria-busy={busy}>
      <h3 className="ws-card-title">{node !== undefined ? node.label : edge !== undefined ? S.ws.flow.connection : S.ws.edit.title}</h3>
      {kind === 'technical' && selection !== null && <code className="ws-id">{selection.id}</code>}
      {selection === null && <p className="ws-muted">{S.ws.edit.hint}</p>}

      {node !== undefined && (
        <form className="ws-form" onSubmit={(e) => { e.preventDefault(); void run([{ op: 'rename', id: node.id, name }]); }}>
          <label className="ws-label">{S.ws.edit.name}
            <input className="ws-input" value={name} onChange={(e) => setName(e.currentTarget.value)} />
          </label>
          <button type="submit" className="ws-button" disabled={busy || name === node.label}>{S.ws.edit.rename}</button>
        </form>
      )}

      {edge !== undefined && (
        <form className="ws-form" onSubmit={(e) => { e.preventDefault(); void run([{ op: 'rename', id: edge.id, name: label }]); }}>
          <label className="ws-label">{S.ws.edit.condition}
            <input className="ws-input" value={label} placeholder={S.ws.edit.conditionHint} onChange={(e) => setLabel(e.currentTarget.value)} />
          </label>
          <p className="ws-muted ws-small">{S.ws.edit.conditionNote}</p>
          <button type="submit" className="ws-button" disabled={busy || label === (edge.label ?? '')}>{S.ws.edit.saveCondition}</button>
        </form>
      )}

      {(selection === null || (node !== undefined && node.kind !== 'end')) && (
        <form className="ws-form" onSubmit={(e) => { e.preventDefault(); addStep(node?.id); }}>
          <label className="ws-label">{node !== undefined ? S.ws.edit.addAfter : S.ws.edit.addStep}
            <input className="ws-input" value={newName} placeholder={S.ws.edit.newName} onChange={(e) => setNewName(e.currentTarget.value)} />
          </label>
          <label className="ws-label">{S.ws.edit.type}
            <select className="ws-input" value={newType} onChange={(e) => setNewType(e.currentTarget.value as (typeof ADD_TYPES)[number])}>
              {ADD_TYPES.map((t) => <option key={t} value={t}>{S.ws.edit.types[t]}</option>)}
            </select>
          </label>
          <button type="submit" className="ws-button" disabled={busy}>{S.ws.edit.add}</button>
        </form>
      )}

      {node !== undefined && node.kind !== 'end' && targets.length > 0 && (
        <form className="ws-form" onSubmit={(e) => { e.preventDefault(); if (target !== '') void run([{ op: 'connect', from: node.id, to: target }]); }}>
          <label className="ws-label">{S.ws.edit.connectTo}
            <select className="ws-input" value={target} onChange={(e) => setTarget(e.currentTarget.value)}>
              <option value="">{S.ws.edit.pickStep}</option>
              {targets.map((t) => <option key={t.id} value={t.id}>{kind === 'technical' ? `${t.label} (${t.id})` : t.label}</option>)}
            </select>
          </label>
          <button type="submit" className="ws-button" disabled={busy || target === ''}>{S.ws.edit.connect}</button>
        </form>
      )}

      {selection !== null && (node !== undefined || edge !== undefined) && (
        <button type="button" className="ws-button ws-danger" disabled={busy}
          onClick={() => void run([{ op: 'remove', id: selection.id }], null)}>
          {node !== undefined ? S.ws.edit.deleteStep : S.ws.edit.deleteConnection}
        </button>
      )}

      {problems.length > 0 && (
        <div className="ws-alert" role="alert">
          <p>{S.ws.edit.refused}</p>
          <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}
    </aside>
  );
}
