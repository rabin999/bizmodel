/** A draft compared with an approved version, by stable id (renames shown as renames). */
import type { DiffResult, ModelChange } from '@bizmodel/collab';
import { EmptyState, TechId } from '../common';
import { R } from './strings';
import './review.css';

const KIND_ORDER = ['module', 'process', 'entity', 'state-machine', 'rule', 'process-binding', 'scenario', 'manifest', 'foreign', 'file'];
const KIND_LABEL: Record<string, string> = {
  module: 'Modules',
  process: 'Processes',
  entity: 'Entities',
  'state-machine': 'State machines',
  rule: 'Rules',
  'process-binding': 'Process behaviour',
  scenario: 'Scenarios',
  manifest: 'Project',
  foreign: 'Other catalog objects',
  file: 'Files',
};

function ChangeItem({ c }: { c: ModelChange }): React.JSX.Element {
  return (
    <li className="ws-review-row" data-key={c.key} data-change={c.change}>
      <div className="ws-review-row-main">
        <span className="ws-tag ws-review-change" data-change={c.change}>{R.compare.change[c.change]}</span>
        <strong className="ws-ellipsis">{c.name}</strong>
        <TechId id={c.id} />
      </div>
      <div className="ws-muted ws-review-meta">
        {c.renamed && c.previousName !== undefined && <span>{R.compare.renamed(c.previousName)}</span>}
        {c.change === 'modified' && <span>{c.layoutOnly === true ? R.compare.layoutOnly : R.compare.fields(c.fields)}</span>}
      </div>
      {c.elements !== undefined && c.elements.length > 0 && (
        <details className="ws-details" open>
          <summary>{R.compare.steps}</summary>
          <ul className="ws-plain-list">
            {c.elements.map((e) => (
              <li key={`${e.kind}-${e.id}`} data-element={e.id}>
                {R.compare.change[e.change]}: {e.name === '' ? e.id : e.name}
                {e.renamed && e.previousName !== undefined && <> ({R.compare.renamed(e.previousName)})</>}
                {e.change === 'modified' && !e.renamed && <> ({e.fields.join(', ')})</>}
                <TechId id={e.id} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

export function CompareView({ diff }: { diff: DiffResult }): React.JSX.Element {
  const s = diff.summary;
  const groups = KIND_ORDER.map((k) => [k, diff.changes.filter((c) => c.kind === k)] as const).filter(([, list]) => list.length > 0);
  return (
    <section className="ws-card ws-review" aria-label={R.compare.title(diff.from, diff.to)}>
      <h3 className="ws-card-title">{R.compare.title(diff.from, diff.to)}</h3>
      {diff.changes.length === 0 ? <EmptyState icon="check" title={R.compare.none} /> : (
        <>
          <p className="ws-summary" role="status">{R.compare.summary(s.added, s.removed, s.modified, s.renamed)}</p>
          {groups.map(([kind, list]) => (
            <div key={kind} className="ws-review-group">
              <h4 className="ws-review-subtitle">{KIND_LABEL[kind] ?? kind}</h4>
              <ul className="ws-review-list">{list.map((c) => <ChangeItem key={c.key} c={c} />)}</ul>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
