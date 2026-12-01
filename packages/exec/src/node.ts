/**
 * Node-only helpers: reading a project folder into `ProjectFiles` and writing catalog objects.
 * Not part of the browser-safe entry (`@bizmodel/exec`).
 */
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { catalogPath, serializeCatalogObject, type ModelObject } from '@bizmodel/model';
import { loadBusinessProject as loadFromFiles, type BusinessModel, type ProjectFiles } from './project.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'runs', 'attachments', 'golden']);

/** Reads the files a business project needs: the manifest, BPMN files and catalog JSON. */
export async function readProjectFiles(dir: string): Promise<Record<string, string>> {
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

export {
  applyDraftChange,
  guardReasons,
  insideApprovedSnapshot,
  readOnlyFile,
  DEFAULT_APPROVAL_CHECKS,
  type ApprovalCheck,
  type AppliedChange,
  type WriteTarget,
} from './agent/draft-node.js';
export { adapterFromSpec, commandAdapter, httpAdapter, splitCommand, AdapterError, DEFAULT_LIMITS, type Adapter, type AdapterLimits } from './conform/adapters.js';
export { runConformance, conformanceText, writeConformanceReport, ConformSetupError, type ConformanceReport, type CaseRun, type ConformOptions } from './conform/runner.js';
export { writeContract } from './conform/export-node.js';
