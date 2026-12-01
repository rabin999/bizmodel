/** Approve or request changes on the exact revision shown, and the approval history. */
import { useState } from 'react';
import type { ApprovalRecord, TargetState } from '@bizmodel/collab';
import { R } from './strings';
import { shortHash, StatusTag } from './VersionHistory';
import './review.css';

export function ApprovalPanel({ state, validation, canDecide, onApprove, onRequestChanges }: {
  state: TargetState;
  /** The validation of this revision (`null` while it runs). */
  validation: { readonly errors: number; readonly warnings: number } | null;
  /** The viewer may approve (reviewer or owner; editors may not). */
  canDecide: boolean;
  /** Called with the exact revision hash the viewer saw. */
  onApprove: (hash: string, feedback: string) => Promise<void> | void;
  onRequestChanges: (hash: string, feedback: string) => Promise<void> | void;
}): React.JSX.Element {
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const hash = state.hash;
  const blocked = validation === null ? R.approval.checking : validation.errors > 0 ? R.approval.blockedErrors : state.status !== 'under-review' ? R.approval.blockedStatus : null;
  const run = async (fn: () => Promise<void> | void): Promise<void> => {
    setBusy(true);
    try {
      await fn();
      setFeedback('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ws-card ws-review" aria-label={R.approval.title}>
      <h3 className="ws-card-title">{R.approval.title}</h3>
      <div className="ws-review-row-main">
        <StatusTag status={state.status} />
        <span className="ws-muted">{R.approval.revision}</span>
        <code className="ws-id" data-hash={hash ?? ''} title={hash ?? undefined}>{shortHash(hash)}</code>
      </div>
      {validation !== null && <p className="ws-summary" data-errors={validation.errors}>{R.approval.validation(validation.errors, validation.warnings)}</p>}
      {blocked !== null && <p className="ws-note" role="status">{blocked}</p>}
      {canDecide && hash !== null && state.status !== 'approved' && (
        <form className="ws-form ws-review-form" onSubmit={(e) => e.preventDefault()}>
          <label className="ws-label">
            {R.approval.feedback}
            <textarea className="ws-input" rows={3} value={feedback} onChange={(e) => { setFeedback(e.target.value); setHint(null); }} maxLength={10000} />
          </label>
          {hint !== null && <p className="ws-review-warn" role="alert">{hint}</p>}
          <div className="ws-panel-actions">
            <button type="button" className="ws-button ws-primary" disabled={busy || blocked !== null} onClick={() => void run(() => onApprove(hash, feedback.trim()))}>{R.approval.approve}</button>
            <button
              type="button"
              className="ws-button"
              disabled={busy || state.status !== 'under-review'}
              onClick={() => {
                if (feedback.trim() === '') setHint(R.approval.needFeedback);
                else void run(() => onRequestChanges(hash, feedback.trim()));
              }}
            >
              {R.approval.requestChanges}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export function ApprovalHistory({ approvals }: { approvals: readonly ApprovalRecord[] }): React.JSX.Element {
  return (
    <section className="ws-card ws-review" aria-label={R.approval.history}>
      <h3 className="ws-card-title">{R.approval.history}</h3>
      {approvals.length === 0 ? <p className="ws-muted">{R.approval.noHistory}</p> : (
        <ol className="ws-review-list">
          {approvals.map((a) => (
            <li key={a.id} className="ws-review-row" data-decision={a.decision}>
              <div className="ws-review-row-main">
                <span className="ws-tag ws-review-mark" data-mark={a.decision === 'approved' ? 'same' : 'changed'}>{R.approval.decision[a.decision]}</span>
                {a.version !== null && <strong>{a.version}</strong>}
                <span>{R.approval.by(a.approver, a.role)}</span>
                <span className="ws-muted">{a.at}</span>
              </div>
              <div className="ws-muted ws-review-meta">
                <code className="ws-id" title={a.hash}>{shortHash(a.hash)}</code>
                <span>{R.approval.validation(a.validation.errors, a.validation.warnings)}</span>
                <code className="ws-id" title={a.validation.reportHash}>{R.approval.report(shortHash(a.validation.reportHash))}</code>
              </div>
              {a.feedback !== '' && <p className="ws-review-text">“{a.feedback}”</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
