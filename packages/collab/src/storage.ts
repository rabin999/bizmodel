/**
 * Where a `ModelRepository` keeps its files. Paths are POSIX and relative to the project root
 * (`''` is the root itself, the main model). The folder store (`@bizmodel/collab/node`) writes a
 * real folder; `MemoryStorage` keeps the same layout in memory, for the web app's local mode and
 * tests. Browser-safe.
 */
import { comparePaths, isModelPath, sameBytes, toBytes, toText } from './canonical.js';

export interface RepositoryStorage {
  /** A name for the project's place (a folder path, or `memory:<name>`). Also the lock key. */
  readonly root: string;
  /** How a relative path is shown (a full path for a folder). */
  full(rel: string): string;
  exists(rel: string): Promise<boolean>;
  /** Names directly inside folder `rel` (files and folders); `[]` when there is no such folder. */
  list(rel: string): Promise<string[]>;
  readJson<T>(rel: string): Promise<T | undefined>;
  /** The canonical model files under folder `rel` (manifest, `processes/`, `catalog/`). */
  readModelFiles(rel: string): Promise<Record<string, Uint8Array>>;
  /** Writes a file whole (readers never see half of it). */
  write(rel: string, data: Uint8Array | string, mode?: number): Promise<void>;
  /** Writes a file that must not exist yet. */
  writeNew(rel: string, data: string, mode?: number): Promise<void>;
  /** Removes a file or a folder with everything in it; nothing when absent. */
  remove(rel: string): Promise<void>;
  /** Writes a read-only copy of `files` into a new folder `rel`. */
  writeSnapshot(rel: string, files: Readonly<Record<string, Uint8Array>>): Promise<void>;
  /** Makes the canonical files of folder `rel` exactly `files` (other files are left alone). */
  replaceModelFiles(rel: string, files: Readonly<Record<string, Uint8Array>>): Promise<void>;
}

export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

const prefixOf = (rel: string): string => (rel === '' ? '' : `${rel}/`);

/**
 * A project held in memory: `path → bytes`, the same layout as a folder. Snapshots are marked
 * read-only and any write to them is refused, as the folder store's 0444 files are.
 */
export class MemoryStorage implements RepositoryStorage {
  readonly root: string;
  private readonly files = new Map<string, Uint8Array>();
  private readonly readOnly = new Set<string>();

  constructor(name: string, files: Readonly<Record<string, Uint8Array | string>> = {}) {
    this.root = `memory:${name}`;
    for (const [p, v] of Object.entries(files)) {
      this.files.set(p, toBytes(v));
      // Approved snapshots and their records stay read-only after a save and a load.
      if (p.startsWith('versions/approved/')) this.readOnly.add(p);
    }
  }

  /** Every file, as text, in path order (what the web app saves with the project). */
  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const p of [...this.files.keys()].sort(comparePaths)) out[p] = toText(this.files.get(p)!);
    return out;
  }

  full(rel: string): string {
    return rel === '' ? this.root : `${this.root}/${rel}`;
  }

  async exists(rel: string): Promise<boolean> {
    if (this.files.has(rel)) return true;
    const prefix = prefixOf(rel);
    for (const p of this.files.keys()) if (p.startsWith(prefix)) return true;
    return false;
  }

  async list(rel: string): Promise<string[]> {
    const prefix = prefixOf(rel);
    const names = new Set<string>();
    for (const p of this.files.keys()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest !== '') names.add(rest.split('/')[0]!);
    }
    return [...names].sort(comparePaths);
  }

  async readJson<T>(rel: string): Promise<T | undefined> {
    const b = this.files.get(rel);
    return b === undefined ? undefined : (JSON.parse(toText(b)) as T);
  }

  async readModelFiles(rel: string): Promise<Record<string, Uint8Array>> {
    const prefix = prefixOf(rel);
    const out: Record<string, Uint8Array> = {};
    for (const p of [...this.files.keys()].sort(comparePaths)) {
      if (!p.startsWith(prefix)) continue;
      const path = p.slice(prefix.length);
      if (isModelPath(path)) out[path] = this.files.get(p)!;
    }
    return out;
  }

  private guard(rel: string): void {
    for (const r of this.readOnly) if (rel === r || rel.startsWith(`${r}/`)) throw new Error(`${rel} is read-only`);
  }

  async write(rel: string, data: Uint8Array | string): Promise<void> {
    this.guard(rel);
    this.files.set(rel, toBytes(data).slice());
  }

  async writeNew(rel: string, data: string, mode?: number): Promise<void> {
    if (this.files.has(rel)) throw new Error(`${rel} already exists`);
    this.guard(rel);
    this.files.set(rel, toBytes(data));
    if (mode !== undefined && (mode & 0o222) === 0) this.readOnly.add(rel);
  }

  async remove(rel: string): Promise<void> {
    const prefix = prefixOf(rel);
    for (const p of [...this.files.keys()]) if (p === rel || p.startsWith(prefix)) this.files.delete(p);
    for (const r of [...this.readOnly]) if (r === rel || r.startsWith(prefix)) this.readOnly.delete(r);
  }

  async writeSnapshot(rel: string, files: Readonly<Record<string, Uint8Array>>): Promise<void> {
    if (await this.exists(rel)) throw new Error(`${rel} already exists`);
    for (const [path, bytes] of Object.entries(files)) {
      if (!isModelPath(path)) throw new Error(`refusing to snapshot ${path}: not a model path`);
      this.files.set(`${rel}/${path}`, bytes.slice());
    }
    this.readOnly.add(rel);
  }

  async replaceModelFiles(rel: string, files: Readonly<Record<string, Uint8Array>>): Promise<void> {
    this.guard(rel);
    const current = await this.readModelFiles(rel);
    const prefix = prefixOf(rel);
    for (const [path, bytes] of Object.entries(files)) {
      if (!isModelPath(path)) throw new Error(`refusing to write ${path}: not a model path`);
      if (current[path] !== undefined && sameBytes(current[path]!, bytes)) continue;
      this.files.set(`${prefix}${path}`, bytes.slice());
    }
    for (const path of Object.keys(current)) if (files[path] === undefined) this.files.delete(`${prefix}${path}`);
  }

  /** Marks folder or file `rel` read-only (an approved snapshot loaded from a saved project). */
  protect(rel: string): void {
    this.readOnly.add(rel);
  }
}
