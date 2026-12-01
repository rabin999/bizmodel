/** The approved scenarios re-run on the change: before and after, per scenario. */
import type { RegressResult, ScenarioOutcome, ScenarioRegression } from '@bizmodel/collab';
import { TechId } from '../common';
import { R } from './strings';
import './review.css';

function Outcome({ o, label }: { o: ScenarioOutcome | null; label: string }): React.JSX.Element {
  return (
    <div className="ws-review-outcome">
      <span className="ws-muted">{label}</span>
      {o === null ? <span>{R.regress.removed}</span> : (
        <span>
          {o.outcome}{o.failureCode === null ? '' : ` (${o.failureCode})`} · <span data-passed={String(o.passed)}>{o.passed ? R.regress.met : R.regress.notMet}</span>
        </span>
      )}
    </div>
  );
}

function mark(s: ScenarioRegression): 'regression' | 'added' | 'changed' | 'same' {
  return s.regression ? 'regression' : s.selected === 'new' ? 'added' : s.changed ? 'changed' : 'same';
}

export function RegressionResults({ report }: { report: RegressResult }): React.JSX.Element {
  const m = report.summary;
  const order = { regression: 0, changed: 1, added: 2, same: 3 } as const;
  const rows = [...report.scenarios].sort((a, b) => order[mark(a)] - order[mark(b)]);
  return (
    <section className="ws-card ws-review" aria-label={R.regress.title}>
      <h3 className="ws-card-title">{R.regress.title}</h3>
      <p className="ws-summary" role="status" data-regressions={m.regressions}>{R.regress.summary(m.run, m.changed, m.regressions, m.skipped)}</p>
      {m.regressions === 0 && m.changed === 0 && <p className="ws-note">{R.regress.clean}</p>}
      <ul className="ws-review-list">
        {rows.map((s) => {
          const k = mark(s);
          return (
            <li key={s.scenario} className="ws-review-row" data-scenario={s.scenario} data-mark={k}>
              <div className="ws-review-row-main">
                <span className="ws-tag ws-review-mark" data-mark={k}>{k === 'regression' ? R.regress.regression : k === 'added' ? R.regress.added : k === 'changed' ? R.regress.changed : R.regress.same}</span>
                <strong className="ws-ellipsis">{s.name}</strong>
                <TechId id={s.scenario} />
              </div>
              <div className="ws-review-pair">
                {s.selected !== 'new' && <Outcome o={s.before} label={R.regress.before} />}
                <Outcome o={s.after} label={R.regress.after} />
              </div>
              {s.expectationChanged && <p className="ws-muted">{R.regress.edited}</p>}
              {k !== 'same' && k !== 'added' && s.changes.length > 0 && (
                <ul className="ws-plain-list ws-muted">{s.changes.map((c) => <li key={c}>{c}</li>)}</ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
