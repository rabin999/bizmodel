/** File helpers for the folder store: canonical reads, atomic writes, read-only snapshots. */
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { comparePaths, isModelPath } from '../canonical.js';

export async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the canonical model files of a project folder: the manifest, a root `model.bpmn`, and
 * `processes/` and `catalog/` (symbolic links are never followed). Bytes, not text, so copies are
 * byte-identical.
 */
export async function readModelFiles(dir: string): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  for (const f of ['lila-project.json', 'model.bpmn']) {
    const full = join(dir, f);
    try {
      const st = await lstat(full);
      if (st.isFile()) out[f] = await readFile(full);
    } catch {
      /* absent */
    }
  }
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > 3) return;
    let entries;
    try {
      entries = await readdir(join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => comparePaths(a.name, b.name))) {
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(path, depth + 1);
      else if (e.isFile() && isModelPath(path)) out[path] = await readFile(join(dir, path));
    }
  };
  await walk('processes', 1);
  await walk('catalog', 1);
  return out;
}

/** Writes a file through a temporary name and a rename, so readers never see half a file. */
export async function atomicWrite(full: string, data: Uint8Array | string, mode = 0o644): Promise<void> {
  await mkdir(dirname(full), { recursive: true });
  const tmp = `${full}.tmp-${randomBytes(6).toString('hex')}`;
  await writeFile(tmp, data, { mode });
  await rename(tmp, full);
}

/** Writes a file that must not exist yet (records that are never rewritten). */
export async function writeNew(full: string, data: string, mode = 0o644): Promise<void> {
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, data, { flag: 'wx', mode });
}

export async function readJson<T>(full: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(full, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Replaces the canonical files of `dir` with `files`: writes new and changed files, deletes
 * canonical files that are not in `files`. Other files of the folder are left alone.
 */
export async function replaceModelFiles(dir: string, files: Readonly<Record<string, Uint8Array>>): Promise<void> {
  const current = await readModelFiles(dir);
  for (const [path, bytes] of Object.entries(files)) {
    if (!isModelPath(path)) throw new Error(`refusing to write ${path}: not a model path`);
    const now = current[path];
    if (now !== undefined && Buffer.from(now).equals(Buffer.from(bytes))) continue;
    await atomicWrite(join(dir, path), bytes);
  }
  for (const path of Object.keys(current)) {
    if (files[path] !== undefined) continue;
    await rm(join(dir, path), { force: true });
    // Remove the process folder when it became empty (never anything else).
    const parent = dirname(join(dir, path));
    if (path.startsWith('processes/')) await rmdir(parent).catch(() => undefined);
  }
}

/** Writes a read-only copy of `files` into a new folder `target` (created through a temp name). */
export async function writeSnapshot(target: string, files: Readonly<Record<string, Uint8Array>>): Promise<void> {
  if (await exists(target)) throw new Error(`${target} already exists`);
  const tmp = `${target}.tmp-${randomBytes(6).toString('hex')}`;
  await mkdir(tmp, { recursive: true });
  for (const [path, bytes] of Object.entries(files)) {
    if (!isModelPath(path)) throw new Error(`refusing to snapshot ${path}: not a model path`);
    const full = join(tmp, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes, { mode: 0o444 });
    await chmod(full, 0o444);
  }
  await rename(tmp, target);
}
