/**
 * A thin client for the collaboration server's JSON API (`packages/server`). Every method maps to
 * one endpoint; the logic lives in `@bizmodel/collab` on the server. Types are the server's own
 * (type-only imports, nothing of the package is bundled).
 */
import type {
  ApprovalRecord,
  ApproveResult,
  CommentAnchor,
  CommentRecord,
  DiffResult,
  ImpactResult,
  MergeOutcome,
  RegressResult,
  ReviewStatus,
  TargetDetails,
  TargetState,
  ValidationResult,
  VersionList,
} from '@bizmodel/collab';

export interface ReviewApi {
  versions(): Promise<VersionList>;
  target(ref: string): Promise<TargetDetails>;
  validation(ref: string): Promise<ValidationResult>;
  diff(from: string, to: string): Promise<DiffResult>;
  impact(target: string, against?: string): Promise<ImpactResult>;
  regress(target: string, against?: string, all?: boolean): Promise<RegressResult>;
  createDraft(from?: string, title?: string): Promise<TargetState>;
  setStatus(ref: string, status: ReviewStatus, note?: string): Promise<TargetState>;
  comment(ref: string, anchor: CommentAnchor, text: string, kind: 'comment' | 'change-request'): Promise<CommentRecord>;
  approve(ref: string, hash: string, feedback: string): Promise<ApproveResult>;
  requestChanges(ref: string, hash: string, feedback: string): Promise<ApprovalRecord>;
  restore(version: string, force?: boolean): Promise<TargetState>;
  merge(version: string, resolutions?: Record<string, 'ours' | 'theirs'>): Promise<MergeOutcome>;
}

/** An error answered by the server: `code` is its error code (`E-VALIDATION`, `E-AUTH`…). */
export class ReviewApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export function createReviewClient(options: { baseUrl?: string; project: string; fetch?: typeof fetch }): ReviewApi {
  const f = options.fetch ?? globalThis.fetch.bind(globalThis);
  const root = `${options.baseUrl ?? ''}/api/projects/${encodeURIComponent(options.project)}`;
  // A function declaration, not a generic arrow: `<T>(…) =>` reads as JSX to the strings guard (TSX parse).
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await f(`${root}${path}`, {
      method,
      credentials: 'include',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await r.json().catch(() => ({}))) as { error?: string; message?: string; details?: unknown };
    if (!r.ok) throw new ReviewApiError(r.status, data.error ?? 'E-HTTP', data.message ?? `HTTP ${r.status}`, data.details);
    return data as T;
  }
  const t = (ref: string): string => `/targets/${encodeURIComponent(ref)}`;
  const qs = (p: Record<string, string | undefined>): string => {
    const e = Object.entries(p).filter((x): x is [string, string] => x[1] !== undefined);
    return e.length === 0 ? '' : `?${new URLSearchParams(e).toString()}`;
  };
  return {
    versions: () => call('GET', '/versions'),
    target: (ref) => call('GET', t(ref)),
    validation: (ref) => call('GET', `${t(ref)}/validation`),
    diff: (from, to) => call('GET', `/diff${qs({ from, to })}`),
    impact: (target, against) => call('GET', `/impact${qs({ target, against })}`),
    regress: (target, against, all) => call('GET', `/regress${qs({ target, against, all: all === true ? '1' : undefined })}`),
    createDraft: (from, title) => call('POST', '/drafts', { ...(from === undefined ? {} : { from }), ...(title === undefined ? {} : { title }) }),
    setStatus: (ref, status, note) => call('POST', `${t(ref)}/status`, { status, ...(note === undefined ? {} : { note }) }),
    comment: (ref, anchor, text, kind) => call('POST', `${t(ref)}/comments`, { anchor, text, kind }),
    approve: (ref, hash, feedback) => call('POST', `${t(ref)}/approve`, { hash, feedback }),
    requestChanges: (ref, hash, feedback) => call('POST', `${t(ref)}/request-changes`, { hash, feedback }),
    restore: (version, force) => call('POST', '/restore', { version, ...(force === undefined ? {} : { force }) }),
    merge: (version, resolutions) => call('POST', '/merge', { version, ...(resolutions === undefined ? {} : { resolutions }) }),
  };
}
