/**
 * `bizmodel` command line:
 *
 *   bizmodel exec <project> <scenario> [--json]   run one stored scenario, print the trace
 *   bizmodel check <project> [--json]             validate the project (bounded exploration)
 *   bizmodel export-contract <project> --out <dir>
 *       the portable contract: contract.json, its JSON Schema, one acceptance case per scenario
 *   bizmodel conform <project> --adapter cmd:"<command>"|http(s)://… [--scenario <id>]… [--module <id>]
 *       [--checks outcome,decisions,transitions,data,outputs] [--timeout <ms>] [--max-output <bytes>]
 *       [--out <dir>] [--json]
 *       run the acceptance cases against an implementation; exit 1 on any mismatch or adapter error
 *
 * Exit codes: 0 ok; 1 the scenario did not meet its expectation / the check found errors;
 * 2 usage or setup error.
 */
import { RunSetupError } from './run.js';
import { checkScenario } from './scenario.js';
import { validateProject } from './validate.js';
import { loadBusinessProject } from './node.js';
import { buildContract } from './contract/bundle.js';
import { CHECKS, type Check } from './contract/acceptance.js';
import { writeContract } from './conform/export-node.js';
import { AdapterError, adapterFromSpec, DEFAULT_LIMITS } from './conform/adapters.js';
import { ConformSetupError, conformanceText, runConformance, writeConformanceReport } from './conform/runner.js';
import type { TraceStep } from './trace.js';
import type { Json } from '@bizmodel/model';

const USAGE = `usage:
  bizmodel exec <project> <scenario> [--json]
  bizmodel check <project> [--json]
  bizmodel export-contract <project> --out <dir>
  bizmodel conform <project> --adapter cmd:"<command>"|http(s)://… [--scenario <id>]… [--module <id>]
                   [--checks ${CHECKS.join(',')}] [--timeout <ms>] [--max-output <bytes>] [--out <dir>] [--json]`;

class UsageError extends Error {}

/** `--name value` options; flags listed in `flags` take no value. Repeated options keep every value. */
function parseOptions(argv: readonly string[], known: readonly string[], flags: readonly string[]): { positional: string[]; options: Map<string, string[]> } {
  const positional: string[] = [];
  const options = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (!known.includes(name) && !flags.includes(name)) throw new UsageError(`unknown option ${a}`);
    if (flags.includes(name)) {
      options.set(name, ['true']);
      continue;
    }
    const v = argv[i + 1];
    if (v === undefined) throw new UsageError(`${a} needs a value`);
    options.set(name, [...(options.get(name) ?? []), v]);
    i++;
  }
  return { positional, options };
}

function intOption(options: Map<string, string[]>, name: string, fallback: number): number {
  const v = options.get(name)?.at(-1);
  if (v === undefined) return fallback;
  if (!/^[1-9][0-9]{0,9}$/.test(v)) throw new UsageError(`--${name} must be a positive whole number`);
  return Number(v);
}

async function exportContract(argv: readonly string[]): Promise<number> {
  const { positional, options } = parseOptions(argv, ['out', 'source'], ['json']);
  const outDir = options.get('out')?.at(-1);
  if (positional.length !== 1 || outDir === undefined) throw new UsageError('export-contract needs <project> and --out <dir>');
  const model = await loadBusinessProject(positional[0]!);
  const source = options.get('source')?.at(-1);
  const exported = await buildContract(model, source === undefined ? {} : { source });
  const written = await writeContract(outDir, exported);
  const skipped = exported.bundle.scenarios.filter((s) => s.skipped !== null);
  if (options.has('json')) out(JSON.stringify({ out: outDir, modelHash: exported.bundle.modelHash, written, skipped: skipped.map((s) => ({ scenario: s.id, reason: s.skipped })) }, null, 2));
  else {
    out(`Wrote ${written.length} file(s) to ${outDir}: contract.json, its schema, ${exported.cases.length} acceptance case(s).`);
    out(`Model hash: ${exported.bundle.modelHash}`);
    for (const s of skipped) out(`No acceptance case for ${s.id}: ${s.skipped}`);
  }
  return 0;
}

async function conform(argv: readonly string[]): Promise<number> {
  const { positional, options } = parseOptions(argv, ['adapter', 'scenario', 'module', 'checks', 'timeout', 'max-output', 'out', 'source'], ['json']);
  const spec = options.get('adapter')?.at(-1);
  if (positional.length !== 1 || spec === undefined) throw new UsageError('conform needs <project> and --adapter');
  let checks: Check[] = [...CHECKS];
  const listed = options.get('checks')?.at(-1);
  if (listed !== undefined) {
    checks = listed.split(',').map((c) => c.trim()) as Check[];
    const bad = checks.filter((c) => !CHECKS.includes(c));
    if (bad.length > 0 || checks.length === 0) throw new UsageError(`--checks takes ${CHECKS.join(', ')}; got ${listed}`);
  }
  const limits = { timeoutMs: intOption(options, 'timeout', DEFAULT_LIMITS.timeoutMs), maxOutputBytes: intOption(options, 'max-output', DEFAULT_LIMITS.maxOutputBytes) };
  const adapter = adapterFromSpec(spec, limits);
  const model = await loadBusinessProject(positional[0]!);
  const scenarios = options.get('scenario');
  const module = options.get('module')?.at(-1);
  const source = options.get('source')?.at(-1);
  const report = await runConformance(model, adapter, {
    ...(scenarios === undefined ? {} : { scenarios }),
    ...(module === undefined ? {} : { module }),
    ...(source === undefined ? {} : { source }),
    checks,
  });
  const dir = options.get('out')?.at(-1) ?? 'conformance-report';
  const paths = await writeConformanceReport(dir, report);
  if (options.has('json')) out(JSON.stringify(report, null, 2));
  else {
    process.stdout.write(conformanceText(report));
    out(`Report: ${paths.text} and ${paths.json}`);
  }
  const s = report.summary;
  return s.cases > 0 && s.failed === 0 && s.errors === 0 ? 0 : 1;
}


function out(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** The field values a data change wrote: changed fields as before → after, a new record's fields. */
function fieldValues(before: { readonly [key: string]: Json } | null, after: { readonly [key: string]: Json } | null): string {
  if (after === null) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(after)) {
    if (before === null) parts.push(`${k} = ${JSON.stringify(v)}`);
    else if (JSON.stringify(before[k]) !== JSON.stringify(v)) parts.push(`${k}: ${before[k] === undefined ? 'unset' : JSON.stringify(before[k])} → ${JSON.stringify(v)}`);
  }
  return parts.length === 0 ? '' : `: ${parts.join(', ')}`;
}

function describeStep(s: TraceStep): string[] {
  const indent = '  '.repeat(s.frame.depth);
  const lines = [`${indent}${String(s.step).padStart(3)}. [${s.frame.process}${s.frame.instance === undefined ? "" : ` #${s.frame.instance}`}]${s.at === undefined ? "" : ` ${s.at}`} ${s.description}`];
  const more = (t: string): void => {
    lines.push(`${indent}       ${t}`);
  };
  for (const l of s.decision?.explanation ?? []) more(`why: ${l}`);
  for (const l of s.explanation) more(`rule: ${l}`);
  for (const c of s.caseChanges) more(`case.${c.name}: ${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`);
  for (const c of [...s.dataChanges, ...s.stateChanges]) {
    const t = c.transition === undefined ? '' : ` (${c.transition.from} → ${c.transition.to})`;
    more(`${c.op} ${c.entity}/${c.id}${t}${c.transition === undefined ? fieldValues(c.before, c.after) : ''}`);
  }
  for (const x of s.external) more(`simulated ${x.system}.${x.operation} ${JSON.stringify(x.request)} → ${JSON.stringify(x.response)} (not performed)`);
  for (const h of s.human) more(`simulated human input ${h.key}: ${JSON.stringify(h.response)}`);
  if (s.failure !== undefined) more(`FAILURE ${s.failure.code}: ${s.failure.message}`);
  for (const v of s.invariantViolations ?? []) more(`INVARIANT ${v.rule}: ${v.message}`);
  return lines;
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv[0] === 'export-contract' || argv[0] === 'conform') {
    try {
      return argv[0] === 'conform' ? await conform(argv.slice(1)) : await exportContract(argv.slice(1));
    } catch (e) {
      if (e instanceof UsageError) {
        process.stderr.write(`bizmodel: ${e.message}\n${USAGE}\n`);
        return 2;
      }
      if (e instanceof AdapterError || e instanceof ConformSetupError) {
        process.stderr.write(`bizmodel: ${e.message}\n`);
        return 2;
      }
      throw e;
    }
  }
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const [command, project, scenario] = args;
  if (command === 'exec' && project !== undefined && scenario !== undefined && args.length === 3) {
    const model = await loadBusinessProject(project);
    if (!model.catalog.scenarios.has(scenario)) {
      process.stderr.write(`bizmodel: unknown scenario ${scenario}; known: ${[...model.catalog.scenarios.keys()].join(', ') || 'none'}\n`);
      return 2;
    }
    let check;
    try {
      check = checkScenario(model, scenario);
    } catch (e) {
      if (e instanceof RunSetupError) {
        process.stderr.write(`bizmodel: ${e.code}: ${e.message}\n`);
        return 2;
      }
      throw e;
    }
    if (json) {
      out(JSON.stringify({ ...check.result, expectation: { passed: check.passed, mismatches: check.mismatches } }, null, 2));
    } else {
      out(`Scenario ${scenario}: ${model.catalog.scenarios.get(scenario)!.name}`);
      for (const s of check.result.trace) for (const l of describeStep(s)) out(l);
      const f = check.result.failure;
      out(`Outcome: ${check.result.outcome}${f === null ? '' : ` (${f.code}: ${f.message})`} after ${check.result.steps} steps.`);
      out(check.passed ? 'Expectation: met.' : `Expectation: NOT met:\n  - ${check.mismatches.join('\n  - ')}`);
    }
    return check.passed ? 0 : 1;
  }
  if (command === 'check' && project !== undefined && args.length === 2) {
    const model = await loadBusinessProject(project);
    const report = validateProject(model, { projectPath: project });
    if (json) out(JSON.stringify(report, null, 2));
    else {
      for (const i of report.issues) {
        const where = Object.entries(i.location)
          .map(([k, v]) => `${k}=${v}`)
          .join(' ');
        out(`${i.severity.toUpperCase()} ${i.code} [${where}]`);
        out(`  what: ${i.message}`);
        out(`  affects: ${i.affected}`);
        out(`  reproduce: ${i.reproduce}`);
        out(`  fix: ${i.fix}`);
      }
      out(`${report.errors} error(s), ${report.warnings} warning(s).`);
      out(report.bounded.label);
    }
    return report.errors > 0 ? 1 : 0;
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

