/**
 * Review and approval rules (EXT-11, ADR-0006). Pure: the folder store and the server apply them.
 */
import type { ValidationReport } from '@bizmodel/exec';
import { comparePaths, jsonHash } from './canonical.js';

export const REVIEW_STATUSES = ['draft', 'under-review', 'approved'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const ROLES = ['owner', 'editor', 'reviewer'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'read'
  | 'create-draft'
  | 'edit-draft'
  | 'submit'
  | 'comment'
  | 'approve'
  | 'request-changes'
  | 'merge'
  | 'restore'
  | 'create-project'
  | 'manage-users';

/**
 * Who may do what. Editors change drafts but do not approve them (the person who approves is not
 * the person who edits: separation of duties); reviewers comment, approve and request changes
 * but never edit. The owner may do everything. Nobody can change an approved version: there is
 * no permission for it, because there is no such operation.
 */
export const PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  owner: ['read', 'create-draft', 'edit-draft', 'submit', 'comment', 'approve', 'request-changes', 'merge', 'restore', 'create-project', 'manage-users'],
  editor: ['read', 'create-draft', 'edit-draft', 'submit', 'comment', 'merge', 'restore'],
  reviewer: ['read', 'comment', 'approve', 'request-changes'],
};

export function can(role: Role, permission: Permission): boolean {
  return PERMISSIONS[role].includes(permission);
}

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

/** Status changes a person may ask for directly; `approved` is reached only by approving. */
export function allowedStatusChange(from: ReviewStatus, to: ReviewStatus): boolean {
  return (from === 'draft' && to === 'under-review') || (from === 'under-review' && to === 'draft');
}

export interface ValidationSummary {
  readonly errors: number;
  readonly warnings: number;
  /** Issue counts per code. */
  readonly codes: readonly { readonly code: string; readonly severity: string; readonly count: number }[];
  /** The bounded-exploration label of the report. */
  readonly bounded: string;
  /** SHA-256 of the full report (`JSON.stringify`); the report is stored under this hash. */
  readonly reportHash: string;
}

export async function summarizeValidation(report: ValidationReport): Promise<ValidationSummary> {
  const counts = new Map<string, { code: string; severity: string; count: number }>();
  for (const i of report.issues) {
    const c = counts.get(i.code) ?? { code: i.code, severity: i.severity, count: 0 };
    c.count++;
    counts.set(i.code, c);
  }
  return {
    errors: report.errors,
    warnings: report.warnings,
    codes: [...counts.values()].sort((a, b) => comparePaths(a.code, b.code)),
    bounded: report.bounded.label,
    reportHash: await jsonHash(report),
  };
}

/**
 * Why an approval must be refused (empty: it may go ahead). The approval names the exact revision
 * the reviewer saw (`requestedHash`); it must still be the current content, under review, and
 * free of validation errors. Warnings do not block; they are recorded.
 */
export function approvalBlockers(input: { status: ReviewStatus; currentHash: string; requestedHash: string; errors: number | null }): string[] {
  const out: string[] = [];
  if (input.requestedHash !== input.currentHash) {
    out.push(`the content changed: you reviewed revision ${input.requestedHash.slice(0, 12)}, the current revision is ${input.currentHash.slice(0, 12)}`);
  }
  if (input.status !== 'under-review') out.push(`the status is ${input.status}; only a revision under review can be approved`);
  if (input.errors !== null && input.errors > 0) out.push(`validation found ${input.errors} error(s); fix them before approving`);
  return out;
}
