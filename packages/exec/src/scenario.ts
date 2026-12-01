/**
 * Running a stored scenario and comparing the result with its expected outcome.
 */
import type { Json } from '@bizmodel/model';
import type { BusinessModel } from './project.js';
import { createRun, type RunOptions } from './run.js';
import type { RunResult } from './trace.js';

export interface ScenarioCheck {
  readonly scenario: string;
  readonly result: RunResult;
  /** `true` when the scenario has no expectation or every expectation holds. */
  readonly passed: boolean;
  /** One line per expectation that does not hold. */
  readonly mismatches: readonly string[];
}

function show(v: Json | undefined): string {
  return v === undefined ? 'nothing' : JSON.stringify(v);
}

/** Compares expected JSON with actual JSON; numbers compare by decimal text (`10` = `"10"`). */
function same(expected: Json, actual: Json | undefined): boolean {
  if (actual === undefined) return false;
  if (typeof expected === 'number') return typeof actual === 'string' && actual === String(expected);
  return JSON.stringify(expected) === JSON.stringify(actual);
}

export function checkScenario(model: BusinessModel, scenarioId: string, options: RunOptions = {}): ScenarioCheck {
  const s = model.catalog.scenarios.get(scenarioId);
  const result = createRun(model, scenarioId, options).runToEnd();
  const mismatches: string[] = [];
  const e = s?.expected;
  if (e !== undefined) {
    if (result.outcome !== e.outcome) {
      mismatches.push(`outcome: expected ${e.outcome}, got ${result.outcome}${result.failure === null ? '' : ` (${result.failure.code}: ${result.failure.message})`}`);
    }
    if (e.failureCode !== undefined && result.failure?.code !== e.failureCode) {
      mismatches.push(`failure code: expected ${e.failureCode}, got ${result.failure?.code ?? 'none'}`);
    }
    for (const id of e.visited ?? []) {
      if (!result.visited.includes(id)) mismatches.push(`visited: element ${id} was not executed`);
    }
    for (const [k, v] of Object.entries(e.case ?? {})) {
      if (!same(v, result.case[k])) mismatches.push(`case.${k}: expected ${show(v)}, got ${show(result.case[k])}`);
    }
    for (const [entity, records] of Object.entries(e.store ?? {})) {
      const table = result.store[entity] ?? {};
      for (const [id, fields] of Object.entries(records)) {
        const actual = Object.prototype.hasOwnProperty.call(table, id) ? table[id] : undefined;
        if (fields === null) {
          if (actual !== undefined) mismatches.push(`store ${entity}/${id}: expected no record, but it exists`);
          continue;
        }
        if (actual === undefined) {
          mismatches.push(`store ${entity}/${id}: expected a record, found none`);
          continue;
        }
        for (const [k, v] of Object.entries(fields)) {
          if (!same(v, actual[k])) mismatches.push(`store ${entity}/${id}.${k}: expected ${show(v)}, got ${show(actual[k])}`);
        }
      }
    }
  }
  return { scenario: scenarioId, result, passed: mismatches.length === 0, mismatches };
}
