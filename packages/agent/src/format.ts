/** Plain-text renderings of change sets and explanations (CLI; the UI can reuse them). */
import type { ChangeSet, Explanation } from './workspace.js';
import type { TurnResult } from './session.js';

export function changeSetLine(c: ChangeSet): string {
  const state = c.files.length === 0 ? 'no change' : c.staged ? 'staged' : 'applied';
  const v = c.validation;
  const issues = v.introduced.length === 0 ? '' : `; new issues: ${v.introduced.map((i) => i.code).join(', ')}`;
  const check = (c.details as { check?: { passed: boolean; mismatches: readonly string[] } } | undefined)?.check;
  const scenario = check === undefined ? '' : check.passed ? '; scenario meets its expectation' : `; scenario does NOT meet its expectation (${check.mismatches.join('; ')})`;
  return `${state}: ${c.summary}${scenario}${issues}`;
}

export function explanationText(e: Explanation): string[] {
  const out = [`Proposed change to ${e.draft} (compared with approved ${e.against}):`];
  for (const c of e.changes) out.push(`  ${c.change.padEnd(8)} ${c.kind} ${c.id} "${c.name}"${c.fields.length === 0 ? '' : ` [${c.fields.join(', ')}]`}`);
  out.push(`Since ${e.against}: ${e.sinceApproved.added} added, ${e.sinceApproved.removed} removed, ${e.sinceApproved.modified} modified.`);
  out.push(`Affected modules: ${e.impact.modules.length === 0 ? 'none' : e.impact.modules.map((m) => `${m.id} (${m.direct ? 'direct' : 'indirect'})`).join(', ')}`);
  for (const p of e.impact.processes.slice(0, 12)) out.push(`  ${p.direct ? 'direct  ' : 'indirect'} ${p.id}: ${p.why}`);
  const r = e.regression.summary;
  out.push(`Approved scenarios re-run: ${r.run} run, ${r.regressions} regression(s), ${r.changed} changed, ${r.added} new, ${r.skipped} not affected.`);
  for (const s of e.regression.scenarios) {
    out.push(`  ${s.regression ? 'REGRESSION' : s.expectationChanged ? 'expectation edited' : 'changed'} ${s.scenario}: ${s.before} → ${s.after}`);
  }
  out.push(e.preservesApprovedBehaviour ? 'Approved behaviour is preserved.' : 'Approved behaviour CHANGES (see the regressions above).');
  out.push(`Validation: ${e.validation.errors} error(s), ${e.validation.warnings} warning(s).`);
  for (const i of e.validation.issues.filter((x) => x.severity === 'error')) out.push(`  ${i.code} ${i.where}: ${i.message}`);
  return out;
}

/** One tool outcome as a line: `  · staged: …` for a change set, `  ! tool: CODE message` for a refusal. */
export function toolLine(name: string, change: ChangeSet | undefined, error: { readonly code?: string | undefined; readonly message?: string | undefined } | undefined): string | undefined {
  if (error !== undefined) return `  ! ${name}: ${error.code} ${error.message}`;
  return change === undefined ? undefined : `  · ${changeSetLine(change)}`;
}

/**
 * A turn as text. `streamed`: the change and refusal lines were already printed as they happened
 * (the chat prints them before any confirmation prompt), so only the reply follows.
 */
export function turnText(t: TurnResult, options: { readonly streamed?: boolean } = {}): string[] {
  const out: string[] = [];
  if (options.streamed !== true) {
    for (const c of t.changes) out.push(`  · ${changeSetLine(c)}`);
    for (const e of t.toolErrors) out.push(`  ! ${e.name}: ${e.error?.code} ${e.error?.message}`);
  }
  if (t.text.trim() !== '') out.push(t.text.trim());
  if (t.question !== undefined) {
    if (t.text.trim() !== t.question.question.trim()) out.push(`? ${t.question.question}`);
    for (const m of t.question.missing) out.push(`  missing: ${m}`);
    if (t.question.options.length > 0) out.push(`  options: ${t.question.options.join(' / ')}`);
  }
  if (t.citations.length > 0) out.push(`Sources: ${t.citations.map((c) => `${c.id} (${c.label})`).join(', ')}`);
  if (t.unknownIds.length > 0) out.push(`Not in the model (check these): ${t.unknownIds.join(', ')}`);
  return out;
}
