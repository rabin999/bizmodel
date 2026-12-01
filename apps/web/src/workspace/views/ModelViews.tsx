/**
 * Entity relationships, state machines and rules: read straight from the business model. Until the
 * business engine is merged the model is `null` and each view says so; the components are tested
 * against fixture models (`ModelViews.test.tsx`).
 */
import { useEffect, useRef } from 'react';
import { useStrings } from '../../i18n';
import type { BusinessModel, Entity, Rule } from '../data';
import { EmptyState, TechId, useViewKind } from '../common';
import { entityGraph, stateGraph } from '../graph/build';
import { Graph } from '../graph/Graph';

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
      {model.stateMachines.map((m) => {
        const states = new Map(m.states.map((s) => [s.id, s]));
        const name = (id: string): string => states.get(id)?.name ?? id;
        return (
          <article key={m.id} className="ws-card" data-id={m.id} data-focused={m.id === focusId ? 'true' : undefined}>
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
          </article>
        );
      })}
    </div>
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
    </article>
  );
}
