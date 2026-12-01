/**
 * Entity relationships, state machines and rules: read straight from the business model. Until the
 * business engine is merged the model is `null` and each view says so; the components are tested
 * against fixture models (`ModelViews.test.tsx`).
 */
import { useEffect, useRef, useState } from 'react';
import { useStrings } from '../../i18n';
import type { BusinessModel, Entity, Rule } from '../data';
import { EmptyState, TechId, useViewKind } from '../common';
import { entityGraph, stateGraph } from '../graph/build';
import { Graph } from '../graph/Graph';
import { Icon } from '../Icon';
import { W } from '../words';
import { useEditing } from './editing';
import { EntityFieldsEditor, LifecyclePanel, RuleEditor, ScenarioEditor, TransitionsEditor, WhyRule } from './Editors';

/** Edit / explore toggles of a card: one panel open at a time. */
function useCardPanel<T extends string>(): [T | null, (p: T) => void, () => void] {
  const [panel, setPanel] = useState<T | null>(null);
  return [panel, (p) => setPanel((x) => (x === p ? null : p)), () => setPanel(null)];
}

function CardActions({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="ws-card-actions">{children}</div>;
}

function Toggle({ on, icon, label, onClick }: { on: boolean; icon: Parameters<typeof Icon>[0]['name']; label: string; onClick: () => void }): React.JSX.Element {
  return <button type="button" className="ws-text-button" aria-expanded={on} onClick={onClick}><Icon name={icon} />{label}</button>;
}

interface Props {
  readonly model: BusinessModel | null;
  /** The item picked in the sidebar: scrolled into view and marked. */
  readonly focusId?: string | null | undefined;
}

function useFocus(focusId: string | null | undefined): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusId == null) return;
    const el = ref.current?.querySelector<HTMLElement>(`article[data-id="${CSS.escape(focusId)}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [focusId]);
  return ref;
}

export function EntitiesView({ model, focusId }: Props): React.JSX.Element {
  const S = useStrings();
  const kind = useViewKind();
  const ref = useFocus(focusId);
  if (model === null || model.entities.length === 0) {
    return <EmptyState icon="entity" title={S.ws.empty.entitiesTitle} text={model === null ? S.ws.empty.engineText : S.ws.empty.entitiesText} />;
  }
  const byId = new Map(model.entities.map((e) => [e.id, e]));
  const links = model.entities.flatMap((e) => e.fields
    .filter((f) => f.references !== undefined)
    .map((f) => ({ from: e, field: f.name, to: byId.get(f.references!) })));
  return (
    <div className="ws-model-view" ref={ref}>
      <div className="ws-graph-box">
        <Graph spec={entityGraph(model, (n, t, r) => (kind === 'technical' ? `${n}: ${t}` : r ? S.ws.entities.fieldRequired(n) : n))}
          label={S.ws.entities.relationships} selectedId={focusId ?? null} />
      </div>
      {links.length > 0 && (
        <section className="ws-card ws-links" aria-label={S.ws.entities.relationships}>
          <h3 className="ws-card-title">{S.ws.entities.relationships}</h3>
          <ul className="ws-plain-list">
            {links.map((l) => (
              <li key={`${l.from.id}-${l.field}`}>
                {l.to === undefined
                  ? S.ws.entities.brokenLink(l.from.name, l.field)
                  : S.ws.entities.link(l.from.name, l.to.name, l.field)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="ws-card-grid">
        {model.entities.map((e) => <EntityCard key={e.id} entity={e} byId={byId} focused={e.id === focusId} kind={kind} model={model} />)}
      </div>
    </div>
  );
}

function EntityCard({ entity, byId, focused, kind, model }: {
  entity: Entity; byId: ReadonlyMap<string, Entity>; focused: boolean; kind: 'business' | 'technical'; model: BusinessModel;
}): React.JSX.Element {
  const S = useStrings();
  const editing = useEditing();
  const [panel, toggle, close] = useCardPanel<'edit' | 'lifecycle'>();
  const machine = model.stateMachines.find((m) => m.id === entity.stateMachineId);
  return (
    <article className="ws-card" data-id={entity.id} data-focused={focused ? 'true' : undefined}>
      <header className="ws-card-head">
        <h3 className="ws-card-title" title={entity.name}>{entity.name}</h3>
        <TechId id={entity.id} />
      </header>
      {entity.description !== undefined && <p className="ws-muted">{entity.description}</p>}
      {entity.fields.length === 0
        ? <p className="ws-muted">{S.ws.entities.noFields}</p>
        : (
          <ul className="ws-field-list">
            {entity.fields.map((f) => {
              const target = f.references === undefined ? undefined : byId.get(f.references);
              return (
                <li key={f.id}>
                  <span className="ws-field-name" title={f.name}>{f.name}</span>
                  <span className="ws-field-meta">
                    {kind === 'technical'
                      ? <code className="ws-id">{f.references === undefined ? f.type : `${f.type} → ${f.references}`}</code>
                      : target !== undefined && <span className="ws-tag">{S.ws.entities.linksTo(target.name)}</span>}
                    {f.required === true && <span className="ws-tag">{S.ws.entities.required}</span>}
                    {f.unique === true && <span className="ws-tag">{S.ws.entities.unique}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      {machine !== undefined && <p className="ws-muted">{S.ws.entities.hasLifecycle(machine.name)}</p>}
      {editing !== null && (
        <CardActions>
          {editing.canEdit && <Toggle on={panel === 'edit'} icon="edit" label={W.build.edit} onClick={() => toggle('edit')} />}
          <Toggle on={panel === 'lifecycle'} icon="state" label={W.explore.lifecycle} onClick={() => toggle('lifecycle')} />
        </CardActions>
      )}
      {panel === 'edit' && editing?.canEdit === true && <EntityFieldsEditor key={editing.rev} id={entity.id} onDone={close} />}
      {panel === 'lifecycle' && <LifecyclePanel entityId={entity.id} />}
    </article>
  );
}

export function StatesView({ model, focusId }: Props): React.JSX.Element {
  const S = useStrings();
  const kind = useViewKind();
  const ref = useFocus(focusId);
  if (model === null || model.stateMachines.length === 0) {
    return <EmptyState icon="state" title={S.ws.empty.statesTitle} text={model === null ? S.ws.empty.engineText : S.ws.empty.statesText} />;
  }
  const rules = new Map(model.rules.map((r) => [r.id, r]));
  const entities = new Map(model.entities.map((e) => [e.id, e]));
  return (
    <div className="ws-model-view" ref={ref}>
      {model.stateMachines.map((m) => <MachineCard key={m.id} m={m} focused={m.id === focusId} rules={rules} entities={entities} kind={kind} />)}
    </div>
  );
}

function MachineCard({ m, focused, rules, entities, kind }: {
  m: BusinessModel['stateMachines'][number]; focused: boolean; rules: ReadonlyMap<string, Rule>; entities: ReadonlyMap<string, Entity>; kind: 'business' | 'technical';
}): React.JSX.Element {
  const S = useStrings();
  const editing = useEditing();
  const [panel, toggle, close] = useCardPanel<'edit'>();
        const states = new Map(m.states.map((s) => [s.id, s]));
        const name = (id: string): string => states.get(id)?.name ?? id;
        return (
          <article className="ws-card" data-id={m.id} data-focused={focused ? 'true' : undefined}>
            <header className="ws-card-head">
              <h3 className="ws-card-title" title={m.name}>{m.name}</h3>
              <span className="ws-muted">{S.ws.states.of(entities.get(m.entityId)?.name ?? m.entityId)}</span>
              <TechId id={m.id} />
            </header>
            <div className="ws-graph-box ws-graph-small">
              <Graph spec={stateGraph(m, S.ws.states.initial, S.ws.states.final)} label={S.ws.states.states} />
            </div>
            <h4 className="ws-subtitle">{S.ws.states.transitions}</h4>
            {m.transitions.length === 0
              ? <p className="ws-muted">{S.ws.states.noTransitions}</p>
              : (
                <ul className="ws-plain-list">
                  {m.transitions.map((t) => {
                    const guard = t.guardRuleId === undefined ? undefined : rules.get(t.guardRuleId);
                    return (
                      <li key={t.id}>
                        <span>{S.ws.states.transition(name(t.from), name(t.to), t.name)}</span>
                        {t.guardRuleId !== undefined && (
                          <span className="ws-muted"> · {kind === 'technical'
                            ? S.ws.states.guardTechnical(t.guardRuleId)
                            : S.ws.states.guard(guard?.name ?? t.guardRuleId)}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            {editing?.canEdit === true && (
              <CardActions><Toggle on={panel === 'edit'} icon="edit" label={W.build.edit} onClick={() => toggle('edit')} /></CardActions>
            )}
            {panel === 'edit' && editing?.canEdit === true && <TransitionsEditor key={editing.rev} id={m.id} onDone={close} />}
          </article>
        );
}

export function RulesView({ model, focusId }: Props): React.JSX.Element {
  const S = useStrings();
  const ref = useFocus(focusId);
  if (model === null || model.rules.length === 0) {
    return <EmptyState icon="rule" title={S.ws.empty.rulesTitle} text={model === null ? S.ws.empty.engineText : S.ws.empty.rulesText} />;
  }
  return (
    <div className="ws-model-view" ref={ref}>
      {model.rules.map((r) => <RuleCard key={r.id} rule={r} focused={r.id === focusId} />)}
    </div>
  );
}

function RuleCard({ rule, focused }: { rule: Rule; focused: boolean }): React.JSX.Element {
  const S = useStrings();
  const kind = useViewKind();
  const editing = useEditing();
  const [panel, toggle, close] = useCardPanel<'edit' | 'why'>();
  return (
    <article className="ws-card" data-id={rule.id} data-focused={focused ? 'true' : undefined}>
      <header className="ws-card-head">
        <h3 className="ws-card-title" title={rule.name}>{rule.name}</h3>
        {rule.kind !== undefined && <span className="ws-tag">{S.ws.rules.kinds[rule.kind]}</span>}
        <TechId id={rule.id} />
      </header>
      <p>{rule.description}</p>
      {rule.rationale !== undefined && <p className="ws-muted">{S.ws.rules.why(rule.rationale)}</p>}
      {kind === 'technical' && <pre className="ws-code" aria-label={S.ws.rules.expression}>{rule.expression}</pre>}
      {editing !== null && (
        <CardActions>
          {editing.canEdit && <Toggle on={panel === 'edit'} icon="edit" label={W.build.edit} onClick={() => toggle('edit')} />}
          <Toggle on={panel === 'why'} icon="question" label={W.explore.why} onClick={() => toggle('why')} />
        </CardActions>
      )}
      {panel === 'edit' && editing?.canEdit === true && <RuleEditor key={editing.rev} id={rule.id} onDone={close} />}
      {panel === 'why' && <WhyRule id={rule.id} />}
    </article>
  );
}

/** Scenarios (Build): each case of a process with its expected outcome, editable through `upsert_scenario`. */
export function ScenariosView({ model, focusId, processes }: Props & { processes: readonly { id: string; slug: string; name: string }[] }): React.JSX.Element {
  const editing = useEditing();
  const ref = useFocus(focusId);
  const [adding, setAdding] = useState(false);
  const procName = new Map(processes.map((p) => [p.slug, p.name]));
  const list = model?.scenarios ?? [];
  return (
    <div className="ws-model-view" ref={ref}>
      {editing?.canEdit === true && (
        adding
          ? <section className="ws-card"><h3 className="ws-card-title">{W.build.newScenario}</h3><ScenarioEditor id={null} processes={processes} onDone={() => setAdding(false)} /></section>
          : <div><button type="button" className="ws-button" onClick={() => setAdding(true)}><Icon name="plus" />{W.build.newScenario}</button></div>
      )}
      {list.length === 0 && !adding && <EmptyState icon="scenario" title={W.build.noScenarios} text={W.build.noScenariosText} />}
      {list.map((sc) => <ScenarioCard key={sc.id} scenario={sc} processName={procName} focused={sc.id === focusId} />)}
    </div>
  );
}

function ScenarioCard({ scenario, processName, focused }: { scenario: BusinessModel['scenarios'][number]; processName: ReadonlyMap<string, string>; focused: boolean }): React.JSX.Element {
  const editing = useEditing();
  const [panel, toggle] = useCardPanel<'edit'>();
  return (
    <article className="ws-card" data-id={scenario.id} data-focused={focused ? 'true' : undefined}>
      <header className="ws-card-head">
        <h3 className="ws-card-title" title={scenario.name}>{scenario.name}</h3>
        <TechId id={scenario.id} />
      </header>
      {scenario.description !== undefined && <p className="ws-muted">{scenario.description}</p>}
      <p className="ws-small"><span className="ws-tag">{processName.get(scenario.processId) ?? scenario.processId}</span>
        {scenario.expectedOutcome !== undefined && <span className="ws-muted"> · {scenario.expectedOutcome}</span>}</p>
      {editing?.canEdit === true && <CardActions><Toggle on={panel === 'edit'} icon="edit" label={W.build.edit} onClick={() => toggle('edit')} /></CardActions>}
      {panel === 'edit' && editing?.canEdit === true && <ScenarioEditor key={editing.rev} id={scenario.id} processes={[]} onDone={() => undefined} />}
    </article>
  );
}
