/**
 * The `bizmodel` command line. Local single-user mode: it works on a project folder, with no
 * server; the person running it acts as `owner` (`--user` or `BIZMODEL_USER` names them).
 *
 *   bizmodel exec <project> <scenario> [--json]            (from @bizmodel/exec)
 *   bizmodel check <project> [--json]                      (from @bizmodel/exec)
 *   bizmodel export-contract <project> [--target <ref>] --out <dir>   (from @bizmodel/exec)
 *   bizmodel conform <project> [--target <ref>] --adapter … [options] (from @bizmodel/exec)
 *       `--target` picks main, an approved version (v<N>, latest) or a draft; an approved
 *       version is read only after its content hash is checked (regression against approved
 *       scenarios: `--target latest`).
 *   bizmodel version list|hash|draft|diff|approve|restore|merge …
 *   bizmodel impact <project> [--against <version>]
 *   bizmodel regress <project> [--against <version>] [--all]
 *   bizmodel review status|comment|request-changes …
 *   bizmodel ask <project> "<question>" | bizmodel chat <project>   (from @bizmodel/agent)
 *
 * `<project>` is the project folder (the main model) or a draft folder
 * (`<project>/versions/drafts/<draft-id>`), which selects that draft.
 * Exit codes: 0 ok; 1 refused, regressions, conflicts or errors found; 2 usage error.
 */
import { userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { main as execMain } from '@bizmodel/exec/cli';
import { assertProjectFolder } from '@bizmodel/exec/node';
import type { ModelDiff } from '../diff.js';
import type { ImpactReport } from '../impact.js';
import type { RegressionReport } from '../regress.js';
import { REVIEW_STATUSES, type ReviewStatus } from '../review.js';
import { exists } from './fsutil.js';
import { CollabError, Repository, type Actor, type TargetState } from './repository.js';

export const USAGE = `usage:
  bizmodel exec <project> <scenario> [--json]
  bizmodel check <project> [--json]
  bizmodel export-contract <project> [--target <ref>] --out <dir> [--json]
  bizmodel conform <project> [--target <ref>] --adapter cmd:"<command>"|http(s)://… [--scenario <id>]… [--module <id>]
                   [--checks …] [--timeout <ms>] [--max-output <bytes>] [--out <dir>] [--json]
  bizmodel version list <project> [--json]
  bizmodel version hash <project> [--target <ref>]
  bizmodel version draft <project> [--from <version>] [--title <text>] [--json]
  bizmodel version diff <project> <from> <to> [--json]
  bizmodel version approve <project> --hash <sha256> [--target <ref>] [--feedback <text>] [--json]
  bizmodel version restore <project> <version> [--force] [--json]
  bizmodel version merge <project> <version> [--take <id>=ours|theirs]... [--json]
  bizmodel impact <project> [--against <version>] [--json]
  bizmodel regress <project> [--against <version>] [--all] [--json]
  bizmodel review status <project> [--target <ref>] [--set draft|under-review] [--note <text>] [--json]
  bizmodel review comment <project> [--target <ref>] [--on <id> | --on <process-id>#<element-id>] [--change-request] <text> [--json]
  bizmodel review request-changes <project> --hash <sha256> --feedback <text> [--target <ref>] [--json]
  bizmodel ask <project> "<question>" [--target <ref>] [--provider-url <url>] [--model <name>] [--json]
  bizmodel chat <project> [--target <ref>] [--provider-url <url>] [--model <name>] [--yes]
<ref>: main, v<N>, latest or a draft id. --user <name> names who acts (default: BIZMODEL_USER or the login name).`;

const VALUE_FLAGS = new Set(['--against', '--target', '--from', '--title', '--hash', '--feedback', '--set', '--note', '--on', '--take', '--user']);
const BOOL_FLAGS = new Set(['--json', '--all', '--force', '--change-request']);

interface Parsed {
  positional: string[];
  flags: Map<string, string[]>;
  bools: Set<string>;
}

class UsageError extends Error {}

function parse(argv: readonly string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  const bools = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (VALUE_FLAGS.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new UsageError(`${a} needs a value`);
      flags.set(a, [...(flags.get(a) ?? []), v]);
    } else if (BOOL_FLAGS.has(a)) bools.add(a);
    else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
    else positional.push(a);
  }
  return { positional, flags, bools };
}

function one(p: Parsed, flag: string): string | undefined {
  const v = p.flags.get(flag);
  if (v !== undefined && v.length > 1) throw new UsageError(`${flag} given more than once`);
  return v?.[0];
}

function out(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** A project folder, or a draft folder inside one (which selects the draft). */
export async function locate(path: string): Promise<{ root: string; target: string }> {
  const full = resolve(path);
  await assertProjectFolder(full);
  const parent = dirname(full);
  if (basename(parent) === 'drafts' && basename(dirname(parent)) === 'versions') {
    const root = dirname(dirname(parent));
    if (await exists(join(parent, `${basename(full)}.json`))) return { root, target: basename(full) };
  }
  return { root: full, target: 'main' };
}

function actorOf(p: Parsed): Actor {
  let name = one(p, '--user') ?? process.env['BIZMODEL_USER'];
  if (name === undefined || name.trim() === '') {
    try {
      name = userInfo().username;
    } catch {
      name = 'local';
    }
  }
  return { name: name.trim().slice(0, 100), role: 'owner' };
}

const short = (h: string | null | undefined): string => (h === null || h === undefined ? '-' : h.slice(0, 12));

function printState(s: TargetState): void {
  out(`${s.kind === 'main' ? 'main' : s.ref}: ${s.title}`);
  out(`  status: ${s.status}${s.changedSinceStatus ? ' (changed after its last review status; review it again)' : ''}${s.approvedAs === undefined ? '' : ` → ${s.approvedAs}`}`);
  if (s.hash !== null) out(`  hash: ${s.hash}`);
  out(`  base: ${s.base ?? '-'}${s.matches === null ? '' : `   identical to ${s.matches}`}`);
  if (s.path !== null) out(`  folder: ${s.path}`);
}

function printDiff(d: ModelDiff): void {
  if (d.changes.length === 0) {
    out('  no changes');
    return;
  }
  for (const c of d.changes) {
    const rename = c.renamed ? ` (renamed from "${c.previousName}")` : '';
    const fields = c.change === 'modified' ? ` [${c.fields.join(', ')}]` : '';
    out(`  ${c.change.padEnd(8)} ${c.kind} ${c.id} "${c.name}"${rename}${fields}${c.layoutOnly === true ? ' (diagram layout only)' : ''}`);
    for (const e of c.elements ?? []) {
      out(`             ${e.change} ${e.kind} ${e.id} "${e.name}"${e.renamed ? ` (renamed from "${e.previousName}")` : ''}${e.change === 'modified' ? ` [${e.fields.join(', ')}]` : ''}`);
    }
  }
  const s = d.summary;
  out(`  ${s.added} added, ${s.removed} removed, ${s.modified} modified (${s.renamed} renamed)`);
}

function printImpact(r: ImpactReport & { target: string; against: string }): void {
  out(`Impact of ${r.target} against ${r.against}`);
  out(`Changed (${r.changed.length}):`);
  for (const i of r.changed) out(`  ${i.change ?? 'changed'} ${i.kind} ${i.id} "${i.name}"${i.module === undefined ? '' : ` [${i.module}]`}`);
  out(`Affected modules (${r.modules.length}):`);
  for (const m of r.modules) out(`  ${m.direct ? 'direct  ' : 'indirect'} ${m.id} "${m.name}": processes ${m.processes.join(', ') || '-'}`);
  out(`Affected processes (${r.processes.length}):`);
  for (const p of r.processes) out(`  ${p.reason === 'changed' ? 'changed ' : p.direct ? 'direct  ' : 'indirect'} ${p.id} "${p.name}"${p.module === undefined ? '' : ` [${p.module}]`}: ${p.explanation}`);
  for (const [label, list] of [['entities', r.entities], ['rules', r.rules], ['state machines', r.stateMachines], ['scenarios', r.scenarios]] as const) {
    out(`Affected ${label} (${list.length}): ${list.map((i) => i.id).join(', ') || '-'}`);
  }
  const problems = r.problems.filter((p) => p.kind !== 'other' || p.issue.severity === 'error');
  out(`Broken references and contracts: ${problems.length === 0 ? 'none' : ''}`);
  for (const p of problems) out(`  ${p.new ? 'NEW ' : ''}${p.issue.severity.toUpperCase()} ${p.issue.code} ${p.kind}: ${p.issue.message}`);
  out(`Validation (structural, no exploration): ${r.validation.errors} error(s), ${r.validation.warnings} warning(s), ${r.validation.newErrors} new error(s).`);
}

function printRegress(r: RegressionReport & { target: string; against: string }): void {
  out(`Regression of ${r.target} against ${r.against}`);
  for (const s of r.scenarios) {
    const before = s.before === null ? '-' : `${s.before.outcome}${s.before.failureCode === null ? '' : ` ${s.before.failureCode}`}${s.before.passed ? ' ✓' : ' ✗'}`;
    const after = s.after === null ? 'removed' : `${s.after.outcome}${s.after.failureCode === null ? '' : ` ${s.after.failureCode}`}${s.after.passed ? ' ✓' : ' ✗'}`;
    const mark = s.regression ? 'REGRESSION' : s.selected === 'new' ? 'new' : s.changed ? 'changed' : 'same';
    out(`  ${mark.padEnd(10)} ${s.scenario}: ${before} → ${after}${s.expectationChanged ? ' (expectation edited)' : ''}`);
    if (s.changed && s.selected !== 'new') for (const c of s.changes) out(`             ${c}`);
  }
  const m = r.summary;
  out(`${m.run} scenario(s) run: ${m.changed} changed, ${m.unchanged} unchanged, ${m.added} new, ${m.regressions} regression(s); ${m.skipped} not affected, not run (--all runs them).`);
}

async function run(argv: readonly string[]): Promise<number> {
  const p = parse(argv);
  const json = p.bools.has('--json');
  const emit = (value: unknown, text: () => void): void => {
    if (json) out(JSON.stringify(value, null, 2));
    else text();
  };
  const [group, sub] = p.positional;
  const need = (n: number): void => {
    if (p.positional.length !== n) throw new UsageError('wrong number of arguments');
  };
  const open = async (path: string | undefined): Promise<{ repo: Repository; target: string }> => {
    if (path === undefined) throw new UsageError('a project folder is required');
    const where = await locate(path);
    return { repo: await Repository.open(where.root), target: one(p, '--target') ?? where.target };
  };

  if (group === 'impact') {
    need(2);
    const { repo, target } = await open(p.positional[1]);
    const r = await repo.impact(target, one(p, '--against'));
    emit(r, () => printImpact(r));
    return 0;
  }
  if (group === 'regress') {
    need(2);
    const { repo, target } = await open(p.positional[1]);
    const against = one(p, '--against');
    const r = await repo.regress(target, { ...(against === undefined ? {} : { against }), all: p.bools.has('--all') });
    emit(r, () => printRegress(r));
    return r.summary.regressions > 0 ? 1 : 0;
  }
  if (group === 'version') {
    switch (sub) {
      case 'list': {
        need(3);
        const { repo } = await open(p.positional[2]);
        const l = await repo.listVersions();
        emit(l, () => {
          out('Approved versions:');
          if (l.versions.length === 0) out('  none yet');
          for (const v of l.versions) out(`  ${v.version}  ${short(v.hash)}  parent ${v.parent ?? '-'}  from ${v.source}  approved by ${v.approvedBy} at ${v.approvedAt}${v.intact ? '' : '  CHANGED ON DISK (not used)'}`);
          out('Main model:');
          printState(l.main);
          out(`Drafts (${l.drafts.length}):`);
          for (const d of l.drafts) printState(d);
        });
        return 0;
      }
      case 'hash': {
        need(3);
        const { repo, target } = await open(p.positional[2]);
        out((await repo.target(target)).hash);
        return 0;
      }
      case 'draft': {
        need(3);
        const { repo } = await open(p.positional[2]);
        const from = one(p, '--from');
        const title = one(p, '--title');
        const d = await repo.createDraft(actorOf(p), { ...(from === undefined ? {} : { from }), ...(title === undefined ? {} : { title }) });
        emit(d, () => {
          out(`Created ${d.ref} from ${d.base}.`);
          printState(d);
        });
        return 0;
      }
      case 'diff': {
        need(5);
        const { repo } = await open(p.positional[2]);
        const d = await repo.diff(p.positional[3]!, p.positional[4]!);
        emit(d, () => {
          out(`Diff ${d.from} (${short(d.fromHash)}) → ${d.to} (${short(d.toHash)})`);
          printDiff(d);
        });
        return 0;
      }
      case 'approve': {
        need(3);
        const { repo, target } = await open(p.positional[2]);
        const hash = one(p, '--hash');
        if (hash === undefined) throw new UsageError('--hash is required: the exact revision you reviewed (bizmodel version hash <project>)');
        const r = await repo.approve(actorOf(p), target, hash, one(p, '--feedback') ?? '');
        emit(r, () => {
          out(`Approved ${target} as ${r.version.version} (${r.version.hash}).`);
          out(`  validation: ${r.approval.validation.errors} error(s), ${r.approval.validation.warnings} warning(s); report ${short(r.approval.validation.reportHash)}`);
          out(`  approval ${r.approval.id} by ${r.approval.approver} at ${r.approval.at}`);
        });
        return 0;
      }
      case 'restore': {
        need(4);
        const { repo } = await open(p.positional[2]);
        const s = await repo.restore(actorOf(p), p.positional[3]!, { force: p.bools.has('--force') });
        emit(s, () => {
          out(`Restored the main model to ${p.positional[3]}.`);
          printState(s);
        });
        return 0;
      }
      case 'merge': {
        need(4);
        const { repo } = await open(p.positional[2]);
        const resolutions: Record<string, 'ours' | 'theirs'> = {};
        for (const t of p.flags.get('--take') ?? []) {
          const m = /^([A-Za-z0-9:_-]+)=(ours|theirs)$/.exec(t);
          if (m === null) throw new UsageError(`--take wants <id>=ours|theirs, got ${t}`);
          resolutions[m[1]!] = m[2] as 'ours' | 'theirs';
        }
        const r = await repo.merge(actorOf(p), p.positional[3]!, resolutions);
        emit(r, () => {
          out(`Merged ${p.positional[3]} into the main model${r.fastForward ? ' (fast-forward: main is now exactly that version)' : ''}.`);
          out(`  taken from ${p.positional[3]}: ${r.taken.join(', ') || '-'}`);
          if (r.resolved.length > 0) out(`  resolved: ${r.resolved.join(', ')}`);
          printState(r.main);
        });
        return 0;
      }
      default:
        throw new UsageError('unknown version command');
    }
  }
  if (group === 'review') {
    switch (sub) {
      case 'status': {
        need(3);
        const { repo, target } = await open(p.positional[2]);
        const set = one(p, '--set');
        let state;
        if (set !== undefined) {
          if (!(REVIEW_STATUSES as readonly string[]).includes(set)) throw new UsageError('--set draft or --set under-review');
          state = await repo.setStatus(actorOf(p), target, set as ReviewStatus, one(p, '--note') ?? '');
        } else state = await repo.status(target);
        const comments = await repo.comments(target);
        const approvals = await repo.approvals(target);
        emit({ state, comments, approvals }, () => {
          printState(state);
          out(`Comments (${comments.length}):`);
          for (const c of comments) {
            const on = c.anchor.object ?? (c.anchor.process === undefined ? 'the model' : `${c.anchor.process}${c.anchor.element === undefined ? '' : `#${c.anchor.element}`}`);
            out(`  ${c.at} ${c.author} ${c.kind === 'change-request' ? 'CHANGE REQUEST ' : ''}on ${on} (rev ${short(c.revision)}): ${c.text}`);
          }
          out(`Approval history (${approvals.length}):`);
          for (const a of approvals) {
            out(`  #${a.seq} ${a.at} ${a.decision} by ${a.approver} (${a.role}) rev ${short(a.hash)}${a.version === null ? '' : ` → ${a.version}`}; validation ${a.validation.errors} error(s), ${a.validation.warnings} warning(s), report ${short(a.validation.reportHash)}${a.feedback === '' ? '' : `; "${a.feedback}"`}`);
          }
        });
        return 0;
      }
      case 'comment': {
        if (p.positional.length < 4) throw new UsageError('review comment needs a project and the text');
        const { repo, target } = await open(p.positional[2]);
        const on = one(p, '--on');
        const anchor = on === undefined ? {} : on.includes('#') ? { process: on.split('#')[0]!, element: on.split('#').slice(1).join('#') } : on.startsWith('process-') && !on.startsWith('process-binding-') ? { process: on } : { object: on };
        const c = await repo.comment(actorOf(p), target, anchor, p.positional.slice(3).join(' '), p.bools.has('--change-request') ? 'change-request' : 'comment');
        emit(c, () => out(`Recorded ${c.kind} ${c.id} on ${target} (rev ${short(c.revision)}).`));
        return 0;
      }
      case 'request-changes': {
        need(3);
        const { repo, target } = await open(p.positional[2]);
        const hash = one(p, '--hash');
        const feedback = one(p, '--feedback');
        if (hash === undefined || feedback === undefined) throw new UsageError('--hash and --feedback are required');
        const a = await repo.requestChanges(actorOf(p), target, hash, feedback);
        emit(a, () => out(`Changes requested on ${target} (rev ${short(a.hash)}); status is draft again.`));
        return 0;
      }
      default:
        throw new UsageError('unknown review command');
    }
  }
  throw new UsageError('unknown command');
}

/**
 * `ask` and `chat` live in `@bizmodel/agent`, which depends on this package; it is loaded at run
 * time (no build-time cycle) and only when one of those commands is used.
 */
async function agentMain(argv: readonly string[]): Promise<number> {
  const specifier = '@bizmodel/agent/node';
  let mod: { main(argv: readonly string[]): Promise<number> };
  try {
    mod = (await import(specifier)) as typeof mod;
  } catch (e) {
    if ((e as { code?: string }).code !== 'ERR_MODULE_NOT_FOUND') throw e;
    process.stderr.write('bizmodel: the agent package (@bizmodel/agent) is not installed or not built; run `npm install` and `npm run build`.\n');
    return 1;
  }
  return mod.main(argv);
}

/**
 * `export-contract` and `conform` on a version: `--target <ref>` resolves the ref through the
 * versions store (an approved version only after its content hash matches its record) and hands
 * its folder to the exec command, with the ref and hash as the report's `--source`.
 */
async function onTarget(argv: readonly string[]): Promise<number> {
  const i = argv.indexOf('--target');
  if (i < 0) return execMain(argv);
  const ref = argv[i + 1];
  if (ref === undefined || ref.startsWith('--')) throw new UsageError('--target needs a value (main, v<N>, latest or a draft id)');
  if (argv.indexOf('--target', i + 1) >= 0) throw new UsageError('--target given more than once');
  if (argv.includes('--source')) throw new UsageError('--source is set by --target');
  const rest = [...argv.slice(0, i), ...argv.slice(i + 2)];
  const project = rest[1];
  if (project === undefined || project.startsWith('--')) throw new UsageError(`${argv[0]} needs <project>`);
  const { root } = await locate(project);
  const repo = await Repository.open(root);
  const t = await repo.target(ref);
  const kind = t.kind === 'version' ? 'approved version' : t.kind === 'draft' ? 'draft' : 'main model';
  const source = `${kind} ${t.ref} (content hash ${t.hash})`;
  return execMain([rest[0]!, t.dir, ...rest.slice(2), '--source', source]);
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv[0] === 'exec' || argv[0] === 'check') return execMain(argv);
  if (argv[0] === 'ask' || argv[0] === 'chat') return agentMain(argv);
  try {
    if (argv[0] === 'export-contract' || argv[0] === 'conform') return await onTarget(argv);
    return await run(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`bizmodel: ${e.message}\n${USAGE}\n`);
      return 2;
    }
    if (e instanceof CollabError) {
      if (argv.includes('--json')) out(JSON.stringify({ error: e.code, message: e.message, details: e.details ?? null }, null, 2));
      process.stderr.write(`bizmodel: ${e.code}: ${e.message}\n`);
      const conflicts = (e.details as { conflicts?: { message: string; key: string }[] } | undefined)?.conflicts;
      for (const c of conflicts ?? []) process.stderr.write(`  conflict ${c.key}: ${c.message}\n`);
      const v = (e.details as { validation?: { codes: { code: string; count: number; severity: string }[] } } | undefined)?.validation;
      for (const c of v?.codes ?? []) process.stderr.write(`  ${c.severity} ${c.code} × ${c.count}\n`);
      return e.code === 'E-INPUT' ? 2 : 1;
    }
    throw e;
  }
}
