/**
 * Versions, drafts, reviews and approvals over a storage (ADR-0006). One implementation: the CLI
 * and the server use it over the project folder (`@bizmodel/collab/node`, `Repository`); the web
 * app's local single-user mode uses it over the open project's files in memory
 * (`MemoryStorage`). Browser-safe: no `node:*` here.
 *
 * Layout inside the project (the project root itself is the main model):
 *
 *   versions/main.json                    review state and history of the main model
 *   versions/approved/v<N>/               approved snapshot: canonical files, read-only (0444)
 *   versions/approved/v<N>.json           version record (hash, parent, approval, file hashes)
 *   versions/drafts/<draft-id>/           a draft: a full, editable project folder
 *   versions/drafts/<draft-id>.json       draft record (base version, review state, history)
 *   versions/comments/<comment-id>.json   one comment or change request
 *   versions/approvals/<approval-id>.json one approval or request for changes
 *   versions/reports/<sha256>.json        validation reports referenced by approvals
 */
import { loadBusinessProject, validateProject, type BusinessModel } from '@bizmodel/exec';
import { ID_PATTERN, newObjectId } from '@bizmodel/model';
import { asText, comparePaths, contentHash, fileHash, HASH_PATTERN, isModelPath, toBytes } from './canonical.js';
import { diffModels } from './diff.js';
import { analyzeImpact } from './impact.js';
import { mergeModels, type Resolution } from './merge.js';
import { regress } from './regress.js';
import { allowedStatusChange, approvalBlockers, summarizeValidation, type ReviewStatus, type Role, type ValidationSummary } from './review.js';
import type { ApprovalRecord, ApproveResult, CommentAnchor, CommentRecord, DiffResult, HistoryEntry, ImpactResult, MergeOutcome, RegressResult, TargetState, ValidationResult, VersionList, VersionRecord } from './records.js';
import { jsonText, type RepositoryStorage } from './storage.js';

/** `dir/path`, with `''` as the project root. */
function under(dir: string, path: string): string {
  return dir === '' ? path : `${dir}/${path}`;
}

export interface Actor {
  readonly name: string;
  /** Local single-user mode acts as `owner`. */
  readonly role: Role;
}

export type ErrorCode =
  | 'E-INPUT'
  | 'E-NOT-FOUND'
  | 'E-IMMUTABLE'
  | 'E-STATE'
  | 'E-HASH-MISMATCH'
  | 'E-VALIDATION'
  | 'E-CONFLICT'
  | 'E-DIRTY'
  | 'E-TAMPERED'
  | 'E-FORBIDDEN';

const STATUS: Record<ErrorCode, number> = {
  'E-INPUT': 400,
  'E-NOT-FOUND': 404,
  'E-IMMUTABLE': 409,
  'E-STATE': 409,
  'E-HASH-MISMATCH': 409,
  'E-VALIDATION': 422,
  'E-CONFLICT': 409,
  'E-DIRTY': 409,
  'E-TAMPERED': 500,
  'E-FORBIDDEN': 403,
};

export class CollabError extends Error {
  override readonly name = 'CollabError';
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.status = STATUS[code];
  }
}

interface TargetRecord {
  status: ReviewStatus;
  /** The content hash the status was set for. */
  statusHash: string;
  /** The approved version this target started from (draft) or last matched (main). */
  base: string | null;
  history: HistoryEntry[];
}

export interface DraftRecord extends TargetRecord {
  id: string;
  title: string;
  baseHash: string;
  createdBy: string;
  createdAt: string;
  /** Set once approved: the version it became. The draft's folder is then removed. */
  approvedAs?: string;
}

export interface Target {
  readonly ref: string;
  readonly kind: 'main' | 'version' | 'draft';
  /** The target's folder as the storage names it (a full path for a folder store). */
  readonly dir: string;
  /** The same folder relative to the project root (`''` for the main model). */
  readonly rel: string;
  readonly files: Record<string, Uint8Array>;
  readonly hash: string;
}

export interface RepositoryOptions {
  /** ISO time source (tests pass a fixed clock). */
  readonly now?: () => string;
}

const VERSION_REF = /^v[1-9][0-9]{0,5}$/;
const MAX_TEXT = 10_000;
const MAX_FILE = 2 * 1024 * 1024;
const locks = new Map<string, Promise<unknown>>();

function shortHash(h: string): string {
  return h.slice(0, 12);
}

export class ModelRepository {
  readonly fs: RepositoryStorage;
  /** Where the project lives (a folder path, or a name for one held in memory). */
  readonly root: string;
  private readonly now: () => string;

  constructor(storage: RepositoryStorage, options: RepositoryOptions = {}) {
    this.fs = storage;
    this.root = storage.root;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  private v(...parts: string[]): string {
    return ['versions', ...parts].join('/');
  }

  /** Serializes the mutations of one project (one process; the server is single-process). */
  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(this.fs.root) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    locks.set(this.fs.root, settled);
    try {
      return await next;
    } finally {
      if (locks.get(this.fs.root) === settled) locks.delete(this.fs.root);
    }
  }

  /* ------------------------------------------------------------------ reading */

  private async versionRecords(): Promise<VersionRecord[]> {
    let names: string[] = [];
    try {
      names = await this.fs.list(this.v('approved'));
    } catch {
      return [];
    }
    const out: VersionRecord[] = [];
    for (const n of names) {
      const m = /^(v[1-9][0-9]{0,5})\.json$/.exec(n);
      if (m === null) continue;
      const r = await this.fs.readJson<VersionRecord>(this.v('approved', n));
      if (r !== undefined && r.version === m[1]) out.push(r);
    }
    return out.sort((a, b) => a.number - b.number);
  }

  private async versionRecord(ref: string): Promise<VersionRecord> {
    const records = await this.versionRecords();
    const r = ref === 'latest' ? records.at(-1) : records.find((x) => x.version === ref);
    if (r === undefined) throw new CollabError('E-NOT-FOUND', ref === 'latest' ? 'no approved version yet' : `no approved version ${ref}`);
    return r;
  }

  private async draftRecord(id: string): Promise<DraftRecord> {
    if (!ID_PATTERN.test(id) || !id.startsWith('draft-')) throw new CollabError('E-INPUT', `not a draft id: ${JSON.stringify(id).slice(0, 80)}`);
    const r = await this.fs.readJson<DraftRecord>(this.v('drafts', `${id}.json`));
    if (r === undefined) throw new CollabError('E-NOT-FOUND', `no draft ${id}`);
    return r;
  }

  private async mainRecord(): Promise<TargetRecord> {
    return (await this.fs.readJson<TargetRecord>(this.v('main.json'))) ?? { status: 'draft', statusHash: '', base: null, history: [] };
  }

  /** Reads a version, checking it against its record. A changed approved version is refused. */
  private async readVersion(r: VersionRecord): Promise<Target> {
    const dir = this.v('approved', r.version);
    const files = await this.fs.readModelFiles(dir);
    const hash = await contentHash(files);
    if (hash !== r.hash) {
      throw new CollabError('E-TAMPERED', `approved version ${r.version} was changed on disk outside bizmodel (hash ${shortHash(hash)}, recorded ${shortHash(r.hash)}); it is not used. Restore its files from a backup or git.`);
    }
    return { ref: r.version, kind: 'version', rel: dir, dir: this.fs.full(dir), files, hash };
  }

  /** `main`, `v<N>`, `latest` or a draft id. */
  async target(ref: string): Promise<Target> {
    if (typeof ref !== 'string') throw new CollabError('E-INPUT', 'a target is required');
    if (ref === 'main') {
      const files = await this.fs.readModelFiles('');
      return { ref, kind: 'main', rel: '', dir: this.fs.full(''), files, hash: await contentHash(files) };
    }
    if (ref === 'latest' || VERSION_REF.test(ref)) return this.readVersion(await this.versionRecord(ref));
    const d = await this.draftRecord(ref);
    if (d.approvedAs !== undefined) {
      throw new CollabError('E-STATE', `draft ${ref} was approved as ${d.approvedAs}; it is closed. Use ${d.approvedAs}, or create a new draft.`);
    }
    const dir = this.v('drafts', ref);
    const files = await this.fs.readModelFiles(dir);
    return { ref, kind: 'draft', rel: dir, dir: this.fs.full(dir), files, hash: await contentHash(files) };
  }

  async model(t: Target): Promise<BusinessModel> {
    return loadBusinessProject(asText(t.files));
  }

  /** The version a target is compared with by default: its base, else the newest version. */
  async defaultBase(ref: string): Promise<string> {
    if (ref === 'main') {
      const m = await this.mainRecord();
      if (m.base !== null) return m.base;
    } else if (ref !== 'latest' && VERSION_REF.test(ref)) {
      const r = await this.versionRecord(ref);
      if (r.parent === null) throw new CollabError('E-STATE', `${ref} is the first version; it has no earlier version to compare with`);
      return r.parent;
    } else if (ref !== 'latest') {
      const d = await this.draftRecord(ref);
      if (d.base !== null) return d.base;
    }
    const latest = (await this.versionRecords()).at(-1);
    if (latest === undefined) throw new CollabError('E-STATE', 'no approved version yet: approve the first version (the MVP) before comparing');
    return latest.version;
  }

  private async state(ref: string, kind: 'main' | 'draft', record: TargetRecord & Partial<DraftRecord>, hash: string | null, matches: string | null): Promise<TargetState> {
    const stale = hash !== null && record.status !== 'draft' && record.statusHash !== hash;
    const path = kind === 'main' ? this.fs.full('') : record.approvedAs === undefined ? this.fs.full(this.v('drafts', ref)) : null;
    return {
      ref,
      kind,
      title: kind === 'main' ? 'Main model' : (record.title ?? ref),
      status: record.approvedAs !== undefined ? 'approved' : stale ? 'draft' : record.status,
      changedSinceStatus: stale,
      hash,
      base: record.base,
      matches,
      ...(record.approvedAs === undefined ? {} : { approvedAs: record.approvedAs }),
      path,
      history: record.history,
    };
  }

  async status(ref: string): Promise<TargetState> {
    if (ref === 'main') {
      const t = await this.target('main');
      const versions = await this.versionRecords();
      const m = await this.mainRecord();
      return this.state('main', 'main', m, t.hash, versions.find((v) => v.hash === t.hash)?.version ?? null);
    }
    if (ref === 'latest' || VERSION_REF.test(ref)) {
      const r = await this.versionRecord(ref);
      const t = await this.readVersion(r);
      return {
        ref: r.version,
        kind: 'version',
        title: r.title,
        status: 'approved',
        changedSinceStatus: false,
        hash: t.hash,
        base: r.parent,
        matches: r.version,
        path: t.dir,
        history: [{ action: 'approved', by: r.approvedBy, at: r.approvedAt, hash: r.hash, status: 'approved', version: r.version }],
      };
    }
    const d = await this.draftRecord(ref);
    const hash = d.approvedAs === undefined ? (await this.target(ref)).hash : null;
    return this.state(ref, 'draft', d, hash, null);
  }

  async listVersions(): Promise<VersionList> {
    const records = await this.versionRecords();
    const versions = [];
    for (const r of records) {
      let intact = true;
      try {
        await this.readVersion(r);
      } catch {
        intact = false;
      }
      versions.push({ ...r, intact });
    }
    let names: string[] = [];
    try {
      names = await this.fs.list(this.v('drafts'));
    } catch {
      /* none */
    }
    const drafts: TargetState[] = [];
    for (const n of names.sort(comparePaths)) {
      const m = /^(draft-[a-z0-9-]+)\.json$/.exec(n);
      if (m !== null) drafts.push(await this.status(m[1]!));
    }
    return { main: await this.status('main'), versions, drafts };
  }

  /** Files of a target as text (for the UI and the API). */
  async files(ref: string): Promise<{ ref: string; hash: string; files: Record<string, string> }> {
    const t = await this.target(ref);
    return { ref: t.ref, hash: t.hash, files: asText(t.files) };
  }

  /* --------------------------------------------------------------- comparing */

  async diff(from: string, to: string): Promise<DiffResult> {
    const a = await this.target(from);
    const b = await this.target(to);
    const d = diffModels(a.files, b.files, { before: await this.model(a), after: await this.model(b) });
    return { ...d, from: a.ref, to: b.ref, fromHash: a.hash, toHash: b.hash };
  }

  async impact(ref: string, against?: string): Promise<ImpactResult> {
    const baseRef = against ?? (await this.defaultBase(ref));
    const a = await this.target(baseRef);
    const b = await this.target(ref);
    const [ma, mb] = [await this.model(a), await this.model(b)];
    const diff = diffModels(a.files, b.files, { before: ma, after: mb });
    return { ...analyzeImpact(ma, mb, diff), target: b.ref, against: a.ref, diff };
  }

  async regress(ref: string, options: { against?: string; all?: boolean } = {}): Promise<RegressResult> {
    const baseRef = options.against ?? (await this.defaultBase(ref));
    const a = await this.target(baseRef);
    const b = await this.target(ref);
    const [ma, mb] = [await this.model(a), await this.model(b)];
    const impact = analyzeImpact(ma, mb, diffModels(a.files, b.files, { before: ma, after: mb }));
    return { ...regress(ma, mb, { impact, ...(options.all === undefined ? {} : { all: options.all }) }), target: b.ref, against: a.ref };
  }

  /* ------------------------------------------------------------------ drafts */

  async createDraft(actor: Actor, options: { from?: string; title?: string } = {}): Promise<TargetState> {
    return this.locked(async () => {
      const from = await this.versionRecord(options.from ?? 'latest');
      const source = await this.readVersion(from);
      const title = (options.title ?? '').trim().slice(0, 200) || `Draft from ${from.version}`;
      const id = newObjectId('draft');
      const dir = this.v('drafts', id);
      for (const [path, bytes] of Object.entries(source.files)) await this.fs.write(under(dir, path), bytes);
      const at = this.now();
      const record: DraftRecord = {
        id,
        title,
        base: from.version,
        baseHash: from.hash,
        createdBy: actor.name,
        createdAt: at,
        status: 'draft',
        statusHash: from.hash,
        history: [{ action: 'created', by: actor.name, at, hash: from.hash, status: 'draft', version: from.version }],
      };
      await this.fs.writeNew(this.v('drafts', `${id}.json`), jsonText(record));
      return this.status(id);
    });
  }

  private async editableDraft(ref: string): Promise<{ record: DraftRecord; target: Target }> {
    if (ref === 'main') throw new CollabError('E-IMMUTABLE', 'the main model changes only by merging or restoring an approved version; create a draft to edit');
    if (ref === 'latest' || VERSION_REF.test(ref)) throw new CollabError('E-IMMUTABLE', `${ref} is an approved version and cannot change; create a draft from it`);
    const record = await this.draftRecord(ref);
    if (record.approvedAs !== undefined) throw new CollabError('E-IMMUTABLE', `draft ${ref} was approved as ${record.approvedAs} and cannot change; create a new draft`);
    const target = await this.target(ref);
    const status = (await this.state(ref, 'draft', record, target.hash, null)).status;
    if (status === 'under-review') throw new CollabError('E-STATE', `draft ${ref} is under review; set it back to draft before changing it`);
    return { record, target };
  }

  /** Writes one canonical file into a draft. */
  async writeDraftFile(actor: Actor, ref: string, path: string, text: string): Promise<{ hash: string }> {
    void actor;
    if (!isModelPath(path)) throw new CollabError('E-INPUT', `not a model file path: ${JSON.stringify(path).slice(0, 120)} (allowed: lila-project.json, processes/<slug>/<name>.bpmn, catalog/<type>/<id>.json)`);
    if (typeof text !== 'string') throw new CollabError('E-INPUT', 'file content must be text');
    if (text.length > MAX_FILE) throw new CollabError('E-INPUT', `file larger than ${MAX_FILE} characters`);
    if (path.endsWith('.json')) {
      try {
        JSON.parse(text);
      } catch (e) {
        throw new CollabError('E-INPUT', `${path} is not valid JSON: ${(e as Error).message}`);
      }
    }
    return this.locked(async () => {
      const { target } = await this.editableDraft(ref);
      await this.fs.write(under(target.rel, path), toBytes(text));
      return { hash: (await this.target(ref)).hash };
    });
  }

  async deleteDraftFile(actor: Actor, ref: string, path: string): Promise<{ hash: string }> {
    void actor;
    if (!isModelPath(path)) throw new CollabError('E-INPUT', `not a model file path: ${JSON.stringify(path).slice(0, 120)}`);
    return this.locked(async () => {
      const { target } = await this.editableDraft(ref);
      if (target.files[path] === undefined) throw new CollabError('E-NOT-FOUND', `${path} is not in draft ${ref}`);
      await this.fs.remove(under(target.rel, path));
      return { hash: (await this.target(ref)).hash };
    });
  }

  /* ------------------------------------------------------------------ review */

  private async saveTarget(ref: string, record: TargetRecord | DraftRecord): Promise<void> {
    await this.fs.write(ref === 'main' ? this.v('main.json') : this.v('drafts', `${ref}.json`), jsonText(record));
  }

  private async record(ref: string): Promise<TargetRecord | DraftRecord> {
    if (ref === 'main') return this.mainRecord();
    if (ref === 'latest' || VERSION_REF.test(ref)) throw new CollabError('E-IMMUTABLE', `${ref} is an approved version; its review is closed`);
    return this.draftRecord(ref);
  }

  /** Moves a target between `draft` and `under-review`. */
  async setStatus(actor: Actor, ref: string, status: ReviewStatus, note = ''): Promise<TargetState> {
    return this.locked(async () => {
      const record = await this.record(ref);
      if ('approvedAs' in record && record.approvedAs !== undefined) throw new CollabError('E-IMMUTABLE', `draft ${ref} was approved as ${record.approvedAs}; it is closed`);
      const current = await this.status(ref);
      if (!allowedStatusChange(current.status, status)) {
        throw new CollabError('E-STATE', status === 'approved' ? 'a revision becomes approved only by approving it (version approve)' : `cannot go from ${current.status} to ${status}`);
      }
      const hash = current.hash!;
      record.status = status;
      record.statusHash = hash;
      record.history.push({ action: 'status', by: actor.name, at: this.now(), hash, status, ...(note.trim() === '' ? {} : { note: note.trim().slice(0, MAX_TEXT) }) });
      await this.saveTarget(ref, record);
      return this.status(ref);
    });
  }

  async comment(actor: Actor, ref: string, anchor: CommentAnchor, text: string, kind: 'comment' | 'change-request' = 'comment'): Promise<CommentRecord> {
    if (typeof text !== 'string' || text.trim() === '') throw new CollabError('E-INPUT', 'a comment needs text');
    if (text.length > MAX_TEXT) throw new CollabError('E-INPUT', `a comment is at most ${MAX_TEXT} characters`);
    if (kind !== 'comment' && kind !== 'change-request') throw new CollabError('E-INPUT', 'kind is comment or change-request');
    const t = await this.target(ref);
    const model = await this.model(t);
    const clean: { object?: string; process?: string; element?: string } = {};
    for (const k of ['object', 'process', 'element'] as const) {
      const v = (anchor as Record<string, unknown>)[k];
      if (v === undefined || v === null || v === '') continue;
      if (typeof v !== 'string' || v.length > 100 || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(v)) throw new CollabError('E-INPUT', `anchor.${k} is not an id`);
      clean[k] = v;
    }
    if (clean.object !== undefined && model.catalog.get(clean.object) === undefined) throw new CollabError('E-INPUT', `${clean.object} is not an object of ${t.ref}`);
    if (clean.process !== undefined) {
      const p = model.processes.get(clean.process);
      if (p === undefined) throw new CollabError('E-INPUT', `${clean.process} is not a process of ${t.ref}`);
      if (clean.element !== undefined && p.graph.nodes[clean.element] === undefined && p.graph.flows[clean.element] === undefined) {
        throw new CollabError('E-INPUT', `${clean.element} is not a step of ${clean.process}`);
      }
    } else if (clean.element !== undefined) throw new CollabError('E-INPUT', 'a step is named with its process: anchor.process + anchor.element');
    const record: CommentRecord = { id: newObjectId('comment'), target: t.ref, revision: t.hash, anchor: clean, kind, author: actor.name, at: this.now(), text: text.trim() };
    await this.fs.writeNew(this.v('comments', `${record.id}.json`), jsonText(record));
    return record;
  }

  async comments(ref?: string): Promise<CommentRecord[]> {
    const all = await this.readAll<CommentRecord>('comments');
    // For an approved version: the comments made on the exact revision that became it.
    const hash = ref !== undefined && (ref === 'latest' || VERSION_REF.test(ref)) ? (await this.versionRecord(ref)).hash : undefined;
    return all.filter((c) => ref === undefined || c.target === ref || (hash !== undefined && c.revision === hash)).sort((a, b) => comparePaths(a.at, b.at) || comparePaths(a.id, b.id));
  }

  async approvals(ref?: string): Promise<ApprovalRecord[]> {
    const all = await this.readAll<ApprovalRecord>('approvals');
    return all.filter((a) => ref === undefined || a.target === ref || a.version === ref).sort((a, b) => a.seq - b.seq);
  }

  private async readAll<T>(folder: string): Promise<T[]> {
    let names: string[] = [];
    try {
      names = await this.fs.list(this.v(folder));
    } catch {
      return [];
    }
    const out: T[] = [];
    for (const n of names) if (/^[a-z0-9-]+\.json$/.test(n)) {
      const r = await this.fs.readJson<T>(this.v(folder, n));
      if (r !== undefined) out.push(r);
    }
    return out;
  }

  private async validationOf(t: Target): Promise<ValidationSummary> {
    const report = validateProject(await this.model(t), { projectPath: t.dir });
    const summary = await summarizeValidation(report);
    const path = this.v('reports', `${summary.reportHash}.json`);
    if (!(await this.fs.exists(path))) await this.fs.write(path, JSON.stringify(report), 0o444);
    return summary;
  }

  /** Full validation (with the bounded exploration) of a target's exact revision. */
  async validate(ref: string): Promise<ValidationResult> {
    const t = await this.target(ref);
    const report = validateProject(await this.model(t), { projectPath: t.dir });
    return { ref: t.ref, hash: t.hash, summary: await summarizeValidation(report), issues: report.issues };
  }

  private checkDecision(ref: string, hash: string, feedback: string): void {
    if (ref === 'latest' || VERSION_REF.test(ref)) throw new CollabError('E-IMMUTABLE', `${ref} is already approved and cannot change`);
    if (typeof hash !== 'string' || !HASH_PATTERN.test(hash)) throw new CollabError('E-INPUT', 'name the exact revision: the 64-character content hash shown by `review status`');
    if (typeof feedback !== 'string' || feedback.length > MAX_TEXT) throw new CollabError('E-INPUT', `feedback is text of at most ${MAX_TEXT} characters`);
  }

  /**
   * Approves the exact revision `hash` of `ref` (main or a draft). Refused when the content is no
   * longer that revision, when it is not under review, or when validation finds errors.
   */
  async approve(actor: Actor, ref: string, hash: string, feedback = ''): Promise<ApproveResult> {
    this.checkDecision(ref, hash, feedback);
    return this.locked(async () => {
      const record = await this.record(ref);
      if ('approvedAs' in record && record.approvedAs !== undefined) throw new CollabError('E-IMMUTABLE', `draft ${ref} was already approved as ${record.approvedAs}`);
      const t = await this.target(ref);
      const state = await this.status(ref);
      const early = approvalBlockers({ status: state.status, currentHash: t.hash, requestedHash: hash, errors: null });
      if (early.length > 0) throw new CollabError(hash !== t.hash ? 'E-HASH-MISMATCH' : 'E-STATE', `approval refused: ${early.join('; ')}`, { currentHash: t.hash });
      const versions = await this.versionRecords();
      const same = versions.find((v) => v.hash === t.hash);
      if (same !== undefined) throw new CollabError('E-STATE', `this exact content is already approved as ${same.version}`);
      const validation = await this.validationOf(t);
      const blockers = approvalBlockers({ status: state.status, currentHash: t.hash, requestedHash: hash, errors: validation.errors });
      if (blockers.length > 0) throw new CollabError('E-VALIDATION', `approval refused: ${blockers.join('; ')}`, { validation });

      const number = (versions.at(-1)?.number ?? 0) + 1;
      const version = `v${number}`;
      const parent = ref === 'main' ? (record.base ?? versions.at(-1)?.version ?? null) : record.base;
      const parentHash = parent === null ? null : (versions.find((v) => v.version === parent)?.hash ?? null);
      const at = this.now();
      const all = await this.readAll<ApprovalRecord>('approvals');
      const approval: ApprovalRecord = {
        id: newObjectId('approval'),
        seq: all.reduce((n, a) => Math.max(n, a.seq), 0) + 1,
        target: ref,
        decision: 'approved',
        hash: t.hash,
        version,
        approver: actor.name,
        role: actor.role,
        at,
        feedback: feedback.trim(),
        validation,
      };
      const fileHashes: Record<string, string> = {};
      for (const [p, b] of Object.entries(t.files)) fileHashes[p] = await fileHash(b);
      const vr: VersionRecord = {
        version,
        number,
        hash: t.hash,
        parent,
        parentHash,
        source: ref,
        title: ref === 'main' ? 'Main model' : (record as DraftRecord).title,
        approval: approval.id,
        approvedBy: actor.name,
        approvedAt: at,
        files: fileHashes,
      };
      // A snapshot folder without its record is a crashed earlier approval: it was never a version.
      if (await this.fs.exists(this.v('approved', version))) await this.fs.remove(this.v('approved', version));
      await this.fs.writeSnapshot(this.v('approved', version), t.files);
      const check = await contentHash(await this.fs.readModelFiles(this.v('approved', version)));
      if (check !== t.hash) {
        await this.fs.remove(this.v('approved', version));
        throw new CollabError('E-STATE', 'the content changed while it was being approved; nothing was approved, try again');
      }
      await this.fs.writeNew(this.v('approved', `${version}.json`), jsonText(vr), 0o444);
      await this.fs.writeNew(this.v('approvals', `${approval.id}.json`), jsonText(approval));
      record.status = 'approved';
      record.statusHash = t.hash;
      record.history.push({ action: 'approved', by: actor.name, at, hash: t.hash, status: 'approved', version, ...(approval.feedback === '' ? {} : { note: approval.feedback }) });
      if (ref === 'main') record.base = version;
      else {
        (record as DraftRecord).approvedAs = version;
        await this.fs.remove(this.v('drafts', ref));
      }
      await this.saveTarget(ref, record);
      return { approval, version: vr };
    });
  }

  /** Sends the exact revision `hash` back to its editors with feedback. */
  async requestChanges(actor: Actor, ref: string, hash: string, feedback: string): Promise<ApprovalRecord> {
    this.checkDecision(ref, hash, feedback);
    if (feedback.trim() === '') throw new CollabError('E-INPUT', 'say what must change (feedback)');
    return this.locked(async () => {
      const record = await this.record(ref);
      const t = await this.target(ref);
      const state = await this.status(ref);
      const blockers = approvalBlockers({ status: state.status, currentHash: t.hash, requestedHash: hash, errors: null });
      if (blockers.length > 0) throw new CollabError(hash !== t.hash ? 'E-HASH-MISMATCH' : 'E-STATE', `refused: ${blockers.join('; ')}`, { currentHash: t.hash });
      const validation = await this.validationOf(t);
      const at = this.now();
      const all = await this.readAll<ApprovalRecord>('approvals');
      const approval: ApprovalRecord = {
        id: newObjectId('approval'),
        seq: all.reduce((n, a) => Math.max(n, a.seq), 0) + 1,
        target: ref,
        decision: 'changes-requested',
        hash: t.hash,
        version: null,
        approver: actor.name,
        role: actor.role,
        at,
        feedback: feedback.trim(),
        validation,
      };
      await this.fs.writeNew(this.v('approvals', `${approval.id}.json`), jsonText(approval));
      record.status = 'draft';
      record.statusHash = t.hash;
      record.history.push({ action: 'changes-requested', by: actor.name, at, hash: t.hash, status: 'draft', note: approval.feedback });
      await this.saveTarget(ref, record);
      return approval;
    });
  }

  /* -------------------------------------------------------- restore and merge */

  /**
   * Makes the main model exactly `version` again. Refused when the main model holds content that
   * no approved version has (it would be lost), unless `force`.
   */
  async restore(actor: Actor, version: string, options: { force?: boolean } = {}): Promise<TargetState> {
    if (!VERSION_REF.test(version) && version !== 'latest') throw new CollabError('E-INPUT', `not a version: ${JSON.stringify(version).slice(0, 40)}`);
    return this.locked(async () => {
      const r = await this.versionRecord(version);
      const v = await this.readVersion(r);
      const main = await this.target('main');
      const versions = await this.versionRecords();
      if (options.force !== true && !versions.some((x) => x.hash === main.hash)) {
        throw new CollabError('E-DIRTY', 'the main model has changes that are in no approved version; restoring would lose them. Approve them, or pass --force.');
      }
      await this.fs.replaceModelFiles('', v.files);
      const m = await this.mainRecord();
      m.status = 'approved';
      m.statusHash = r.hash;
      m.base = r.version;
      m.history.push({ action: 'restored', by: actor.name, at: this.now(), hash: r.hash, status: 'approved', version: r.version });
      await this.saveTarget('main', m);
      return this.status('main');
    });
  }

  /**
   * Merges approved `version` into the main model, three-way by stable id against the version it
   * was drafted from. Conflicts are reported and nothing is written, unless each has a resolution.
   */
  async merge(actor: Actor, version: string, resolutions: Readonly<Record<string, Resolution>> = {}): Promise<MergeOutcome> {
    if (!VERSION_REF.test(version) && version !== 'latest') throw new CollabError('E-INPUT', `not a version: ${JSON.stringify(version).slice(0, 40)}`);
    for (const [k, v] of Object.entries(resolutions)) if (v !== 'ours' && v !== 'theirs') throw new CollabError('E-INPUT', `resolution for ${k} must be ours or theirs`);
    return this.locked(async () => {
      const r = await this.versionRecord(version);
      const theirs = await this.readVersion(r);
      const base = r.parent === null ? { files: {} } : await this.readVersion(await this.versionRecord(r.parent));
      const main = await this.target('main');
      const result = mergeModels(base.files, main.files, theirs.files, resolutions);
      if (result.files === null) {
        throw new CollabError('E-CONFLICT', `merge of ${r.version} refused: ${result.conflicts.length} conflict(s); nothing was written`, { conflicts: result.conflicts });
      }
      await this.fs.replaceModelFiles('', result.files);
      const after = await this.target('main');
      const m = await this.mainRecord();
      const approved = after.hash === r.hash;
      m.status = approved ? 'approved' : 'draft';
      m.statusHash = after.hash;
      m.base = r.version;
      m.history.push({ action: 'merged', by: actor.name, at: this.now(), hash: after.hash, status: m.status, version: r.version, ...(result.resolved.length === 0 ? {} : { note: `resolved: ${result.resolved.join(', ')}` }) });
      await this.saveTarget('main', m);
      return { merged: true, fastForward: result.fastForward, conflicts: [], taken: result.taken, resolved: result.resolved, main: await this.status('main') };
    });
  }
}
