/**
 * Writing the exported contract to a folder (`bizmodel export-contract`). Refuses a folder that
 * holds other things; a folder written before by this command is refreshed (its old acceptance
 * cases are removed first, so a deleted scenario does not leave a stale case behind).
 */
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONTRACT_FILE, type ExportedContract } from '../contract/bundle.js';

async function list(dir: string): Promise<string[] | undefined> {
  try {
    return await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export async function writeContract(dir: string, exported: ExportedContract): Promise<string[]> {
  const existing = await list(dir);
  if (existing !== undefined && existing.length > 0 && !existing.includes(CONTRACT_FILE)) {
    throw new Error(`${dir} is not empty and holds no ${CONTRACT_FILE}: choose an empty or new folder`);
  }
  const acceptance = join(dir, 'acceptance');
  for (const name of (await list(acceptance)) ?? []) {
    if (name.endsWith('.json')) await rm(join(acceptance, name));
  }
  const written: string[] = [];
  for (const path of Object.keys(exported.files).sort()) {
    const full = join(dir, ...path.split('/'));
    await mkdir(join(full, '..'), { recursive: true });
    const tmp = `${full}.tmp-${process.pid}`;
    await writeFile(tmp, exported.files[path]!, 'utf8');
    await rename(tmp, full);
    written.push(path);
  }
  return written;
}
