/** What a change affects: modules, processes and other objects, directly or indirectly. */
import type { AffectedItem, ImpactResult } from '@bizmodel/collab';
import { TechId } from '../common';
import { R } from './strings';
import './review.css';

function Reach({ item }: { item: AffectedItem }): React.JSX.Element {
  const label = item.reason === 'changed' ? R.compare.change[item.change ?? 'modified'] : item.reason === 'data' ? R.impact.viaData : item.direct ? R.impact.direct : R.impact.indirect;
  return <span className="ws-tag ws-review-reach" data-reach={item.reason === 'changed' ? 'changed' : item.direct ? 'direct' : 'indirect'}>{label}</span>;
}

function ItemRow({ item }: { item: AffectedItem }): React.JSX.Element {
  return (
    <li className="ws-review-row" data-id={item.id} data-reason={item.reason}>
      <div className="ws-review-row-main">
        <Reach item={item} />
        <strong className="ws-ellipsis">{item.name}</strong>
        <TechId id={item.id} />
      </div>
      {item.reason !== 'changed' && <div className="ws-muted ws-review-meta ws-review-via" title={item.via.join(' → ')}>{item.explanation}</div>}
    </li>
  );
}

export function ImpactList({ impact }: { impact: ImpactResult }): React.JSX.Element {
  const others = impact.affected.filter((i) => i.kind !== 'process');
  const problems = impact.problems.filter((p) => p.kind !== 'other');
  return (
    <section className="ws-card ws-review" aria-label={R.impact.title}>
      <h3 className="ws-card-title">{R.impact.title}</h3>
      <p className="ws-muted">{R.impact.against(impact.target, impact.against)}</p>

      <h4 className="ws-review-subtitle">{R.impact.modules}</h4>
      <ul className="ws-review-list" aria-label={R.impact.modules}>
        {impact.modules.map((m) => (
          <li key={m.id} className="ws-review-row" data-module={m.id}>
            <div className="ws-review-row-main">
              <span className="ws-tag ws-review-reach" data-reach={m.direct ? 'direct' : 'indirect'}>{m.direct ? R.impact.direct : R.impact.indirect}</span>
              <strong>{m.name}</strong>
              <TechId id={m.id} />
            </div>
            <div className="ws-muted ws-review-meta">{m.processes.map((p) => impact.processes.find((x) => x.id === p)?.name ?? p).join(', ')}</div>
          </li>
        ))}
      </ul>

      <h4 className="ws-review-subtitle">{R.impact.processes}</h4>
      {impact.processes.length === 0 ? <p className="ws-muted">{R.impact.none}</p> : (
        <ul className="ws-review-list" aria-label={R.impact.processes}>{impact.processes.map((p) => <ItemRow key={p.key} item={p} />)}</ul>
      )}

      <details className="ws-details">
        <summary>{R.impact.other} ({others.length})</summary>
        <ul className="ws-review-list">{others.map((i) => <ItemRow key={i.key} item={i} />)}</ul>
      </details>

      <h4 className="ws-review-subtitle">{R.impact.problems}</h4>
      {problems.length === 0 ? <p className="ws-muted">{R.impact.noProblems}</p> : (
        <ul className="ws-review-list" aria-label={R.impact.problems}>
          {problems.map((p, n) => (
            <li key={`${p.issue.code}-${n}`} className="ws-card ws-issue" data-severity={p.issue.severity}>
              <header className="ws-card-head">
                <span className="ws-tag" data-severity={p.issue.severity}>{p.issue.severity}</span>
                {p.new && <span className="ws-tag">{R.impact.isNew}</span>}
                <code className="ws-id">{p.issue.code}</code>
              </header>
              <p>{p.issue.message}</p>
              <p className="ws-suggestion">{p.issue.fix}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
