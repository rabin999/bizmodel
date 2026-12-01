/**
 * Opening a project folder as an agent workspace (Node only).
 *
 * - No approved version yet: the main model is the working model; the agent writes its files in
 *   the folder (nothing approved to protect).
 * - Approved versions exist: the main model and every version are read-only to the agent. Its
 *   changes go into a draft made by the collab `Repository` (`versions/drafts/<id>/`), written
 *   with `writeDraftFile`, which itself refuses any write to an approved version.
 */
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { asText, isModelPath } from '@bizmodel/collab';
import { CollabError, Repository, type Actor } from '@bizmodel/collab/node';
import { AgentError } from '../errors.js';
import type { FileEdit, Files } from '../files.js';
import { AgentWorkspace, type DraftStore } from '../workspace.js';

function fromCollab(e: unknown): never {
  if (e instanceof CollabError) {
    const code = e.code === 'E-IMMUTABLE' ? 'E-IMMUTABLE' : e.code === 'E-NOT-FOUND' ? 'E-NOT-FOUND' : e.code === 'E-INPUT' ? 'E-INPUT' : 'E-STATE';
    throw new AgentError(code, e.message);
  }
  throw e;
}

/** Writes into a project folder directly: only for a working model (no approved version). */
export class FolderStore implements DraftStore {
  constructor(readonly dir: string) {}

  async createDraft(): Promise<{ ref: string; files: Files }> {
    throw new AgentError('E-STATE', 'a folder without approved versions has no drafts');
  }

  async write(ref: string, edits: readonly FileEdit[]): Promise<void> {
    if (ref !== 'main') throw new AgentError('E-STATE', `the folder store writes the main model only, not ${ref}`);
    for (const e of edits) {
      if (!isModelPath(e.path)) throw new AgentError('E-INPUT', `not a model file path: ${JSON.stringify(e.path).slice(0, 120)}`);
      const full = join(this.dir, ...e.path.split('/'));
      if (e.text === null) await rm(full, { force: true });
      else {
        await mkdir(dirname(full), { recursive: true });
        const tmp = `${full}.tmp-${process.pid}`;
        await writeFile(tmp, e.text, 'utf8');
        await rename(tmp, full);
      }
    }
  }
}

/** Drafts through the collab repository (immutability enforced there too). */
export class RepositoryStore implements DraftStore {
  constructor(
    readonly repo: Repository,
    readonly actor: Actor,
  ) {}

  async createDraft(from: string, title: string): Promise<{ ref: string; files: Files }> {
    try {
      const state = await this.repo.createDraft(this.actor, { from, title });
      return { ref: state.ref, files: asText((await this.repo.target(state.ref)).files) };
    } catch (e) {
      return fromCollab(e);
    }
  }

  async write(ref: string, edits: readonly FileEdit[]): Promise<void> {
    try {
      for (const e of edits) {
        if (e.text === null) await this.repo.deleteDraftFile(this.actor, ref, e.path);
        else await this.repo.writeDraftFile(this.actor, ref, e.path, e.text);
      }
    } catch (err) {
      fromCollab(err);
    }
  }
}

export interface OpenOptions {
  /** `main` (default), `v<N>`, `latest` or a draft id. */
  readonly target?: string;
  /** Who acts, for the repository's records (default `assistant`). */
  readonly user?: string;
}

export async function openProjectWorkspace(dir: string, options: OpenOptions = {}): Promise<AgentWorkspace> {
  let repo: Repository;
  try {
    repo = await Repository.open(dir);
  } catch (e) {
    return fromCollab(e);
  }
  const actor: Actor = { name: options.user ?? 'assistant', role: 'editor' };
  const store = new RepositoryStore(repo, actor);
  try {
    const list = await repo.listVersions();
    const versions = list.versions.filter((v) => v.intact);
    const target = options.target ?? 'main';
    const filesOf = async (ref: string): Promise<Record<string, string>> => asText((await repo.target(ref)).files);
    if (target === 'main') {
      const files = await filesOf('main');
      if (versions.length === 0) return new AgentWorkspace({ ref: 'main', kind: 'working', files, store: new FolderStore(repo.root) });
      const base = list.main.base ?? versions.at(-1)!.version;
      return new AgentWorkspace({ ref: 'main', kind: 'readonly', files, baseline: { ref: base, files: await filesOf(base) }, store, readonlyReason: 'the main model changes only by merging or restoring an approved version' });
    }
    if (target === 'latest' || /^v[1-9][0-9]*$/.test(target)) {
      const t = await repo.target(target);
      const files = asText(t.files);
      return new AgentWorkspace({ ref: t.ref, kind: 'readonly', files, baseline: { ref: t.ref, files }, store, readonlyReason: `${t.ref} is an approved version` });
    }
    const state = await repo.status(target);
    if (state.kind !== 'draft') throw new AgentError('E-INPUT', `unknown target ${target}`);
    if (state.status === 'approved') throw new AgentError('E-IMMUTABLE', `draft ${target} was approved; it is closed`);
    const base = state.base ?? versions.at(-1)?.version;
    if (base === undefined) throw new AgentError('E-STATE', `draft ${target} has no approved base version`);
    return new AgentWorkspace({ ref: target, kind: 'draft', files: await filesOf(target), baseline: { ref: base, files: await filesOf(base) }, store });
  } catch (e) {
    if (e instanceof AgentError) throw e;
    return fromCollab(e);
  }
}
