/**
 * Structured model changes applied to a draft (EXT-12 write path for coding agents). The change is
 * proposed and validated by `@bizmodel/exec`'s `proposeChange` on the draft's files, then written
 * file by file through `Repository.writeDraftFile` / `deleteDraftFile`, which enforce immutability:
 * the main model and approved versions are refused (`E-IMMUTABLE`), and so is a draft under review
 * (`E-STATE`). The draft is checked before the first write, so a refused change writes nothing.
 */
import { proposeChange, type ProposedChange } from '@bizmodel/exec';
import { asText } from '../canonical.js';
import { CollabError, type Actor, type Repository } from './repository.js';

export interface DraftChangeResult extends Omit<ProposedChange, 'files'> {
  readonly target: string;
  /** Content hash of the draft before and after (`after` is `null` when nothing was written). */
  readonly hashBefore: string;
  readonly hashAfter: string | null;
  readonly written: readonly string[];
  readonly deleted: readonly string[];
}

/** Proposes `operations` on any target (main, version, draft); writes nothing. */
export async function proposeModelChange(repo: Repository, ref: string, operations: unknown, options: { explore?: boolean } = {}): Promise<ProposedChange & { target: string; hash: string }> {
  const t = await repo.target(ref);
  const proposed = await proposeChange(asText(t.files), operations, options);
  return { ...proposed, target: t.ref, hash: t.hash };
}

/** Proposes `operations` on draft `ref` and, when accepted, writes them into the draft. */
export async function applyModelChange(repo: Repository, actor: Actor, ref: string, operations: unknown, options: { explore?: boolean } = {}): Promise<DraftChangeResult> {
  const state = await repo.status(ref);
  if (state.kind !== 'draft') {
    throw new CollabError(
      'E-IMMUTABLE',
      state.kind === 'version'
        ? `${state.ref} is an approved version and never changes; create a draft from it (create_model_draft) and change the draft`
        : 'the main model changes only by merging or restoring an approved version; create a draft and change the draft',
    );
  }
  if (state.approvedAs !== undefined) throw new CollabError('E-IMMUTABLE', `draft ${ref} was approved as ${state.approvedAs} and cannot change; create a new draft`);
  if (state.status === 'under-review') throw new CollabError('E-STATE', `draft ${ref} is under review; set it back to draft before changing it`);
  const t = await repo.target(ref);
  const { files, ...proposed } = await proposeChange(asText(t.files), operations, options);
  const base = { ...proposed, target: t.ref, hashBefore: t.hash };
  if (!proposed.accepted || files === undefined) return { ...base, hashAfter: null, written: [], deleted: [] };
  const last = new Map<string, boolean>();
  for (const c of proposed.changes) last.set(c.path, c.after !== null);
  const written: string[] = [];
  const deleted: string[] = [];
  let hash = t.hash;
  for (const [path, keep] of last) {
    if (keep) {
      hash = (await repo.writeDraftFile(actor, ref, path, files[path]!)).hash;
      written.push(path);
    } else if (t.files[path] !== undefined) {
      hash = (await repo.deleteDraftFile(actor, ref, path)).hash;
      deleted.push(path);
    }
  }
  return { ...base, hashAfter: hash, written, deleted };
}
