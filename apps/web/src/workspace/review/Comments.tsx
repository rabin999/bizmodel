/** Comments and change requests on a step, rule or scenario, by stable id. */
import { useState } from 'react';
import type { CommentAnchor, CommentRecord } from '@bizmodel/collab';
import { R } from './strings';
import { shortHash } from './VersionHistory';
import './review.css';

/** Something a comment can be attached to: a catalog object, a process, or a step of a process. */
export interface AnchorOption {
  readonly anchor: CommentAnchor;
  readonly label: string;
}

export function anchorKey(a: CommentAnchor): string {
  return a.object ?? (a.process === undefined ? '' : `${a.process}${a.element === undefined ? '' : `#${a.element}`}`);
}

export function CommentsPanel({ comments, anchors, onAdd }: {
  comments: readonly CommentRecord[];
  /** What can be commented on (omit `onAdd` for a read-only list). */
  anchors: readonly AnchorOption[];
  onAdd?: (anchor: CommentAnchor, text: string, kind: 'comment' | 'change-request') => Promise<void> | void;
}): React.JSX.Element {
  const [on, setOn] = useState('');
  const [text, setText] = useState('');
  const [request, setRequest] = useState(false);
  const [busy, setBusy] = useState(false);
  const labelOf = (a: CommentAnchor): string => anchors.find((x) => anchorKey(x.anchor) === anchorKey(a))?.label ?? (anchorKey(a) || R.comments.whole);
  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (onAdd === undefined || text.trim() === '') return;
    setBusy(true);
    try {
      await onAdd(anchors.find((x) => anchorKey(x.anchor) === on)?.anchor ?? {}, text.trim(), request ? 'change-request' : 'comment');
      setText('');
      setRequest(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ws-card ws-review" aria-label={R.comments.title}>
      <h3 className="ws-card-title">{R.comments.title}</h3>
      {comments.length === 0 ? <p className="ws-muted">{R.comments.none}</p> : (
        <ul className="ws-review-list" aria-label={R.comments.title}>
          {comments.map((c) => (
            <li key={c.id} className="ws-review-row" data-kind={c.kind}>
              <div className="ws-review-row-main">
                {c.kind === 'change-request' && <span className="ws-tag ws-review-mark" data-mark="changed">{R.comments.request}</span>}
                <strong>{c.author}</strong>
                <span className="ws-muted">{c.at}</span>
              </div>
              <p className="ws-review-text">{c.text}</p>
              <div className="ws-muted ws-review-meta">
                <span>{R.comments.on}: {labelOf(c.anchor)}</span>
                <code className="ws-id" title={c.revision}>{R.comments.rev(shortHash(c.revision))}</code>
              </div>
            </li>
          ))}
        </ul>
      )}
      {onAdd !== undefined && (
        <form className="ws-form ws-review-form" onSubmit={(e) => void submit(e)}>
          <label className="ws-label">
            {R.comments.on}
            <select className="ws-input" value={on} onChange={(e) => setOn(e.target.value)}>
              <option value="">{R.comments.whole}</option>
              {anchors.map((a) => <option key={anchorKey(a.anchor)} value={anchorKey(a.anchor)}>{a.label}</option>)}
            </select>
          </label>
          <label className="ws-label">
            {R.comments.text}
            <textarea className="ws-input" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={10000} />
          </label>
          <label className="ws-check">
            <input type="checkbox" checked={request} onChange={(e) => setRequest(e.target.checked)} /> {R.comments.changeRequest}
          </label>
          <button type="submit" className="ws-button ws-primary" disabled={busy || text.trim() === ''}>{R.comments.add}</button>
        </form>
      )}
    </section>
  );
}
