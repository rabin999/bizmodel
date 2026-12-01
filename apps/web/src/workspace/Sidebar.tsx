/**
 * The left sidebar: the project as an expandable tree — overview, modules (with their processes),
 * processes, entities, state machines, rules, validation issues, review status and versions.
 * Sections without content say so in one muted line instead of disappearing.
 */
import { useState } from 'react';
import { useStrings } from '../i18n';
import { TechId } from './common';
import type { BusinessModel, Issue, WorkspaceProject } from './data';
import { Icon, type IconName } from './Icon';

export type TreeItem =
  | { readonly kind: 'overview' }
  | { readonly kind: 'process'; readonly id: string }
  | { readonly kind: 'module'; readonly id: string }
  | { readonly kind: 'entity'; readonly id: string }
  | { readonly kind: 'state'; readonly id: string }
  | { readonly kind: 'rule'; readonly id: string }
  | { readonly kind: 'issues' }
  | { readonly kind: 'changes' };

const same = (a: TreeItem | null, b: TreeItem): boolean =>
  a !== null && a.kind === b.kind && ('id' in a ? a.id : '') === ('id' in b ? b.id : '');

interface Props {
  readonly project: WorkspaceProject;
  readonly model: BusinessModel | null;
  readonly issues: readonly Issue[] | null;
  readonly selected: TreeItem | null;
  readonly onSelect: (item: TreeItem) => void;
}

export function Sidebar({ project, model, issues, selected, onSelect }: Props): React.JSX.Element {
  const S = useStrings();
  const processName = new Map(project.processes.map((p) => [p.id, p.name]));
  const errors = issues?.filter((i) => i.severity === 'error').length ?? 0;
  const warnings = issues?.filter((i) => i.severity === 'warning').length ?? 0;

  const leaf = (item: TreeItem, icon: IconName, label: string, techId?: string): React.JSX.Element => (
    <li key={`${item.kind}-${'id' in item ? item.id : ''}`}>
      <button type="button" className="ws-tree-item" aria-current={same(selected, item) ? 'true' : undefined}
        onClick={() => onSelect(item)} title={label}>
        <Icon name={icon} /><span className="ws-ellipsis">{label}</span>{techId !== undefined && <TechId id={techId} />}
      </button>
    </li>
  );

  return (
    <nav className="ws-sidebar" aria-label={S.ws.tree.label}>
      <ul className="ws-tree">
        {leaf({ kind: 'overview' }, 'overview', S.ws.tree.overview)}
      </ul>

      <Section title={S.ws.tree.modules} count={model?.modules.length}>
        {model === null || model.modules.length === 0
          ? <p className="ws-tree-empty">{S.ws.tree.noModules}</p>
          : model.modules.map((m) => (
            <Section key={m.id} title={m.name} nested defaultOpen={false} count={m.processIds.length}>
              {m.processIds.length === 0
                ? <p className="ws-tree-empty">{S.ws.tree.noProcessesInModule}</p>
                : <ul className="ws-tree">{m.processIds.map((pid) => leaf({ kind: 'process', id: pid }, 'flow', processName.get(pid) ?? pid, pid))}</ul>}
            </Section>
          ))}
      </Section>

      <Section title={S.ws.tree.processes} count={project.processes.length}>
        {project.processes.length === 0
          ? <p className="ws-tree-empty">{S.ws.tree.noProcesses}</p>
          : <ul className="ws-tree">{project.processes.map((p) => leaf({ kind: 'process', id: p.id }, 'flow', p.name, p.bpmnId))}</ul>}
      </Section>

      <Section title={S.ws.tree.entities} count={model?.entities.length}>
        {model === null || model.entities.length === 0
          ? <p className="ws-tree-empty">{S.ws.tree.noEntities}</p>
          : <ul className="ws-tree">{model.entities.map((e) => leaf({ kind: 'entity', id: e.id }, 'entity', e.name, e.id))}</ul>}
      </Section>

      <Section title={S.ws.tree.stateMachines} count={model?.stateMachines.length} defaultOpen={false}>
        {model === null || model.stateMachines.length === 0
          ? <p className="ws-tree-empty">{S.ws.tree.noStateMachines}</p>
          : <ul className="ws-tree">{model.stateMachines.map((m) => leaf({ kind: 'state', id: m.id }, 'state', m.name, m.id))}</ul>}
      </Section>

      <Section title={S.ws.tree.rules} count={model?.rules.length} defaultOpen={false}>
        {model === null || model.rules.length === 0
          ? <p className="ws-tree-empty">{S.ws.tree.noRules}</p>
          : <ul className="ws-tree">{model.rules.map((r) => leaf({ kind: 'rule', id: r.id }, 'rule', r.name, r.id))}</ul>}
      </Section>

      <Section title={S.ws.tree.issues} count={issues === null ? undefined : issues.length} tone={errors > 0 ? 'error' : warnings > 0 ? 'warning' : 'ok'}>
        <ul className="ws-tree">
          {leaf({ kind: 'issues' }, errors + warnings > 0 ? 'alert' : 'check',
            issues === null ? S.ws.checking : S.ws.tree.issueSummary(errors, warnings))}
        </ul>
      </Section>

      <Section title={S.ws.tree.review} defaultOpen={false}>
        <ul className="ws-tree">{leaf({ kind: 'changes' }, 'review', S.ws.tree.proposedChanges)}</ul>
        <p className="ws-tree-empty">{S.ws.tree.reviewStatus}</p>
      </Section>

      <Section title={S.ws.tree.versions} defaultOpen={false}>
        <p className="ws-tree-empty">{S.ws.tree.noVersions}</p>
      </Section>
    </nav>
  );
}

function Section({ title, count, children, nested = false, defaultOpen = true, tone }: {
  title: string; count?: number | undefined; children: React.ReactNode; nested?: boolean; defaultOpen?: boolean; tone?: 'error' | 'warning' | 'ok';
}): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="ws-section" data-nested={nested ? 'true' : undefined}>
      <button type="button" className="ws-section-head" aria-expanded={open} onClick={() => setOpen((v) => !v)} title={title}>
        <span className="ws-chevron" data-open={open ? 'true' : undefined}><Icon name="chevron" size={12} /></span>
        <span className="ws-ellipsis">{title}</span>
        {count !== undefined && <span className="ws-count" data-tone={tone}>{count}</span>}
      </button>
      {open && <div className="ws-section-body">{children}</div>}
    </div>
  );
}
