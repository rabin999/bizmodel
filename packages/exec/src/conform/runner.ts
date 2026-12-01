/**
 * The conformance runner (EXT-13): derives the acceptance cases of a project, sends each one to an
 * implementation through an adapter, compares what comes back with what the model expects, and
 * writes a readable report and a JSON report. It states what was executed; it never claims the
 * implementation is correct beyond the cases run.
 */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ActualResultSchema, CHECKS, compareCase, type AcceptanceCase, type CaseComparison, type Check, type SkippedScenario } from '../contract/acceptance.js';
import { buildContract } from '../contract/bundle.js';
import { canonicalJson } from '../contract/canonical.js';
import type { BusinessModel } from '../project.js';
import { AdapterError, type Adapter } from './adapters.js';

export interface ConformOptions {
  /** Only these scenarios (default: every scenario with an acceptance case). */
  readonly scenarios?: readonly string[];
  /** Only the scenarios of this module. */
  readonly module?: string;
  readonly checks?: readonly Check[];
  /** What is being checked against, in words (e.g. `v1 (sha256 …)`); shown in the report. */
  readonly source?: string;
}

export interface CaseRun {
  readonly case: string;
  readonly name: string;
  readonly process: string;
  readonly status: 'pass' | 'fail' | 'error';
  /** Adapter problem (timeout, size, exit code, not JSON, wrong shape). */
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly comparison: CaseComparison | null;
}

export interface ConformanceReport {
  readonly conformanceFormat: 1;
  readonly project: string;
  /** The model checked against (e.g. an approved version and its content hash), when given. */
  readonly source: string | null;
  readonly modelHash: string;
  readonly adapter: { readonly kind: string; readonly description: string };
  readonly checks: readonly Check[];
  readonly selection: { readonly scenarios: readonly string[] | null; readonly module: string | null };
  readonly summary: { readonly cases: number; readonly passed: number; readonly failed: number; readonly errors: number; readonly skipped: number };
  readonly cases: readonly CaseRun[];
  readonly skipped: readonly SkippedScenario[];
  readonly statement: string;
}

export class ConformSetupError extends Error {
  override readonly name = 'ConformSetupError';
}

async function runOne(adapter: Adapter, k: AcceptanceCase, checks: readonly Check[]): Promise<CaseRun> {
  const base = { case: k.id, name: k.name, process: k.process };
  let text: string;
  try {
    text = await adapter.send(canonicalJson(k));
  } catch (e) {
    const code = e instanceof AdapterError ? e.code : 'E-ADAPTER';
    return { ...base, status: 'error', error: { code, message: (e as Error).message }, comparison: null };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    const shown = text.length > 200 ? `${text.slice(0, 200)}…` : text;
    return { ...base, status: 'error', error: { code: 'E-ADAPTER-JSON', message: `the result is not JSON: ${JSON.stringify(shown)}` }, comparison: null };
  }
  const parsed = ActualResultSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return { ...base, status: 'error', error: { code: 'E-RESULT-SHAPE', message: `the result does not match actual-result.schema.json: ${detail}` }, comparison: null };
  }
  const comparison = compareCase(k, parsed.data, checks);
  return { ...base, status: comparison.passed ? 'pass' : 'fail', error: null, comparison };
}

export async function runConformance(model: BusinessModel, adapter: Adapter, options: ConformOptions = {}): Promise<ConformanceReport> {
  const { bundle, cases } = await buildContract(model, options.source === undefined ? {} : { source: options.source });
  const skipped: SkippedScenario[] = bundle.scenarios.filter((s) => s.skipped !== null).map((s) => ({ scenario: s.id, reason: s.skipped! }));
  const checks = options.checks ?? CHECKS;
  for (const s of options.scenarios ?? []) {
    if (!model.catalog.scenarios.has(s)) throw new ConformSetupError(`unknown scenario ${s}; known: ${[...model.catalog.scenarios.keys()].join(', ') || 'none'}`);
  }
  if (options.module !== undefined && !model.catalog.modules.has(options.module)) {
    throw new ConformSetupError(`unknown module ${options.module}; known: ${[...model.catalog.modules.keys()].join(', ')}`);
  }
  const wanted = (id: string, module: string): boolean => (options.scenarios === undefined || options.scenarios.includes(id)) && (options.module === undefined || module === options.module);
  const selected = cases.filter((k) => wanted(k.id, k.module));
  const skippedSel = skipped.filter((s) => wanted(s.scenario, model.catalog.scenarios.get(s.scenario)?.module ?? ''));
  const runs: CaseRun[] = [];
  // One at a time, in id order: implementations may share state between cases.
  for (const k of selected) runs.push(await runOne(adapter, k, checks));
  const passed = runs.filter((r) => r.status === 'pass').length;
  const failed = runs.filter((r) => r.status === 'fail').length;
  const errors = runs.filter((r) => r.status === 'error').length;
  return {
    conformanceFormat: 1,
    project: model.name,
    source: options.source ?? null,
    modelHash: bundle.modelHash,
    adapter: { kind: adapter.kind, description: adapter.description },
    checks,
    selection: { scenarios: options.scenarios ?? null, module: options.module ?? null },
    summary: { cases: runs.length, passed, failed, errors, skipped: skippedSel.length },
    cases: runs,
    skipped: skippedSel,
    statement:
      `Executed ${runs.length} acceptance case(s) derived from the scenarios of ${options.source ?? 'the model'} against ${adapter.description}; compared: ${checks.join(', ')}. ` +
      `${passed} passed, ${failed} failed, ${errors} could not be checked. This shows how the implementation behaved on these cases only; ` +
      'it does not prove the implementation correct.',
  };
}

export function conformanceText(r: ConformanceReport): string {
  const lines: string[] = [];
  lines.push(`# Conformance report: ${r.project}`);
  lines.push('');
  if (r.source !== null) lines.push(`Model: ${r.source}`);
  lines.push(`Model hash: ${r.modelHash}`);
  lines.push(`Executed: ${r.adapter.description}`);
  lines.push(`Checks: ${r.checks.join(', ')}`);
  if (r.selection.module !== null) lines.push(`Module: ${r.selection.module}`);
  if (r.selection.scenarios !== null) lines.push(`Scenarios: ${r.selection.scenarios.join(', ')}`);
  lines.push('');
  const s = r.summary;
  lines.push(`Result: ${s.cases} case(s): ${s.passed} passed, ${s.failed} failed, ${s.errors} error(s)${s.skipped > 0 ? `; ${s.skipped} scenario(s) without a case` : ''}.`);
  lines.push(s.failed + s.errors === 0 && s.cases > 0 ? 'Verdict: CONFORMS on these cases.' : s.cases === 0 ? 'Verdict: NOTHING RUN.' : 'Verdict: DOES NOT CONFORM.');
  lines.push('');
  for (const c of r.cases) {
    lines.push(`- ${c.status.toUpperCase()} ${c.case} (${c.name}; process ${c.process})`);
    if (c.error !== null) lines.push(`    ${c.error.code}: ${c.error.message}`);
    for (const m of c.comparison?.mismatches ?? []) lines.push(`    [${m.check}] ${m.message}`);
  }
  for (const k of r.skipped) lines.push(`- SKIPPED ${k.scenario}: ${k.reason}`);
  lines.push('');
  lines.push(r.statement);
  return `${lines.join('\n')}\n`;
}

/** Writes `conformance-report.json` and `conformance-report.md` into `dir`. */
export async function writeConformanceReport(dir: string, r: ConformanceReport): Promise<{ json: string; text: string }> {
  await mkdir(dir, { recursive: true });
  const json = join(dir, 'conformance-report.json');
  const text = join(dir, 'conformance-report.md');
  for (const [path, body] of [
    [json, canonicalJson(r)],
    [text, conformanceText(r)],
  ] as const) {
    const tmp = `${path}.tmp-${process.pid}`;
    await writeFile(tmp, body, 'utf8');
    await rename(tmp, path);
  }
  return { json, text };
}
