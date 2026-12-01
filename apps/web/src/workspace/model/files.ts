/**
 * A business project (version 3) as its files: the manifest's processes with their BPMN, the
 * catalog, and its `versions/` history. The shell reads the open target's files directly; the
 * upstream `ProjectDocument` is built only to save (and from what was opened).
 */
import { processesOf, withProcesses } from '@lila-modeler/engine/project';
import { readManifest, type Files } from '@bizmodel/agent';
import { readProjectFiles } from '../../project';
import { v3Of } from '../../projectV3';
import type { ProjectDocument } from '../../store/ProjectStore';
import { businessFilesOf, type ProcessItem, type WorkspaceProject } from '../data';

/** True when `doc` is a version 3 business project (it has a catalog kept beside it). */
export function isBusinessDoc(doc: ProjectDocument): boolean {
  return v3Of(doc.id) !== undefined;
}

/** Everything a business project holds: the model files and its `versions/` history. */
export function projectFilesOf(doc: ProjectDocument): Record<string, string> {
  return { ...(businessFilesOf(doc) ?? {}), ...(v3Of(doc.id)?.versions ?? {}) };
}

export interface ProcessRef {
  /** The manifest's stable process id (`process-…`): what the model and the agent name. */
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

/** The processes of a version 3 manifest, in order. */
export function processRefs(files: Files): ProcessRef[] {
  try {
    return readManifest(files).processes.map((p) => ({ id: p.id, slug: p.slug, name: p.name }));
  } catch {
    return [];
  }
}

/** The project the views read, from the files of the target on screen. */
export function workspaceProjectOf(files: Files, fallbackName: string): WorkspaceProject {
  let manifest: ReturnType<typeof readManifest> | null = null;
  try { manifest = readManifest(files); } catch { /* shown as an empty project */ }
  const processes: ProcessItem[] = (manifest?.processes ?? []).map((p) => ({
    id: p.slug,
    name: p.name,
    xml: files[`processes/${p.slug}/${p.model?.name ?? 'model.bpmn'}`] ?? '',
    bpmnId: p.model?.id ?? p.slug,
    revision: p.model?.revision ?? 0,
  }));
  return { id: manifest?.id ?? fallbackName, name: manifest?.name ?? fallbackName, processes };
}

/**
 * The document to save for a business project's files (model and `versions/`). DES scenarios and
 * runs of processes that still exist are carried over from `previous`. Throws when the project
 * has no process yet (a project document always has one).
 */
export function docFromFiles(files: Files, previous: ProjectDocument | null): ProjectDocument {
  const next = readProjectFiles(files);
  if (previous === null) return next;
  const old = new Map(processesOf(previous).map((p) => [p.slug, p]));
  const merged = processesOf(next).map((p) => {
    const o = old.get(p.slug);
    return o === undefined ? p : { ...p, scenarios: o.scenarios, scenarioRevisions: o.scenarioRevisions, runs: o.runs };
  });
  return withProcesses(next, merged, { repository: next.process !== undefined });
}
