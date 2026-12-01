/**
 * Project files as text (`path → text`, the shape `loadBusinessProject` and collab take): the
 * manifest's process list, the catalog index, applying edits, and an empty project to start from.
 */
import { catalogPathParts } from '@bizmodel/model';
import { comparePaths, isModelPath } from '@bizmodel/collab';
import { AgentError } from './errors.js';

export type Files = Readonly<Record<string, string>>;

/** One file written (`text`) or removed (`null`). */
export interface FileEdit {
  readonly path: string;
  readonly text: string | null;
}

export interface FileChange {
  readonly path: string;
  readonly change: 'added' | 'modified' | 'removed';
}

export interface ManifestProcess {
  id: string;
  slug: string;
  name: string;
  model: { id: string; name: string; revision: number };
  scenarioRevisions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface Manifest {
  version: number;
  id?: string;
  name?: string;
  processes: ManifestProcess[];
  [key: string]: unknown;
}

export const MANIFEST = 'lila-project.json';

export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function readManifest(files: Files): Manifest {
  const text = files[MANIFEST];
  if (text === undefined) throw new AgentError('E-STATE', 'the project has no lila-project.json');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new AgentError('E-STATE', `lila-project.json is not valid JSON: ${(e as Error).message}`);
  }
  const m = raw as Manifest;
  if (m === null || typeof m !== 'object' || m.version !== 3) {
    throw new AgentError('E-STATE', 'the agent edits version 3 projects only (business projects are version 3)');
  }
  if (!Array.isArray(m.processes)) m.processes = [];
  return m;
}

export function processEntry(files: Files, id: string): ManifestProcess | undefined {
  return readManifest(files).processes.find((p) => p.id === id);
}

export function bpmnPath(p: ManifestProcess): string {
  return `processes/${p.slug}/${p.model?.name ?? 'model.bpmn'}`;
}

/** Catalog id → path, for every catalog file (model objects, notes and foreign types). */
export function catalogIndex(files: Files): Map<string, string> {
  const out = new Map<string, string>();
  for (const path of Object.keys(files).sort(comparePaths)) {
    const parts = catalogPathParts(path);
    if (parts !== undefined) out.set(parts.id, path);
  }
  return out;
}

/** The raw JSON of a catalog object, or undefined. */
export function readRaw(files: Files, path: string): Record<string, unknown> | undefined {
  const text = files[path];
  if (text === undefined) return undefined;
  try {
    const v = JSON.parse(text) as unknown;
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function applyEdits(files: Files, edits: readonly FileEdit[]): Record<string, string> {
  const out: Record<string, string> = { ...files };
  for (const e of edits) {
    if (!isModelPath(e.path)) throw new AgentError('E-INPUT', `not a model file path: ${JSON.stringify(e.path).slice(0, 120)}`);
    if (e.text === null) delete out[e.path];
    else out[e.path] = e.text;
  }
  return out;
}

/** The edits that turn `a` into `b` (model files only), in path order. */
export function diffFiles(a: Files, b: Files): FileEdit[] {
  const out: FileEdit[] = [];
  for (const p of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(comparePaths)) {
    if (!isModelPath(p)) continue;
    if (a[p] === b[p]) continue;
    out.push({ path: p, text: b[p] ?? null });
  }
  return out;
}

export function fileChanges(a: Files, b: Files): FileChange[] {
  return diffFiles(a, b).map((e) => ({ path: e.path, change: e.text === null ? 'removed' : a[e.path] === undefined ? 'added' : 'modified' }));
}

/** A new, empty version 3 business project. */
export function emptyProject(name: string): Record<string, string> {
  const id =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'project';
  return { [MANIFEST]: jsonText({ version: 3, id, name, processes: [] }) };
}
