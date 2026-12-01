/**
 * The revision on screen and what may happen to it: pick the main model, a draft or an approved
 * version (read-only); start a draft from approved content; and the staged changes of a draft
 * with “Review and apply” (the explanation first) or “Discard”.
 */
import { useState } from 'react';
import type { VersionList } from '@bizmodel/collab';
import type { AgentWorkspace } from '@bizmodel/agent';
import { Icon } from '../Icon';
import { W } from '../words';

export function TargetBar({ list, ws, target, loading, canEdit, onOpen, onStartDraft, onBackToDraft, onReview, onDiscard }: {
  list: VersionList | null;
  ws: AgentWorkspace | null;
  target: string;
  loading: boolean;
  /** The person may edit drafts (not a reviewer). */
  canEdit: boolean;
  onOpen: (ref: string) => void;
  onStartDraft: (title: string) => Promise<void> | void;
  onBackToDraft: () => Promise<void> | void;
  onReview: () => Promise<void> | void;
  onDiscard: () => void;
}): React.JSX.Element {
  const [title, setTitle] = useState('');
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const drafts = list?.drafts.filter((d) => d.status !== 'approved') ?? [];
  const versions = [...(list?.versions ?? [])].reverse();
  const staged = ws?.status().staged ?? 0;
  const run = async (fn: () => Promise<void> | void): Promise<void> => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };

  const underReview = ws !== null && ws.kind === 'readonly' && drafts.some((d) => d.ref === ws.ref && d.status === 'under-review');
  let note: string;
  if (ws === null) note = loading ? W.target.loading : '';
  else if (ws.kind === 'working') note = W.target.working;
  else if (ws.kind === 'draft') note = W.target.draftOf(ws.baseline?.ref ?? '');
  else if (underReview) note = W.target.underReview;
  else if (ws.ref === 'main') note = list?.main.matches !== null && list?.main.matches !== undefined ? W.target.readonlyMain(list.main.matches) : W.target.readonlyMainDirty;
  else note = W.target.readonlyVersion(ws.ref);

  return (
    <div className="ws-target-bar" data-kind={ws?.kind}>
      <label className="ws-target-pick">
        <span className="ws-visually-hidden">{W.target.label}</span>
        <Icon name={ws?.kind === 'readonly' ? 'lock' : ws?.kind === 'draft' ? 'branch' : 'module'} />
        <select className="ws-input ws-target-select" value={target} disabled={list === null || loading} aria-label={W.target.label}
          onChange={(e) => onOpen(e.currentTarget.value)}>
          <optgroup label={W.target.groups.main}>
            <option value="main">{W.target.main}</option>
          </optgroup>
          {drafts.length > 0 && (
            <optgroup label={W.target.groups.drafts}>
              {drafts.map((d) => <option key={d.ref} value={d.ref}>{W.target.draft(d.title)}</option>)}
            </optgroup>
          )}
          {versions.length > 0 && (
            <optgroup label={W.target.groups.versions}>
              {versions.map((v) => <option key={v.version} value={v.version} disabled={!v.intact}>{W.target.version(v.version, v.title)}</option>)}
            </optgroup>
          )}
        </select>
      </label>
      <span className="ws-target-note ws-muted ws-small" role="status">{note}</span>
      <span className="ws-grow" />
      {canEdit && ws?.kind === 'readonly' && !underReview && ws.baseline !== undefined && (naming
        ? (
          <form className="ws-inline-form" onSubmit={(e) => { e.preventDefault(); void run(async () => { await onStartDraft(title.trim() === '' ? W.target.defaultDraftTitle : title.trim()); setNaming(false); setTitle(''); }); }}>
            <label className="ws-visually-hidden" htmlFor="ws-draft-title">{W.target.draftTitle}</label>
            <input id="ws-draft-title" className="ws-input" value={title} placeholder={W.target.draftTitle} autoFocus onChange={(e) => setTitle(e.currentTarget.value)} maxLength={200} />
            <button type="submit" className="ws-button ws-primary" disabled={busy}>{W.target.startDraft}</button>
            <button type="button" className="ws-button ws-quiet" onClick={() => setNaming(false)}>{W.build.cancel}</button>
          </form>
        )
        : <button type="button" className="ws-button ws-primary" onClick={() => setNaming(true)}><Icon name="branch" />{W.target.startDraft}</button>)}
      {canEdit && underReview && <button type="button" className="ws-button" disabled={busy} onClick={() => void run(onBackToDraft)}>{W.target.backToDraft}</button>}
      {ws?.kind === 'draft' && staged > 0 && (
        <span className="ws-staged" role="status">
          <span className="ws-staged-count">{W.staged.count(staged)}</span>
          <button type="button" className="ws-button ws-quiet" disabled={busy} onClick={onDiscard}>{W.staged.discard}</button>
          <button type="button" className="ws-button ws-primary" disabled={busy} onClick={() => void run(onReview)}>{W.staged.review}</button>
        </span>
      )}
    </div>
  );
}
