/**
 * The Review mode assembled from the pieces: pick a revision (a draft or the main model), see what
 * changed against its approved base, what it affects, how the approved scenarios behave now, the
 * comments, and decide. Talks to the server through a `ReviewApi` (see `api.ts`).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CommentAnchor, DiffResult, ImpactResult, RegressResult, Role, TargetDetails, ValidationResult, VersionList } from '@bizmodel/collab';
import type { ReviewApi } from './api';
import { ApprovalHistory, ApprovalPanel } from './Approval';
import { CommentsPanel, type AnchorOption } from './Comments';
import { CompareView } from './CompareView';
import { ImpactList } from './ImpactList';
import { RegressionResults } from './RegressionResults';
import { R } from './strings';
import { VersionHistory } from './VersionHistory';
import './review.css';

const TABS = ['compare', 'impact', 'regress', 'comments', 'history'] as const;
type Tab = (typeof TABS)[number];

interface Loaded {
  details: TargetDetails;
  validation: ValidationResult | null;
  diff: DiffResult | null;
  impact: ImpactResult | null;
  regress: RegressResult | null;
}

/** Who may decide: reviewers and the owner. Editors change drafts but never approve them. */
export function canDecide(role: Role): boolean {
  return role === 'reviewer' || role === 'owner';
}

function pickTarget(list: VersionList): string {
  return list.drafts.find((d) => d.status === 'under-review')?.ref ?? list.drafts.find((d) => d.status === 'draft')?.ref ?? 'main';
}

/** The newest approved version the main model is not yet based on (approved from a draft): offered to merge. */
export function mergeable(list: VersionList): string | null {
  const latest = list.versions.at(-1);
  if (latest === undefined || !latest.intact || latest.source === 'main') return null;
  if (list.main.matches === latest.version || list.main.base === latest.version) return null;
  return latest.version;
}

/** Comment anchors from what the change touches (changed and affected objects, changed steps). */
export function anchorsFrom(impact: ImpactResult | null, diff: DiffResult | null): AnchorOption[] {
  const out = new Map<string, AnchorOption>();
  for (const c of diff?.changes ?? []) {
    if (c.kind === 'process') {
      out.set(c.id, { anchor: { process: c.id }, label: c.name });
      for (const e of c.elements ?? []) out.set(`${c.id}#${e.id}`, { anchor: { process: c.id, element: e.id }, label: `${c.name}: ${e.name === '' ? e.id : e.name}` });
    } else if (c.key.startsWith('catalog:') && c.change !== 'removed') out.set(c.id, { anchor: { object: c.id }, label: c.name });
  }
  for (const i of [...(impact?.changed ?? []), ...(impact?.affected ?? [])]) {
    if (out.has(i.id) || i.change === 'removed') continue;
    out.set(i.id, { anchor: i.kind === 'process' ? { process: i.id } : { object: i.id }, label: i.name });
  }
  return [...out.values()];
}

export type ReviewTab = Tab;

export function ReviewWorkspace({ api, role, initialTarget, onTarget, onChanged, tab: shownTab, onTab }: {
  api: ReviewApi;
  role: Role;
  initialTarget?: string;
  /** The open tab, when the shell keeps it (so it survives a reload of this view). */
  tab?: ReviewTab;
  onTab?: (tab: ReviewTab) => void;
  /** The person picked another revision (the shell follows). */
  onTarget?: (ref: string) => void;
  /** Something changed (status, approval, merge, restore, new draft); `next` is the revision to show. */
  onChanged?: (next?: string) => void;
}): React.JSX.Element {
  const [list, setList] = useState<VersionList | null>(null);
  const [target, setTarget] = useState<string | null>(initialTarget ?? null);
  const [data, setData] = useState<Loaded | null>(null);
  const [ownTab, setOwnTab] = useState<Tab>(shownTab ?? 'compare');
  const tab = shownTab ?? ownTab;
  const setTab = (t: Tab): void => {
    setOwnTab(t);
    onTab?.(t);
  };
  const [error, setError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    const l = await api.versions();
    setList(l);
    return l;
  }, [api]);

  const loadTarget = useCallback(async (ref: string, l: VersionList) => {
    const details = await api.target(ref);
    const hasBase = l.versions.length > 0 && !(details.state.kind === 'version' && details.state.base === null);
    const validation = details.state.status === 'approved' ? null : await api.validation(ref);
    let diff: DiffResult | null = null;
    let impact: ImpactResult | null = null;
    let regress: RegressResult | null = null;
    if (hasBase) {
      impact = await api.impact(ref);
      diff = await api.diff(impact.against, ref);
      regress = await api.regress(ref);
    }
    setData({ details, validation, diff, impact, regress });
  }, [api]);

  const refresh = useCallback(async (ref?: string) => {
    try {
      setError(null);
      const l = await loadList();
      const r = ref ?? target ?? pickTarget(l);
      setTarget(r);
      await loadTarget(r, l);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [loadList, loadTarget, target]);

  useEffect(() => {
    void refresh(initialTarget);
    // Load once on mount; later loads are explicit.
  }, []);

  /** `quiet`: the action does not change the model (a comment), so the shell need not reload. */
  const act = async (fn: () => Promise<unknown>, next?: string, quiet = false): Promise<void> => {
    let ok = true;
    try {
      setError(null);
      await fn();
    } catch (e) {
      ok = false;
      setError((e as Error).message);
    }
    await refresh(next);
    if (ok && !quiet) onChanged?.(next);
  };

  const anchors = useMemo(() => anchorsFrom(data?.impact ?? null, data?.diff ?? null), [data]);

  if (error !== null && list === null) return <p className="ws-alert" role="alert">{R.workspace.error(error)}</p>;
  if (list === null || target === null) return <p className="ws-loading" role="status">{R.workspace.loading}</p>;

  const options = [list.main, ...list.drafts.filter((d) => d.status !== 'approved'), ...[...list.versions].reverse().map((v) => ({ ref: v.version, kind: 'version' as const, title: `${v.version} · ${v.title}`, status: 'approved' }))];
  return (
    <div className="ws-model-view ws-review-workspace">
      {error !== null && <p className="ws-alert" role="alert">{error}</p>}
      <label className="ws-label">
        {R.workspace.target}
        <select className="ws-input" value={target} onChange={(e) => { if (onTarget !== undefined) onTarget(e.target.value); else void refresh(e.target.value); }}>
          {options.map((o) => <option key={o.ref} value={o.ref}>{o.kind === 'main' ? R.versions.main : o.title} · {R.status[o.status]}</option>)}
        </select>
      </label>
      {data === null ? <p className="ws-loading" role="status">{R.workspace.loading}</p> : (
        <>
          {list.versions.length === 0 && <p className="ws-note">{R.workspace.firstVersion}</p>}
          {role !== 'reviewer' && data.details.state.status !== 'approved' && data.details.state.hash !== null && (
            <div className="ws-row">
              {data.details.state.status === 'draft'
                ? <button type="button" className="ws-button ws-primary" onClick={() => void act(() => api.setStatus(target, 'under-review'))}>{R.workspace.submit}</button>
                : <button type="button" className="ws-button" onClick={() => void act(() => api.setStatus(target, 'draft'))}>{R.workspace.withdraw}</button>}
            </div>
          )}
          {role !== 'reviewer' && mergeable(list) !== null && (
            <div className="ws-row ws-note">
              <span>{R.workspace.mergeHint(mergeable(list)!)}</span>
              <button type="button" className="ws-button" onClick={() => void act(() => api.merge(mergeable(list)!), 'main')}>{R.workspace.merge(mergeable(list)!)}</button>
            </div>
          )}
          <ApprovalPanel
            state={data.details.state}
            validation={data.validation === null ? (data.details.state.status === 'approved' ? { errors: 0, warnings: 0 } : null) : data.validation.summary}
            canDecide={canDecide(role)}
            onApprove={(hash, feedback) => act(() => api.approve(target, hash, feedback), 'main')}
            onRequestChanges={(hash, feedback) => act(() => api.requestChanges(target, hash, feedback))}
          />
          <div className="ws-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t} type="button" role="tab" className="ws-tab" aria-selected={tab === t} onClick={() => setTab(t)}>{R.workspace.tabs[t]}</button>
            ))}
          </div>
          {tab === 'compare' && data.diff !== null && <CompareView diff={data.diff} />}
          {tab === 'impact' && data.impact !== null && <ImpactList impact={data.impact} />}
          {tab === 'regress' && data.regress !== null && <RegressionResults report={data.regress} />}
          {(tab === 'compare' || tab === 'impact' || tab === 'regress') && data.diff === null && <p className="ws-note">{R.versions.none}</p>}
          {tab === 'compare' && data.diff !== null && data.diff.changes.length === 0 && data.details.state.status === 'approved' && <p className="ws-muted">{R.workspace.identical}</p>}
          {tab === 'comments' && (
            <CommentsPanel
              comments={data.details.comments}
              anchors={anchors}
              onAdd={(anchor: CommentAnchor, text, kind) => act(() => api.comment(target, anchor, text, kind), undefined, true)}
            />
          )}
          {tab === 'history' && (
            <>
              <ApprovalHistory approvals={data.details.approvals} />
              <VersionHistory
                list={list}
                onOpen={(ref) => { if (onTarget !== undefined) onTarget(ref); else void refresh(ref); }}
                {...(role === 'reviewer' ? {} : { onCreateDraft: (v: string) => void act(() => api.createDraft(v)), onRestore: (v: string) => void act(() => api.restore(v), 'main') })}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}
