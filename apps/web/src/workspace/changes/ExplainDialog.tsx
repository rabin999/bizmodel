/**
 * The explanation before a staged change set is applied to a draft: what changes, what it
 * affects, how the approved scenarios behave now, and validation. The same dialog serves the
 * person's own edits and the assistant's `apply_changes` (its confirm callback). Apply writes the
 * exact content explained; nothing is applied without this dialog.
 */
import { useEffect, useRef } from 'react';
import { explanationText, type Explanation } from '@bizmodel/agent';
import { Icon } from '../Icon';
import { W } from '../words';

export type ExplainChoice = 'apply' | 'keep' | 'discard';

export function ExplainDialog({ explanation, busy = false, onChoose }: {
  explanation: Explanation;
  busy?: boolean;
  onChoose: (choice: ExplainChoice) => void;
}): React.JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const d = ref.current;
    opener.current = document.activeElement;
    if (d !== null && !d.open) {
      if (typeof d.showModal === 'function') {
        try { d.showModal(); } catch { d.setAttribute('open', ''); }
      } else d.setAttribute('open', '');
    }
    d?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
    };
  }, []);
  const e = explanation;
  const r = e.regression.summary;
  return (
    <dialog ref={ref} className="ws-dialog" aria-labelledby="ws-explain-title" aria-describedby="ws-explain-intro"
      onCancel={(ev) => { ev.preventDefault(); onChoose('keep'); }}>
      <div className="ws-dialog-body">
        <header className="ws-dialog-head">
          <h2 id="ws-explain-title" className="ws-dialog-title">{W.explain.title}</h2>
          <button type="button" className="ws-icon-button" aria-label={W.explain.keep} title={W.explain.keep} onClick={() => onChoose('keep')}><Icon name="close" /></button>
        </header>
        <p id="ws-explain-intro" className="ws-muted">{W.explain.intro(e.draft, e.against)}</p>

        <p className="ws-verdict" data-ok={e.preservesApprovedBehaviour ? 'true' : 'false'} role="status">
          <Icon name={e.preservesApprovedBehaviour ? 'check' : 'alert'} />
          {e.preservesApprovedBehaviour ? W.explain.preserved : W.explain.notPreserved}
        </p>

        <section aria-label={W.explain.changes}>
          <h3 className="ws-subtitle">{W.explain.changes}</h3>
          <ul className="ws-plain-list ws-explain-list">
            {e.changes.map((c) => (
              <li key={`${c.kind}-${c.id}`}>
                <span className="ws-tag ws-review-change" data-change={c.change}>{c.change}</span>
                <span className="ws-explain-name">{c.name}</span>
                <span className="ws-muted ws-small">{c.kind}</span>
                {c.fields.length > 0 && <span className="ws-muted ws-small"> · {c.fields.join(', ')}</span>}
              </li>
            ))}
          </ul>
        </section>

        <section aria-label={W.explain.impact}>
          <h3 className="ws-subtitle">{W.explain.impact}</h3>
          {e.impact.modules.length === 0 && e.impact.processes.length === 0
            ? <p className="ws-muted">{W.explain.noImpact}</p>
            : (
              <ul className="ws-plain-list ws-explain-list">
                {e.impact.modules.map((m) => (
                  <li key={m.id}><span className="ws-tag ws-review-reach" data-reach={m.direct ? 'direct' : 'indirect'}>{m.direct ? W.explain.direct : W.explain.indirect}</span>
                    <span className="ws-explain-name">{m.name}</span><span className="ws-muted ws-small">{W.explain.modules}</span></li>
                ))}
                {e.impact.processes.map((p) => (
                  <li key={p.id}><span className="ws-tag ws-review-reach" data-reach={p.direct ? 'direct' : 'indirect'}>{p.direct ? W.explain.direct : W.explain.indirect}</span>
                    <span className="ws-explain-name">{p.name}</span><span className="ws-muted ws-small">{p.why}</span></li>
                ))}
              </ul>
            )}
          {e.impact.problems.length > 0 && (
            <>
              <h4 className="ws-review-subtitle">{W.explain.problems}</h4>
              <ul className="ws-plain-list">{e.impact.problems.map((p, i) => <li key={`${p.code}-${i}`}><code className="ws-id">{p.code}</code> {p.message}</li>)}</ul>
            </>
          )}
        </section>

        <section aria-label={W.explain.regression}>
          <h3 className="ws-subtitle">{W.explain.regression}</h3>
          <p className="ws-muted">{W.explain.regressionSummary(r.run, r.regressions, r.changed)}</p>
          {e.regression.scenarios.length > 0 && (
            <ul className="ws-review-list">
              {e.regression.scenarios.map((s) => (
                <li key={s.scenario} className="ws-review-row" data-regression={s.regression ? 'true' : undefined}>
                  <div className="ws-review-row-main">
                    <span className="ws-tag ws-review-mark" data-mark={s.regression ? 'regression' : 'changed'}>
                      {s.regression ? W.explain.regressionMark : s.expectationChanged ? W.explain.editedMark : W.explain.changedMark}
                    </span>
                    <strong className="ws-ellipsis">{s.name}</strong>
                  </div>
                  <div className="ws-review-pair">
                    <span><span className="ws-muted">{W.explain.before}: </span>{s.before}</span>
                    <span><span className="ws-muted">{W.explain.after}: </span>{s.after}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="ws-summary" data-errors={e.validation.errors}>{W.explain.validation(e.validation.errors, e.validation.warnings)}</p>
        <details className="ws-details">
          <summary>{W.explain.fullText}</summary>
          <pre className="ws-code ws-explain-text">{explanationText(e).join('\n')}</pre>
        </details>
      </div>
      <footer className="ws-dialog-foot">
        <button type="button" className="ws-button ws-danger" disabled={busy} onClick={() => onChoose('discard')}>{W.explain.discard}</button>
        <span className="ws-grow" />
        <button type="button" className="ws-button" disabled={busy} onClick={() => onChoose('keep')}>{W.explain.keep}</button>
        <button type="button" className="ws-button ws-primary" disabled={busy} data-autofocus onClick={() => onChoose('apply')}>{W.explain.apply}</button>
      </footer>
    </dialog>
  );
}
