/** Overview, validation and proposed changes. */
import { useMemo } from 'react';
import { useStrings } from '../../i18n';
import { EmptyState, TechId, useViewKind } from '../common';
import { elementNames, type BusinessModel, type Issue, type ProcessItem } from '../data';
import { moduleGraph } from '../graph/build';
import { Graph } from '../graph/Graph';
import { Icon } from '../Icon';

export function ValidationView({ issues, processes, engineAvailable, bounded = null, model = null, onShow }: {
  issues: readonly Issue[] | null;
  processes: readonly ProcessItem[];
  engineAvailable: boolean;
  /** The engine's own words for what its bounded exploration covered. */
  bounded?: string | null;
  model?: BusinessModel | null;
  onShow: (processId: string, elementId: string | null) => void;
}): React.JSX.Element {
  const S = useStrings();
  const kind = useViewKind();
  const names = useMemo(() => new Map(processes.map((p) => [p.id, elementNames(p.xml)])), [processes]);
  const processName = (id: string | undefined): string | undefined => processes.find((p) => p.id === id)?.name;
  const objectNames = useMemo(() => new Map<string, string>(model === null ? [] : [
    ...model.modules, ...model.entities, ...model.stateMachines, ...model.rules, ...model.scenarios,
  ].map((o) => [o.id, o.name])), [model]);
  if (issues === null) return <p className="ws-loading" role="status">{S.ws.checking}</p>;
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const infos = issues.filter((i) => i.severity === 'info');
  return (
    <div className="ws-model-view">
      <p className="ws-note">{engineAvailable ? S.ws.validation.scopeFull : S.ws.validation.scopeStructural}</p>
      {bounded !== null && <p className="ws-note ws-bounded" data-testid="bounded">{bounded}</p>}
      {issues.length === 0
        ? <EmptyState icon="check" title={S.ws.validation.cleanTitle} text={S.ws.validation.cleanText} />
        : (
          <>
            <p className="ws-summary" role="status">{S.ws.validation.summary(errors.length, warnings.length)}</p>
            {[...errors, ...warnings, ...infos].map((issue, n) => {
              const where = issue.locationIds[0];
              const elementName = where === undefined ? undefined
                : names.get(issue.processId ?? '')?.get(where) ?? issue.locationIds.map((id) => objectNames.get(id)).find((n) => n !== undefined);
              return (
                <article key={`${issue.code}-${where ?? ''}-${n}`} className="ws-card ws-issue" data-severity={issue.severity}>
                  <header className="ws-card-head">
                    <span className="ws-issue-mark" aria-hidden="true"><Icon name="alert" /></span>
                    <span className="ws-tag" data-severity={issue.severity}>{issue.severity === 'error' ? S.ws.validation.error : issue.severity === 'warning' ? S.ws.validation.warning : S.ws.validation.info}</span>
                    {kind === 'technical' && <code className="ws-id">{issue.code}</code>}
                  </header>
                  <p>{issue.message}</p>
                  <p className="ws-muted">
                    {S.ws.validation.where(elementName ?? (kind === 'technical' ? where : undefined), processName(issue.processId))}
                    {kind === 'technical' && issue.locationIds.length > 0 && <code className="ws-id"> {issue.locationIds.join(', ')}</code>}
                  </p>
                  {issue.affectedBehaviour !== undefined && <p>{S.ws.validation.affects(issue.affectedBehaviour)}</p>}
                  {issue.suggestion !== undefined && <p className="ws-suggestion">{S.ws.validation.suggestion(issue.suggestion)}</p>}
                  {issue.reproduction !== undefined && issue.reproduction.length > 0 && (
                    <details className="ws-details">
                      <summary>{S.ws.validation.reproduce}</summary>
                      <ol>{issue.reproduction.map((r) => <li key={r}>{r}</li>)}</ol>
                    </details>
                  )}
                  {issue.processId !== undefined && (
                    <button type="button" className="ws-text-button" onClick={() => onShow(issue.processId!, where ?? null)}>{S.ws.validation.show}</button>
                  )}
                </article>
              );
            })}
          </>
        )}
    </div>
  );
}

export function ChangesView(): React.JSX.Element {
  const S = useStrings();
  return <EmptyState icon="review" title={S.ws.changes.title} text={S.ws.changes.text} />;
}

export function OverviewView({ name, processes, model, issues, onOpenProcess }: {
  name: string;
  processes: readonly ProcessItem[];
  model: BusinessModel | null;
  issues: readonly Issue[] | null;
  onOpenProcess: (id: string) => void;
}): React.JSX.Element {
  const S = useStrings();
  const errors = issues?.filter((i) => i.severity === 'error').length ?? 0;
  const warnings = issues?.filter((i) => i.severity === 'warning').length ?? 0;
  const stats: readonly [string, string][] = [
    [S.ws.tree.processes, String(processes.length)],
    [S.ws.tree.modules, model === null ? S.ws.overview.none : String(model.modules.length)],
    [S.ws.tree.entities, model === null ? S.ws.overview.none : String(model.entities.length)],
    [S.ws.tree.rules, model === null ? S.ws.overview.none : String(model.rules.length)],
    [S.ws.tree.issues, issues === null ? S.ws.checking : S.ws.overview.issues(errors, warnings)],
  ];
  return (
    <div className="ws-model-view">
      <h2 className="ws-page-title" title={name}>{name}</h2>
      <dl className="ws-stats">
        {stats.map(([label, value]) => (
          <div key={label} className="ws-stat"><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {model === null && <p className="ws-note">{S.ws.overview.noModel}</p>}
      {model !== null && model.modules.length > 0 && (
        <section className="ws-card" aria-label={S.ws.overview.dependencies}>
          <h3 className="ws-card-title">{S.ws.overview.dependencies}</h3>
          <div className="ws-graph-box ws-graph-small"><Graph spec={moduleGraph(model)} label={S.ws.overview.dependencies} /></div>
        </section>
      )}
      <section className="ws-card" aria-label={S.ws.tree.processes}>
        <h3 className="ws-card-title">{S.ws.tree.processes}</h3>
        <ul className="ws-link-list">
          {processes.map((p) => (
            <li key={p.id}>
              <button type="button" className="ws-row-button" onClick={() => onOpenProcess(p.id)} title={p.name}>
                <Icon name="flow" /><span className="ws-ellipsis">{p.name}</span><TechId id={p.bpmnId} />
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
