/**
 * The folder store (ADR-0006): the browser-safe `ModelRepository` over a project folder on disk.
 * The CLI (local single-user mode) and the server call its methods; the server only adds
 * authentication and the role check in front of them. Layout: see `../repository.ts`.
 */
import { readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertProjectFolder } from '@bizmodel/exec/node';
import { ModelRepository, CollabError, type RepositoryOptions } from '../repository.js';
import type { RepositoryStorage } from '../storage.js';
import { atomicWrite, exists, readJson, readModelFiles, replaceModelFiles, writeNew, writeSnapshot } from './fsutil.js';

export * from '../repository.js';
export type * from '../records.js';

/** A project folder as a `RepositoryStorage`: atomic writes, 0444 snapshots, no symbolic links followed. */
export class FolderStorage implements RepositoryStorage {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  full(rel: string): string {
    return rel === '' ? this.root : join(this.root, ...rel.split('/'));
  }

  exists(rel: string): Promise<boolean> {
    return exists(this.full(rel));
  }

  async list(rel: string): Promise<string[]> {
    try {
      return await readdir(this.full(rel));
    } catch {
      return [];
    }
  }

  readJson<T>(rel: string): Promise<T | undefined> {
    return readJson<T>(this.full(rel));
  }

  readModelFiles(rel: string): Promise<Record<string, Uint8Array>> {
    return readModelFiles(this.full(rel));
  }

  write(rel: string, data: Uint8Array | string, mode?: number): Promise<void> {
    return atomicWrite(this.full(rel), data, mode);
  }

  writeNew(rel: string, data: string, mode?: number): Promise<void> {
    return writeNew(this.full(rel), data, mode);
  }

  async remove(rel: string): Promise<void> {
    await rm(this.full(rel), { recursive: true, force: true });
  }

  writeSnapshot(rel: string, files: Readonly<Record<string, Uint8Array>>): Promise<void> {
    return writeSnapshot(this.full(rel), files);
  }

  replaceModelFiles(rel: string, files: Readonly<Record<string, Uint8Array>>): Promise<void> {
    return replaceModelFiles(this.full(rel), files);
  }
}

export class Repository extends ModelRepository {
  /** Opens the project folder `root` (it must hold `lila-project.json`). */
  static async open(root: string, options: RepositoryOptions = {}): Promise<Repository> {
    const dir = resolve(root);
    try {
      await assertProjectFolder(dir);
    } catch (e) {
      throw new CollabError('E-NOT-FOUND', e instanceof Error ? e.message : String(e));
    }
    if (!(await exists(join(dir, 'lila-project.json')))) throw new CollabError('E-NOT-FOUND', `${root} is not a project folder (no lila-project.json)`);
    return new Repository(new FolderStorage(dir), options);
  }
}
