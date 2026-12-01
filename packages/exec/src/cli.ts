/**
 * `bizmodel` command line:
 *
 *   bizmodel exec <project> <scenario> [--json]   run one stored scenario, print the trace
 *   bizmodel check <project> [--json]             validate the project (bounded exploration)
 *
 * Exit codes: 0 ok; 1 the scenario did not meet its expectation / the check found errors;
 * 2 usage or setup error.
 */
import { RunSetupError } from './run.js';
import { checkScenario } from './scenario.js';
import { validateProject } from './validate.js';
import { loadBusinessProject } from './node.js';
import type { TraceStep } from './trace.js';

const USAGE = `usage:
  bizmodel exec <project> <scenario> [--json]
  bizmodel check <project> [--json]`;

function out(text: string): void {
  process.stdout.write(`${text}\n`);
}

function describeStep(s: TraceStep): string[] {
  const indent = '  '.repeat(s.frame.depth);
  const lines = [`${indent}${String(s.step).padStart(3)}. [${s.frame.process}] ${s.description}`];
  const more = (t: string): void => {
    lines.push(`${indent}       ${t}`);
  };
  for (const l of s.decision?.explanation ?? []) more(`why: ${l}`);
  for (const l of s.explanation) more(`rule: ${l}`);
  for (const c of s.caseChanges) more(`case.${c.name}: ${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`);
  for (const c of [...s.dataChanges, ...s.stateChanges]) {
    const t = c.transition === undefined ? '' : ` (${c.transition.from} → ${c.transition.to})`;
    more(`${c.op} ${c.entity}/${c.id}${t}`);
  }
  for (const x of s.external) more(`simulated ${x.system}.${x.operation} ${JSON.stringify(x.request)} → ${JSON.stringify(x.response)} (not performed)`);
  for (const h of s.human) more(`simulated human input ${h.key}: ${JSON.stringify(h.response)}`);
  if (s.failure !== undefined) more(`FAILURE ${s.failure.code}: ${s.failure.message}`);
  for (const v of s.invariantViolations ?? []) more(`INVARIANT ${v.rule}: ${v.message}`);
  return lines;
}

export async function main(argv: readonly string[]): Promise<number> {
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

