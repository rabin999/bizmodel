/**
 * Regression (EXT-09): re-run the scenarios of the base (approved) model on the head model and
 * report, per scenario, what its outcome was before and what it is now. A regression is a
 * scenario that met its expectation before and does not now (or was removed).
 */
import { checkScenario, RunSetupError, type BusinessModel, type StoreSnapshot } from '@bizmodel/exec';
import { comparePaths } from './canonical.js';
import type { ImpactReport } from './impact.js';

export interface ScenarioOutcome {
  readonly outcome: string;
  readonly failureCode: string | null;
  readonly passed: boolean;
  readonly mismatches: readonly string[];
  readonly steps: number;
  /** `setup-error` runs only: why the run could not start. */
  readonly setupError?: string;
}

export interface ScenarioRegression {
  readonly scenario: string;
  readonly name: string;
  readonly process: string;
  /** `relevant`: its process is affected by the change; `all`: run because every scenario was asked for. */
  readonly selected: 'relevant' | 'all' | 'new';
  readonly before: ScenarioOutcome | null;
  readonly after: ScenarioOutcome | null;
  /** The outcome, failure code, visited path, final case or final store differ. */
  readonly changed: boolean;
  /** What differs, in words. */
  readonly changes: readonly string[];
  /** The scenario's expected outcome was edited in the head. */
  readonly expectationChanged: boolean;
  /** It met its expectation before and does not now, or it was removed. */
  readonly regression: boolean;
}

export interface RegressionReport {
  readonly scenarios: readonly ScenarioRegression[];
  readonly summary: { readonly run: number; readonly changed: number; readonly regressions: number; readonly unchanged: number; readonly added: number; readonly skipped: number };
}

interface Ran {
  outcome: ScenarioOutcome;
  visited: readonly string[];
  case: unknown;
  store: StoreSnapshot | null;
}

function run(model: BusinessModel, id: string): Ran {
  try {
    const c = checkScenario(model, id);
    return {
      outcome: { outcome: c.result.outcome, failureCode: c.result.failure?.code ?? null, passed: c.passed, mismatches: c.mismatches, steps: c.result.steps },
      visited: c.result.visited,
      case: c.result.case,
      store: c.result.store,
    };
  } catch (e) {
    const message = e instanceof RunSetupError ? `${e.code}: ${e.message}` : (e as Error).message;
    return { outcome: { outcome: 'setup-error', failureCode: e instanceof RunSetupError ? e.code : null, passed: false, mismatches: [message], steps: 0, setupError: message }, visited: [], case: {}, store: null };
  }
}

function storeChanges(a: StoreSnapshot | null, b: StoreSnapshot | null): string[] {
  if (a === null || b === null) return [];
  const out: string[] = [];
  const entities = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(comparePaths);
  for (const e of entities) {
    const x = a[e] ?? {};
    const y = b[e] ?? {};
    for (const id of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort(comparePaths)) {
      const before = x[id];
      const after = y[id];
      if (before === undefined) out.push(`store ${e}/${id}: now created`);
      else if (after === undefined) out.push(`store ${e}/${id}: no longer created`);
      else {
        for (const k of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort(comparePaths)) {
          if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out.push(`store ${e}/${id}.${k}: ${JSON.stringify(before[k])} → ${JSON.stringify(after[k])}`);
        }
      }
    }
  }
  return out;
}

export interface RegressOptions {
  /** Run every base scenario, not only those of affected processes (default false). */
  readonly all?: boolean;
  /** The impact report of the change; without it every scenario is relevant. */
  readonly impact?: ImpactReport;
}

export function regress(base: BusinessModel, head: BusinessModel, options: RegressOptions = {}): RegressionReport {
  const affectedProcesses = options.impact === undefined ? undefined : new Set(options.impact.processes.map((p) => p.id));
  const affectedScenarios = options.impact === undefined ? undefined : new Set(options.impact.scenarios.map((s) => s.id));
  const out: ScenarioRegression[] = [];
  let skipped = 0;
  for (const [id, s] of [...base.catalog.scenarios].sort((x, y) => comparePaths(x[0], y[0]))) {
    const relevant = affectedProcesses === undefined || affectedProcesses.has(s.process) || affectedScenarios!.has(id);
    if (!relevant && options.all !== true) {
      skipped++;
      continue;
    }
    const b = run(base, id);
    const h = head.catalog.scenarios.get(id);
    if (h === undefined) {
      out.push({ scenario: id, name: s.name, process: s.process, selected: relevant ? 'relevant' : 'all', before: b.outcome, after: null, changed: true, changes: ['scenario removed'], expectationChanged: false, regression: b.outcome.passed });
      continue;
    }
    const a = run(head, id);
    const changes: string[] = [];
    if (b.outcome.outcome !== a.outcome.outcome) changes.push(`outcome: ${b.outcome.outcome} → ${a.outcome.outcome}`);
    if (b.outcome.failureCode !== a.outcome.failureCode) changes.push(`failure code: ${b.outcome.failureCode ?? 'none'} → ${a.outcome.failureCode ?? 'none'}`);
    if (JSON.stringify(b.visited) !== JSON.stringify(a.visited)) {
      const added = a.visited.filter((v) => !b.visited.includes(v));
      const gone = b.visited.filter((v) => !a.visited.includes(v));
      changes.push(`path: ${added.length > 0 ? `now visits ${[...new Set(added)].join(', ')}` : ''}${added.length > 0 && gone.length > 0 ? '; ' : ''}${gone.length > 0 ? `no longer visits ${[...new Set(gone)].join(', ')}` : ''}${added.length === 0 && gone.length === 0 ? 'same elements, different order or count' : ''}`);
    }
    if (JSON.stringify(b.case) !== JSON.stringify(a.case)) changes.push('final case data differs');
    changes.push(...storeChanges(b.store, a.store));
    if (b.outcome.passed !== a.outcome.passed) changes.push(`expectation: ${b.outcome.passed ? 'met' : 'not met'} → ${a.outcome.passed ? 'met' : 'not met'}`);
    const expectationChanged = JSON.stringify(s.expected) !== JSON.stringify(h.expected);
    out.push({
      scenario: id,
      name: h.name,
      process: h.process,
      selected: relevant ? 'relevant' : 'all',
      before: b.outcome,
      after: a.outcome,
      changed: changes.length > 0,
      changes,
      expectationChanged,
      regression: b.outcome.passed && !a.outcome.passed,
    });
  }
  for (const [id, s] of [...head.catalog.scenarios].sort((x, y) => comparePaths(x[0], y[0]))) {
    if (base.catalog.scenarios.has(id)) continue;
    const a = run(head, id);
    out.push({ scenario: id, name: s.name, process: s.process, selected: 'new', before: null, after: a.outcome, changed: true, changes: ['new scenario'], expectationChanged: false, regression: false });
  }
  const existing = out.filter((s) => s.selected !== 'new');
  return {
    scenarios: out,
    summary: {
      run: out.length,
      changed: existing.filter((s) => s.changed).length,
      regressions: out.filter((s) => s.regression).length,
      unchanged: existing.filter((s) => !s.changed).length,
      added: out.length - existing.length,
      skipped,
    },
  };
}
