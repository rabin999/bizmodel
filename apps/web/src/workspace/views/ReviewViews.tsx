/** Overview, validation and proposed changes. */
import { useMemo, useState } from 'react';
import { W } from '../words';
import { CommandFeedback, useCommand } from './editing';
import type { BusinessModule } from '../data';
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

export function OverviewView({ name, processes, model, issues, onOpenProcess, onOpenModule }: {
  name: string;
  processes: readonly ProcessItem[];
  model: BusinessModel | null;
  issues: readonly Issue[] | null;
  onOpenProcess: (id: string) => void;
  onOpenModule?: (id: string) => void;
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
          <div className="ws-graph-box ws-graph-small"><Graph spec={moduleGraph(model)} label={S.ws.overview.dependencies}
            onSelect={(sel) => { if (sel?.kind === 'node') onOpenModule?.(sel.id); }} /></div>
        </section>
      )}
      <section className="ws-card" aria-label={S.ws.tree.processes}>
        <h3 className="ws-card-title">{S.ws.tree.processes}</h3>
        {processes.length === 0 && <p className="ws-muted">{S.ws.tree.noProcesses}</p>}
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

/** One module: what it owns (processes, entities, rules), what it depends on and who depends on it. Every item opens. */
export function ModuleView({ module, model, processes, onNavigate, onOpenProcess }: {
  module: BusinessModule | null;
  model: BusinessModel | null;
  processes: readonly ProcessItem[];
  onNavigate: (id: string) => void;
  onOpenProcess: (id: string) => void;
}): React.JSX.Element {
  const S = useStrings();
  if (module === null || model === null) return <EmptyState icon="module" title={S.ws.tree.noModules} />;
  const name = (id: string): string => model.modules.find((m) => m.id === id)?.name ?? id;
  const users = model.modules.filter((m) => (m.dependsOn ?? []).includes(module.id));
  const procName = new Map(processes.map((p) => [p.id, p.name]));
  const chips = (items: readonly { id: string; label: string }[], open: (id: string) => void): React.JSX.Element =>
    items.length === 0 ? <span className="ws-muted">{S.ws.overview.none}</span> : (
      <span className="ws-chips">{items.map((i) => <button key={i.id} type="button" className="ws-chip" onClick={() => open(i.id)}>{i.label}</button>)}</span>
    );
  return (
    <div className="ws-model-view">
      <section className="ws-card" data-id={module.id}>
        <header className="ws-card-head"><h2 className="ws-card-title">{module.name}</h2><TechId id={module.id} /></header>
        {module.description !== undefined && <p className="ws-muted">{module.description}</p>}
        <dl className="ws-facts ws-facts-wide">
          <dt>{S.ws.tree.processes}</dt><dd>{chips(module.processIds.map((id) => ({ id, label: procName.get(id) ?? id })), onOpenProcess)}</dd>
          <dt>{S.ws.tree.entities}</dt><dd>{chips(module.entityIds.map((id) => ({ id, label: model.entities.find((e) => e.id === id)?.name ?? id })), onNavigate)}</dd>
          <dt>{S.ws.tree.rules}</dt><dd>{chips(module.ruleIds.map((id) => ({ id, label: model.rules.find((r) => r.id === id)?.name ?? id })), onNavigate)}</dd>
          <dt>{W.explore.dependsOn}</dt><dd>{chips((module.dependsOn ?? []).map((id) => ({ id, label: name(id) })), onNavigate)}</dd>
          <dt>{W.explore.usedByModules}</dt><dd>{chips(users.map((m) => ({ id: m.id, label: m.name })), onNavigate)}</dd>
        </dl>
      </section>
      {model.modules.length > 1 && (
        <section className="ws-card" aria-label={S.ws.overview.dependencies}>
          <h3 className="ws-card-title">{S.ws.overview.dependencies}</h3>
          <div className="ws-graph-box ws-graph-small"><Graph spec={moduleGraph(model)} label={S.ws.overview.dependencies} selectedId={module.id}
            onSelect={(sel) => { if (sel?.kind === 'node') onNavigate(sel.id); }} /></div>
        </section>
      )}
    </div>
  );
}

/** Build, on the overview: a new module or a new process, through the command layer. */
export function NewObjects({ model }: { model: BusinessModel | null }): React.JSX.Element {
  const [open, setOpen] = useState<'module' | 'process' | null>(null);
  const [name, setName] = useState('');
  const [module, setModule] = useState('');
  const cmd = useCommand();
  const modules = model?.modules ?? [];
  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    const n = name.trim();
    if (n === '') return;
    const run = open === 'module'
      ? cmd.run('upsert_module', { name: n })
      : cmd.run('create_process', { module: module || modules[0]?.id, name: n, outline: { name: n, steps: [{ id: 'first_step', name: n, end: true }] } });
    void run.then((c) => { if (c !== null) { setName(''); setOpen(null); } });
  };
  return (
    <div className="ws-new-objects">
      <div className="ws-row">
        <button type="button" className="ws-button" aria-expanded={open === 'module'} onClick={() => { setOpen(open === 'module' ? null : 'module'); cmd.clear(); }}><Icon name="plus" />{W.build.newModule}</button>
        <button type="button" className="ws-button" aria-expanded={open === 'process'} disabled={modules.length === 0} onClick={() => { setOpen(open === 'process' ? null : 'process'); cmd.clear(); }}><Icon name="plus" />{W.build.newProcess}</button>
      </div>
      {open !== null && (
        <form className="ws-form ws-card" onSubmit={submit}>
          <label className="ws-label">{open === 'module' ? W.build.moduleName : W.build.processName}
            <input className="ws-input" value={name} autoFocus onChange={(e) => setName(e.currentTarget.value)} maxLength={200} />
          </label>
          {open === 'process' && (
            <label className="ws-label">{W.build.module}
              <select className="ws-input" value={module || modules[0]?.id} onChange={(e) => setModule(e.currentTarget.value)}>
                {modules.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
          )}
          <div className="ws-row"><button type="submit" className="ws-button ws-primary" disabled={cmd.busy || name.trim() === ''}>{W.build.create}</button></div>
        </form>
      )}
      <CommandFeedback problem={cmd.problem} done={cmd.done} />
    </div>
  );
}
