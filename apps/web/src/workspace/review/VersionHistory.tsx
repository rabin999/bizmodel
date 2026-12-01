/** The approved versions, the main model and the open drafts. */
import type { TargetState, VersionList } from '@bizmodel/collab';
import { TechId } from '../common';
import { R } from './strings';
import './review.css';

export const shortHash = (h: string | null | undefined): string => (h === null || h === undefined ? '—' : h.slice(0, 12));

export function StatusTag({ status }: { status: string }): React.JSX.Element {
  return <span className="ws-tag ws-review-status" data-status={status}>{R.status[status] ?? status}</span>;
}

function TargetRow({ s, onOpen }: { s: TargetState; onOpen?: ((ref: string) => void) | undefined }): React.JSX.Element {
  return (
    <li className="ws-review-row" data-ref={s.ref}>
      <div className="ws-review-row-main">
        <strong className="ws-ellipsis">{s.kind === 'main' ? R.versions.main : s.title}</strong>
        <StatusTag status={s.status} />
        {s.approvedAs !== undefined && <span className="ws-muted">→ {s.approvedAs}</span>}
      </div>
      <div className="ws-muted ws-review-meta">
        <code className="ws-id" title={s.hash ?? undefined}>{shortHash(s.hash)}</code>
        {s.base !== null && <span>{R.versions.parent(s.base)}</span>}
        {s.kind === 'main' && (s.matches !== null ? <span>{R.versions.identical(s.matches)}</span> : <span className="ws-review-warn">{R.versions.unapproved}</span>)}
        <TechId id={s.ref} />
      </div>
      {onOpen !== undefined && s.status !== 'approved' && (
        <button type="button" className="ws-text-button" onClick={() => onOpen(s.ref)}>{R.versions.open}</button>
      )}
    </li>
  );
}

export function VersionHistory({ list, onRestore, onCreateDraft, onOpen }: {
  list: VersionList;
  /** Restore the main model to a version (omit to hide the buttons, e.g. for reviewers). */
  onRestore?: (version: string) => void;
  /** Create a draft from a version. */
  onCreateDraft?: (version: string) => void;
  /** Open a draft or the main model for review. */
  onOpen?: (ref: string) => void;
}): React.JSX.Element {
  const versions = [...list.versions].reverse();
  return (
    <section className="ws-card ws-review" aria-label={R.versions.title}>
      <h3 className="ws-card-title">{R.versions.title}</h3>
      {versions.length === 0 ? <p className="ws-note">{R.versions.none}</p> : (
        <ol className="ws-review-list" aria-label={R.versions.title}>
          {versions.map((v) => (
            <li key={v.version} className="ws-review-row" data-version={v.version} data-intact={String(v.intact)}>
              <div className="ws-review-row-main">
                <strong>{v.version}</strong>
                <span className="ws-ellipsis">{v.title}</span>
                {!v.intact && <span className="ws-tag" data-severity="error">{R.versions.changed}</span>}
              </div>
              <div className="ws-muted ws-review-meta">
                <code className="ws-id" title={v.hash}>{shortHash(v.hash)}</code>
                <span>{R.versions.parent(v.parent)}</span>
                <span>{R.versions.approvedBy(v.approvedBy, v.approvedAt)}</span>
                <TechId id={v.source} />
              </div>
              <div className="ws-panel-actions">
                {onCreateDraft !== undefined && v.intact && <button type="button" className="ws-text-button" onClick={() => onCreateDraft(v.version)}>{R.versions.newDraft}</button>}
                {onRestore !== undefined && v.intact && list.main.matches !== v.version && (
                  <button type="button" className="ws-text-button" onClick={() => onRestore(v.version)}>{R.versions.restore}</button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      <h4 className="ws-review-subtitle">{R.versions.main}</h4>
      <ul className="ws-review-list"><TargetRow s={list.main} onOpen={onOpen} /></ul>
      <h4 className="ws-review-subtitle">{R.versions.drafts}</h4>
      {list.drafts.length === 0 ? <p className="ws-muted">{R.versions.noDrafts}</p> : (
        <ul className="ws-review-list">{list.drafts.map((d) => <TargetRow key={d.ref} s={d} onOpen={onOpen} />)}</ul>
      )}
    </section>
  );
}
