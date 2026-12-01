/**
 * Writing a proposed change into a draft project folder, behind the approval guard.
 *
 * Writes only ever target a draft. The guard is a list of checks; each one looks at the project
 * folder and the file about to be written and returns a reason to refuse, or `undefined`. Any
 * reason refuses the whole change before anything is written.
 *
 * Built-in checks (the model itself has no approval marker yet):
 * - the folder is inside an approved snapshot (`versions/approved/…`, the layout of the versions
 *   store being built in Phase 4);
 * - a file to change or delete is read-only (approved snapshots are written read-only).
 * Phase 4 adds its own check through `ApprovalCheck` (for example: "the target is the approved
 * main model", from its version records) without changing this file: pass it in `checks`.
 */
import { access, constants, realpath, unlink } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { ModelObject } from '@bizmodel/model';
import { proposeChange, type ProposedChange } from './changes.js';
import { readProjectFiles, writeCatalogObject } from '../node.js';

export interface WriteTarget {
  /** The project folder (as given). */
  readonly projectDir: string;
  /** Its real path (symlinks resolved). */
  readonly realDir: string;
  /** Project-relative POSIX path of the file to write or delete. */
  readonly path: string;
  readonly op: 'write' | 'delete';
  /** True when the file exists now. */
  readonly exists: boolean;
}

/** Returns a reason to refuse the write, or `undefined` to allow it. */
export type ApprovalCheck = (target: WriteTarget) => Promise<string | undefined> | string | undefined;

export const insideApprovedSnapshot: ApprovalCheck = (t) => {
  const parts = t.realDir.split(sep);
  for (let i = 0; i + 1 < parts.length; i++) {
    if (parts[i] === 'versions' && parts[i + 1] === 'approved') {
      return `${t.projectDir} is inside an approved version (versions/approved/…); approved versions never change: write to a draft instead`;
    }
  }
  return undefined;
};

export const readOnlyFile: ApprovalCheck = async (t) => {
  if (!t.exists) return undefined;
  try {
    await access(join(t.realDir, ...t.path.split('/')), constants.W_OK);
    return undefined;
  } catch {
    return `${t.path} is read-only (approved files are written read-only); it is not changed`;
  }
};

export const DEFAULT_APPROVAL_CHECKS: readonly ApprovalCheck[] = [insideApprovedSnapshot, readOnlyFile];

export interface AppliedChange extends ProposedChange {
  readonly written: readonly string[];
  readonly deleted: readonly string[];
  /** Reasons the approval guard refused the change (nothing was written). */
  readonly refusedBy: readonly string[];
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** Runs the guard over every file a change touches. */
export async function guardReasons(projectDir: string, touched: readonly { path: string; op: 'write' | 'delete' }[], checks: readonly ApprovalCheck[] = DEFAULT_APPROVAL_CHECKS): Promise<string[]> {
  const realDir = await realpath(projectDir);
  const reasons: string[] = [];
  const probe = touched.length === 0 ? [{ path: 'lila-project.json', op: 'write' as const }] : touched;
  for (const t of probe) {
    const target: WriteTarget = { projectDir, realDir, path: t.path, op: t.op, exists: await exists(join(realDir, ...t.path.split('/'))) };
    for (const check of checks) {
      const r = await check(target);
      if (r !== undefined && !reasons.includes(r)) reasons.push(r);
    }
  }
  return reasons;
}

/**
 * Proposes the change, and when it is accepted and the guard allows it, writes it: changed and
 * created objects through the catalog writer (`writeCatalogObject`), deleted ones unlinked.
 */
export async function applyDraftChange(
  projectDir: string,
  operations: unknown,
  options: { explore?: boolean; checks?: readonly ApprovalCheck[] } = {},
): Promise<AppliedChange> {
  const checks = options.checks ?? DEFAULT_APPROVAL_CHECKS;
  // Refuse before reading or validating anything when the folder itself is approved.
  const early = await guardReasons(projectDir, [], checks);
  if (early.length > 0) return { accepted: false, problems: [], changes: [], validation: null, written: [], deleted: [], refusedBy: early };
  const files = await readProjectFiles(projectDir);
  const proposed = await proposeChange(files, operations, options.explore === undefined ? {} : { explore: options.explore });
  const { files: after, ...rest } = proposed;
  if (!proposed.accepted || after === undefined) return { ...rest, written: [], deleted: [], refusedBy: [] };
  const last = new Map<string, { path: string; object: ModelObject | null }>();
  for (const c of proposed.changes) last.set(c.path, { path: c.path, object: c.after });
  const touched = [...last.values()].map((t) => ({ path: t.path, op: t.object === null ? ('delete' as const) : ('write' as const) }));
  const refusedBy = await guardReasons(projectDir, touched, checks);
  if (refusedBy.length > 0) return { ...rest, accepted: false, written: [], deleted: [], refusedBy };
  const written: string[] = [];
  const deleted: string[] = [];
  for (const t of last.values()) {
    if (t.object === null) {
      if (files[t.path] !== undefined) {
        await unlink(join(projectDir, ...t.path.split('/')));
        deleted.push(t.path);
      }
    } else written.push(await writeCatalogObject(projectDir, t.object));
  }
  return { ...rest, written, deleted, refusedBy: [] };
}
