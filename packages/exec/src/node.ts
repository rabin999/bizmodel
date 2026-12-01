/**
 * Node-only helpers: reading a project folder into `ProjectFiles` and writing catalog objects.
 * Not part of the browser-safe entry (`@bizmodel/exec`).
 */
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { catalogPath, serializeCatalogObject, type ModelObject } from '@bizmodel/model';
import { loadBusinessProject as loadFromFiles, type BusinessModel, type ProjectFiles } from './project.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'runs', 'attachments', 'golden']);

/**
 * Refuses, with a plain message, a path that is not a project folder: a missing path, or a file such
 * as a zipped `.lila` archive (validation finding, Dec 2026: it used to surface as a raw ENOTDIR).
 */
export async function assertProjectFolder(dir: string): Promise<void> {
  let info;
  try {
    info = await stat(dir);
  } catch {
    throw new Error(`no project folder at ${dir}`);
  }
  if (info.isDirectory()) return;
  const archive = /\.lila$/i.test(dir);
  throw new Error(
    archive
      ? `${dir} is a .lila archive; bizmodel reads a version 3 project folder (lila-project.json, processes/, catalog/). ` +
          'Open the archive in the Advanced view, or unzip it into a folder and use that folder.'
      : `${dir} is a file, not a project folder: bizmodel reads a version 3 project folder (lila-project.json, processes/, catalog/)`,
  );
}

/** Reads the files a business project needs: the manifest, BPMN files and catalog JSON. */
export async function readProjectFiles(dir: string): Promise<Record<string, string>> {
  await assertProjectFolder(dir);
  const files: Record<string, string> = {};
  const walk = async (d: string): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) {
        // `versions/` at the top holds approved snapshots and drafts (ADR-0006), not this model.
        if (!SKIP_DIRS.has(e.name) && !(d === dir && e.name === 'versions')) await walk(full);
        continue;
      }
      const rel = relative(dir, full).split(sep).join('/');
      if (rel === 'lila-project.json' || rel.endsWith('.bpmn') || (rel.startsWith('catalog/') && rel.endsWith('.json'))) {
        files[rel] = await readFile(full, 'utf8');
      }
    }
  };
  await walk(dir);
  return files;
}

/** Loads a project from a folder path or from files already read. */
export async function loadBusinessProject(source: string | ProjectFiles): Promise<BusinessModel> {
  return loadFromFiles(typeof source === 'string' ? await readProjectFiles(source) : source);
}

/**
 * Writes one catalog object to `catalog/<type>/<id>.json` (temp file + rename). Only for version 3
 * projects: upgrading a v1/v2 project is the upstream project writer's job and is not done here.
 */
export async function writeCatalogObject(dir: string, object: ModelObject): Promise<string> {
  const manifest = JSON.parse(await readFile(join(dir, 'lila-project.json'), 'utf8')) as { version?: unknown };
  if (manifest.version !== 3) throw new Error(`refusing to write catalog objects into a version ${String(manifest.version)} project`);
  const path = catalogPath(object);
  const full = join(dir, ...path.split('/'));
  await mkdir(join(full, '..'), { recursive: true });
  const tmp = `${full}.tmp-${process.pid}`;
  await writeFile(tmp, serializeCatalogObject(object), 'utf8');
  await rename(tmp, full);
  return path;
}

export { adapterFromSpec, commandAdapter, httpAdapter, splitCommand, AdapterError, DEFAULT_LIMITS, type Adapter, type AdapterLimits } from './conform/adapters.js';
export { runConformance, conformanceText, writeConformanceReport, ConformSetupError, type ConformanceReport, type CaseRun, type ConformOptions } from './conform/runner.js';
export { writeContract } from './conform/export-node.js';
