/**
 * The records of versions, reviews and approvals as the folder store writes them and the API and
 * CLI return them (JSON). Types only; browser-safe.
 */
import type { Issue } from '@bizmodel/exec';
import type { ModelDiff } from './diff.js';
import type { ImpactReport } from './impact.js';
import type { MergeConflict } from './merge.js';
import type { RegressionReport } from './regress.js';
import type { ReviewStatus, Role, ValidationSummary } from './review.js';

export interface HistoryEntry {
  readonly action: 'created' | 'status' | 'approved' | 'changes-requested' | 'restored' | 'merged';
  readonly by: string;
  readonly at: string;
  readonly hash: string;
  readonly status?: ReviewStatus;
  readonly note?: string;
  readonly version?: string;
}

export interface VersionRecord {
  readonly version: string;
  readonly number: number;
  readonly hash: string;
  readonly parent: string | null;
  readonly parentHash: string | null;
  /** `main` or the draft id it was approved from. */
  readonly source: string;
  readonly title: string;
  readonly approval: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
  /** Path → SHA-256 of each file. */
  readonly files: Readonly<Record<string, string>>;
}

export interface CommentAnchor {
  /** A catalog object id (rule, scenario, entity…). */
  readonly object?: string;
  /** A process id; with `element`, a step (BPMN element or flow id) of that process. */
  readonly process?: string;
  readonly element?: string;
}

export interface CommentRecord {
  readonly id: string;
  readonly target: string;
  /** The content hash of the target when the comment was made. */
  readonly revision: string;
  readonly anchor: CommentAnchor;
  /** `change-request`: a requirement in natural language, recorded for the editors. */
  readonly kind: 'comment' | 'change-request';
  readonly author: string;
  readonly at: string;
  readonly text: string;
}

export interface ApprovalRecord {
  readonly id: string;
  readonly seq: number;
  readonly target: string;
  readonly decision: 'approved' | 'changes-requested';
  /** The exact revision decided on. */
  readonly hash: string;
  /** The version created (approvals only). */
  readonly version: string | null;
  readonly approver: string;
  readonly role: Role;
  readonly at: string;
  readonly feedback: string;
  readonly validation: ValidationSummary;
}

export interface TargetState {
  readonly ref: string;
  readonly kind: 'main' | 'draft' | 'version';
  readonly title: string;
  readonly status: ReviewStatus;
  /** The stored status no longer applies: the content changed after it was set. */
  readonly changedSinceStatus: boolean;
  readonly hash: string | null;
  readonly base: string | null;
  /** For main: the approved version it is identical to, if any. */
  readonly matches: string | null;
  readonly approvedAs?: string;
  readonly path: string | null;
  readonly history: readonly HistoryEntry[];
}

export interface VersionList {
  readonly main: TargetState;
  readonly versions: readonly (VersionRecord & { readonly intact: boolean })[];
  readonly drafts: readonly TargetState[];
}

/** `version diff` / `GET …/diff`. */
export type DiffResult = ModelDiff & { readonly from: string; readonly to: string; readonly fromHash: string; readonly toHash: string };

/** `impact` / `GET …/impact`. */
export type ImpactResult = ImpactReport & { readonly target: string; readonly against: string; readonly diff: ModelDiff };

/** `regress` / `GET …/regress`. */
export type RegressResult = RegressionReport & { readonly target: string; readonly against: string };

/** `version approve` / `POST …/approve`. */
export interface ApproveResult {
  readonly approval: ApprovalRecord;
  readonly version: VersionRecord;
}

/** `version merge` / `POST …/merge`. */
export interface MergeOutcome {
  readonly merged: boolean;
  readonly fastForward: boolean;
  readonly conflicts: readonly MergeConflict[];
  readonly taken: readonly string[];
  readonly resolved: readonly string[];
  readonly main: TargetState;
}

/** `review status` / `GET …/targets/<ref>`. */
export interface TargetDetails {
  readonly state: TargetState;
  readonly comments: readonly CommentRecord[];
  readonly approvals: readonly ApprovalRecord[];
}

/** `GET …/targets/<ref>/validation`: the full validation of one exact revision. */
export interface ValidationResult {
  readonly ref: string;
  readonly hash: string;
  readonly summary: ValidationSummary;
  readonly issues: readonly Issue[];
}
