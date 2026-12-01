/**
 * The agent's workspace: the model it may change and the approved baseline it must preserve.
 *
 * Three kinds of target:
 * - `working`: a model with no approved version yet (a new project). Commands apply at once;
 *   there is no approved behaviour to protect.
 * - `draft`: a draft made from an approved version (the baseline). Commands are **staged**: they
 *   build a proposed change set on top of the draft. `explain()` shows it (diff, impact and
 *   regression against the approved version, via `@bizmodel/collab`); `apply()` writes it into
 *   the draft only after that explanation, for the exact content explained, and only when the
 *   person confirms.
 * - `readonly`: an approved version (or the main model once versions exist). Every command is
 *   refused with `E-IMMUTABLE`; `createDraft()` opens a draft from the baseline.
 *
 * Writes go to a `DraftStore`: in Node, the collab `Repository` (which itself refuses any write
 * to an approved version) or the project folder for a working model; in tests and the browser,
 * memory. Browser-safe: no `node:*` here.
 */
import { loadBusinessProject, validateProject, type BusinessModel, type Issue } from '@bizmodel/exec';
import { analyzeImpact, contentHash, diffModels, regress, type ModelDiff } from '@bizmodel/collab';
import { newObjectId } from '@bizmodel/model';
import { AgentError } from './errors.js';
import { applyEdits, bpmnPath, catalogIndex, diffFiles, fileChanges, readManifest, type FileChange, type FileEdit, type Files } from './files.js';
import { readNotes, type NoteObject } from './notes.js';

export type WorkspaceKind = 'working' | 'draft' | 'readonly';

export interface Baseline {
  /** The approved version: `v<N>`. */
  readonly ref: string;
  readonly files: Files;
}

/** Where the workspace's changes are written. */
export interface DraftStore {
  /** Creates a draft from approved version `from`; returns its ref and files. */
  createDraft(from: string, title: string): Promise<{ ref: string; files: Files }>;
  /** Writes edits into target `ref` (a draft, or the working model). Must refuse approved versions. */
  write(ref: string, edits: readonly FileEdit[]): Promise<void>;
}

export interface WorkspaceOptions {
  readonly ref: string;
  readonly kind: WorkspaceKind;
  readonly files: Files;
  /** The approved version to preserve (draft) or to draft from (readonly). Required for both. */
  readonly baseline?: Baseline;
  readonly store?: DraftStore;
  /** Why a readonly target cannot change, in words. */
  readonly readonlyReason?: string;
}

export interface IssueBrief {
  readonly code: string;
  readonly severity: string;
  readonly where: string;
  readonly message: string;
  readonly fix: string;
}

export interface ChangeSet {
  readonly command: string;
  readonly summary: string;
  /** In a draft from an approved version: staged, not yet in the draft (explain, then apply). */
  readonly staged: boolean;
  readonly files: readonly FileChange[];
  /** Ids of the objects (and processes) written or removed. */
  readonly objects: readonly string[];
  /** Structural validation after the change (no exploration), and what this change introduced or fixed. */
  readonly validation: { readonly errors: number; readonly warnings: number; readonly introduced: readonly IssueBrief[]; readonly resolved: number };
  readonly details?: unknown;
}

export interface Explanation {
  readonly draft: string;
  readonly against: string;
  /** Content hash of the proposed draft this explanation is for. */
  readonly hash: string;
  /** The staged change set: proposed draft vs the draft as it is. */
  readonly changes: readonly { change: string; kind: string; id: string; name: string; fields: readonly string[] }[];
  /** Proposed draft vs the approved version. */
  readonly sinceApproved: ModelDiff['summary'];
  readonly impact: {
    readonly modules: readonly { id: string; name: string; direct: boolean; processes: readonly string[] }[];
    readonly processes: readonly { id: string; name: string; direct: boolean; why: string }[];
    readonly problems: readonly { kind: string; new: boolean; code: string; message: string }[];
  };
  readonly regression: {
    readonly summary: { run: number; changed: number; regressions: number; unchanged: number; added: number; skipped: number };
    readonly scenarios: readonly { scenario: string; name: string; regression: boolean; expectationChanged: boolean; before: string; after: string; changes: readonly string[] }[];
  };
  /** True when no approved scenario regressed. */
  readonly preservesApprovedBehaviour: boolean;
  readonly validation: { readonly errors: number; readonly warnings: number; readonly issues: readonly IssueBrief[] };
}

export type ObjectLabel = 'approved' | 'draft' | 'assumption' | 'unresolved';

export interface LabelInfo {
  readonly label: ObjectLabel;
  /** Open assumptions and decisions about the object. */
  readonly openNotes: readonly string[];
}

export function issueBrief(i: Issue): IssueBrief {
  const l = i.location;
  const where = [l.object, l.process, l.element, l.flow, l.path].filter((x) => x !== undefined && x !== '').join(' / ') || '(project)';
  return { code: i.code, severity: i.severity, where, message: i.message, fix: i.fix };
}

function issueKey(i: Issue): string {
  return `${i.code}|${JSON.stringify(i.location)}|${i.message}`;
}

const models = new WeakMap<Files, Promise<BusinessModel>>();

/** The loaded model of a set of files (cached per files object; files objects are never mutated). */
export function modelOf(files: Files): Promise<BusinessModel> {
  let m = models.get(files);
  if (m === undefined) {
    m = loadBusinessProject(files);
    models.set(files, m);
  }
  return m;
}

export class AgentWorkspace {
  ref: string;
  kind: WorkspaceKind;
  /** The target's content (for a draft: as written in the draft, without the staged changes). */
  files: Files;
  /** Staged changes on top of `files` (draft only). */
  pending: Files | null = null;
  readonly store: DraftStore | undefined;
  baseline: Baseline | undefined;
  readonlyReason: string | undefined;
  /** The person's request being worked on; recorded as provenance on written objects. */
  request: string | undefined;
  private explained: { hash: string; explanation: Explanation } | null = null;
  /** Every change set of this session, in order. */
  readonly log: ChangeSet[] = [];

  constructor(options: WorkspaceOptions) {
    if ((options.kind === 'draft' || options.kind === 'readonly') && options.baseline === undefined) {
      throw new AgentError('E-INPUT', `a ${options.kind} workspace needs its approved baseline`);
    }
    readManifest(options.files);
    this.ref = options.ref;
    this.kind = options.kind;
    this.files = options.files;
    this.baseline = options.baseline;
    this.store = options.store;
    this.readonlyReason = options.readonlyReason;
  }

  /** What the agent sees: the target plus anything staged. */
  view(): Files {
    return this.pending ?? this.files;
  }

  model(): Promise<BusinessModel> {
    return modelOf(this.view());
  }

  baselineModel(): Promise<BusinessModel> | undefined {
    return this.baseline === undefined ? undefined : modelOf(this.baseline.files);
  }

  notes(): NoteObject[] {
    return readNotes(this.view());
  }

  status(): { ref: string; kind: WorkspaceKind; baseline: string | null; staged: number; explained: boolean; readonlyReason?: string } {
    return {
      ref: this.ref,
      kind: this.kind,
      baseline: this.baseline?.ref ?? null,
      staged: this.pending === null ? 0 : diffFiles(this.files, this.pending).length,
      explained: this.explained !== null,
      ...(this.kind === 'readonly' && this.readonlyReason !== undefined ? { readonlyReason: this.readonlyReason } : {}),
    };
  }

  private refuseReadonly(): void {
    if (this.kind === 'readonly') {
      throw new AgentError(
        'E-IMMUTABLE',
        `${this.ref} cannot change: ${this.readonlyReason ?? 'it is an approved version'}. Call create_draft first; the change is then proposed in the draft and explained before it is applied.`,
      );
    }
  }

  /**
   * Applies a command's edits: to the working model at once, or staged in a draft. Refuses edits
   * that make the project unreadable (schema, JSON, manifest problems), with nothing applied.
   */
  async change(command: string, out: { edits: readonly FileEdit[]; summary: string; objects: readonly string[]; details?: unknown; inspect?: (after: BusinessModel) => unknown }): Promise<ChangeSet> {
    this.refuseReadonly();
    const before = this.view();
    const after = applyEdits(before, out.edits);
    const files = fileChanges(before, after);
    const [mb, ma] = [await modelOf(before), await modelOf(after)];
    const oldProblems = new Set(mb.problems.map((p) => `${p.code}|${p.path}|${p.message}`));
    const newProblems = ma.problems.filter((p) => !oldProblems.has(`${p.code}|${p.path}|${p.message}`));
    if (newProblems.length > 0) {
      throw new AgentError('E-INVALID-CHANGE', `nothing applied: the change would make the project unreadable: ${newProblems.slice(0, 5).map((p) => `${p.path}: ${p.message}`).join('; ')}`);
    }
    const vb = validateProject(mb, { explore: false });
    const va = validateProject(ma, { explore: false });
    const old = new Set(vb.issues.map(issueKey));
    const now = new Set(va.issues.map(issueKey));
    const introduced = va.issues.filter((i) => !old.has(issueKey(i))).map(issueBrief);
    const resolved = vb.issues.filter((i) => !now.has(issueKey(i))).length;
    const staged = this.kind === 'draft';
    if (files.length > 0) {
      if (staged) {
        this.pending = after;
        this.explained = null;
      } else {
        if (this.store !== undefined) await this.store.write(this.ref, diffFiles(before, after));
        this.files = after;
      }
    }
    const inspected = out.inspect === undefined ? undefined : out.inspect(ma);
    const details = out.details === undefined && inspected === undefined ? undefined : { ...(out.details as object | undefined), ...(inspected as object | undefined) };
    const set: ChangeSet = {
      command,
      summary: files.length === 0 ? `${out.summary} (no change: the model already says this)` : out.summary,
      staged: staged && files.length > 0,
      files,
      objects: out.objects,
      validation: { errors: va.errors, warnings: va.warnings, introduced: introduced.slice(0, 15), resolved },
      ...(details === undefined ? {} : { details }),
    };
    this.log.push(set);
    return set;
  }

  /** Opens a draft from the baseline (readonly targets only). */
  async createDraft(title: string): Promise<{ ref: string; from: string }> {
    if (this.kind === 'draft') throw new AgentError('E-STATE', `already working in draft ${this.ref}`);
    if (this.kind === 'working') throw new AgentError('E-STATE', 'there is no approved version yet: changes apply to the working model directly');
    const from = this.baseline!.ref;
    const clean = title.trim().slice(0, 200) || `Draft from ${from}`;
    const created = this.store !== undefined ? await this.store.createDraft(from, clean) : { ref: newObjectId('draft'), files: this.baseline!.files };
    this.ref = created.ref;
    this.kind = 'draft';
    this.files = created.files;
    this.pending = null;
    this.explained = null;
    this.readonlyReason = undefined;
    return { ref: created.ref, from };
  }

  /** Diff, impact and regression of the staged changes against the approved baseline. */
  async explain(): Promise<Explanation> {
    if (this.kind !== 'draft') throw new AgentError('E-STATE', this.kind === 'readonly' ? 'nothing to explain: create a draft first' : 'there is no approved version to compare with; changes apply directly');
    if (this.pending === null) throw new AgentError('E-STATE', 'nothing is staged: make the change with the model commands first');
    const baseline = this.baseline!;
    const pending = this.pending;
    const [base, draft, head] = [await modelOf(baseline.files), await modelOf(this.files), await modelOf(pending)];
    const vsApproved = diffModels(baseline.files, pending, { before: base, after: head });
    const staged = diffModels(this.files, pending, { before: draft, after: head });
    const impact = analyzeImpact(base, head, vsApproved);
    const reg = regress(base, head, { impact });
    const validation = validateProject(head, { explore: false });
    const hash = await contentHash(pending);
    const explanation: Explanation = {
      draft: this.ref,
      against: baseline.ref,
      hash,
      changes: staged.changes.map((c) => ({ change: c.change, kind: c.kind, id: c.id, name: c.name, fields: c.fields })),
      sinceApproved: vsApproved.summary,
      impact: {
        modules: impact.modules.map((m) => ({ id: m.id, name: m.name, direct: m.direct, processes: m.processes })),
        processes: impact.processes.map((p) => ({ id: p.id, name: p.name, direct: p.direct, why: p.explanation })),
        problems: impact.problems.map((p) => ({ kind: p.kind, new: p.new, code: p.issue.code, message: p.issue.message })),
      },
      regression: {
        summary: reg.summary,
        scenarios: reg.scenarios
          .filter((s) => s.changed || s.regression || s.expectationChanged || s.selected === 'new')
          .map((s) => ({
            scenario: s.scenario,
            name: s.name,
            regression: s.regression,
            expectationChanged: s.expectationChanged,
            before: s.before === null ? 'none' : `${s.before.outcome}${s.before.failureCode === null ? '' : ` ${s.before.failureCode}`} (${s.before.passed ? 'as expected' : 'not as expected'})`,
            after: s.after === null ? 'removed' : `${s.after.outcome}${s.after.failureCode === null ? '' : ` ${s.after.failureCode}`} (${s.after.passed ? 'as expected' : 'not as expected'})`,
            changes: s.changes.slice(0, 8),
          })),
      },
      preservesApprovedBehaviour: reg.summary.regressions === 0,
      validation: { errors: validation.errors, warnings: validation.warnings, issues: validation.issues.slice(0, 10).map(issueBrief) },
    };
    this.explained = { hash, explanation };
    return explanation;
  }

  /**
   * Writes the staged changes into the draft. Only after `explain()`, only for the exact content
   * explained, and only when `confirm` (the person) says yes.
   */
  async apply(confirm: ((e: Explanation) => Promise<boolean>) | undefined): Promise<{ draft: string; files: readonly FileChange[]; hash: string }> {
    if (this.kind !== 'draft') {
      this.refuseReadonly();
      throw new AgentError('E-STATE', 'changes to a model with no approved version apply directly; there is nothing to apply');
    }
    if (this.pending === null) throw new AgentError('E-STATE', 'nothing is staged');
    if (this.explained === null) throw new AgentError('E-STATE', 'explain the change set first (explain_changes): the person must see the diff, the impact and the regression before it is applied');
    const hash = await contentHash(this.pending);
    if (hash !== this.explained.hash) throw new AgentError('E-STATE', 'the staged changes changed after they were explained; explain them again');
    if (confirm === undefined) throw new AgentError('E-NOT-CONFIRMED', 'applying needs the person\'s confirmation, and none can be asked here');
    if (!(await confirm(this.explained.explanation))) throw new AgentError('E-NOT-CONFIRMED', 'the person did not confirm; the changes stay staged (change them, or discard them)');
    const files = fileChanges(this.files, this.pending);
    if (this.store !== undefined) await this.store.write(this.ref, diffFiles(this.files, this.pending));
    this.files = this.pending;
    this.pending = null;
    this.explained = null;
    return { draft: this.ref, files, hash };
  }

  discard(): { discarded: number } {
    const n = this.pending === null ? 0 : diffFiles(this.files, this.pending).length;
    this.pending = null;
    this.explained = null;
    return { discarded: n };
  }

  /**
   * How a fact about `id` is labelled: `approved` when the object is byte-identical in the
   * approved baseline (a process: its manifest entry and BPMN), `unresolved` / `assumption` when
   * it is (or an open note is about it) an open decision / assumption, `draft` otherwise.
   */
  label(id: string): LabelInfo {
    const files = this.view();
    const notes = readNotes(files);
    const note = notes.find((n) => n.id === id);
    const openNotes = notes.filter((n) => n.status === 'open' && n.about.includes(id)).map((n) => n.id);
    if (note !== undefined && note.status === 'open') return { label: note.type === 'decision' ? 'unresolved' : 'assumption', openNotes };
    if (note !== undefined && note.type === 'assumption' && note.status === 'rejected') return { label: 'assumption', openNotes };
    if (this.approvedIdentical(id)) return { label: 'approved', openNotes };
    if (notes.some((n) => n.type === 'decision' && n.status === 'open' && n.about.includes(id))) return { label: 'unresolved', openNotes };
    if (notes.some((n) => n.type === 'assumption' && n.status === 'open' && n.about.includes(id))) return { label: 'assumption', openNotes };
    return { label: 'draft', openNotes };
  }

  private approvedIdentical(id: string): boolean {
    const approved = this.baseline?.files;
    if (approved === undefined) return false;
    const files = this.view();
    const path = catalogIndex(files).get(id);
    if (path !== undefined) return approved[path] !== undefined && approved[path] === files[path];
    try {
      const a = readManifest(approved).processes.find((p) => p.id === id);
      const b = readManifest(files).processes.find((p) => p.id === id);
      if (a === undefined || b === undefined) return false;
      return JSON.stringify(a) === JSON.stringify(b) && approved[bpmnPath(a)] === files[bpmnPath(b)];
    } catch {
      return false;
    }
  }
}

/** A store in memory: drafts are copies; approved versions are kept and never written. */
export class MemoryDraftStore implements DraftStore {
  readonly versions = new Map<string, Files>();
  readonly drafts = new Map<string, Record<string, string>>();
  working: Record<string, string> | undefined;

  constructor(options: { versions?: Record<string, Files>; working?: Files } = {}) {
    for (const [k, v] of Object.entries(options.versions ?? {})) this.versions.set(k, v);
    if (options.working !== undefined) this.working = { ...options.working };
  }

  async createDraft(from: string, title: string): Promise<{ ref: string; files: Files }> {
    void title;
    const v = this.versions.get(from);
    if (v === undefined) throw new AgentError('E-NOT-FOUND', `no approved version ${from}`);
    const ref = newObjectId('draft');
    this.drafts.set(ref, { ...v });
    return { ref, files: { ...v } };
  }

  async write(ref: string, edits: readonly FileEdit[]): Promise<void> {
    if (this.versions.has(ref)) throw new AgentError('E-IMMUTABLE', `${ref} is an approved version and cannot change`);
    const target = ref === 'working' ? this.working : this.drafts.get(ref);
    if (target === undefined) throw new AgentError('E-NOT-FOUND', `no draft ${ref}`);
    for (const e of edits) {
      if (e.text === null) delete target[e.path];
      else target[e.path] = e.text;
    }
  }
}
