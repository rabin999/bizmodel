/**
 * The workspace's single data door (ADR-0005). Every component of the new shell reads the
 * project through this module and the types in `types.ts`; nothing else in `workspace/`
 * imports the engine packages.
 *
 * What is real today:
 * - the project document (open / save through the existing `ProjectSessionStore`);
 * - its processes and their BPMN;
 * - structural validation from `@lila-modeler/engine/bpmn` (`validateBpmnModel`).
 *
 * What waits for `packages/model` + `packages/exec`: modules, entities, state machines, rules,
 * scenarios and the single-case run. `INSTALLED_ENGINE` is `null` until then, and the UI shows an
 * honest empty state instead of any made-up data.
 */
import { parseBpmn, validateBpmnModel } from '@lila-modeler/engine/bpmn';
import { editBpmn, EditError, type EditOperation } from '@lila-modeler/engine/edit';
import { flowGraph, type GraphNodeKind, type GraphSpec } from '../graph/build';
import { processesOf, withProcesses } from '@lila-modeler/engine/project';
import type { ProjectDocument } from '../../store/ProjectStore';
import type { BusinessEngine, BusinessProject, Issue } from './types';

/**
 * The business engine compiled into this build. `null`: `packages/model` / `packages/exec` are not
 * merged. When they are, this becomes `{ loadBusinessProject, validateProject, createRun }` from
 * those packages (or a small mapping over them).
 */
export const INSTALLED_ENGINE: BusinessEngine | null = null;

export interface ProcessItem {
  /** The process's slug: stable inside the project. */
  readonly id: string;
  readonly name: string;
  readonly xml: string;
  /** The BPMN `<process id>`, which is what a trace frame may name. */
  readonly bpmnId: string;
  readonly revision: number;
}

export interface WorkspaceProject {
  readonly id: string;
  readonly name: string;
  readonly processes: readonly ProcessItem[];
  /** The business model, or `null` when there is none (always, until the engine is merged). */
  readonly business: BusinessProject | null;
}

/**
 * The business files of a project (the v3 `catalog/`). Projects in format 1 and 2 never carry a
 * catalog (`docs/REPOSITORY_CONTRACT.md`), so today this is always `null`.
 */
export function businessFilesOf(_doc: ProjectDocument): Readonly<Record<string, string>> | null {
  return null;
}

/**
 * Where the shell gets its business engine and the business files of a document. The app uses
 * `DEFAULT_DATA`; tests pass a fixture engine. Wiring the real engine = changing `DEFAULT_DATA`.
 */
export interface WorkspaceData {
  readonly engine: BusinessEngine | null;
  readonly filesOf: (doc: ProjectDocument) => Readonly<Record<string, string>> | null;
}

export const DEFAULT_DATA: WorkspaceData = { engine: INSTALLED_ENGINE, filesOf: businessFilesOf };

export function toWorkspaceProject(doc: ProjectDocument, data: WorkspaceData = DEFAULT_DATA): WorkspaceProject {
  const { engine } = data;
  const processes = processesOf(doc).map((p) => ({
    id: p.slug,
    name: p.name,
    xml: p.model.xml,
    bpmnId: p.model.id,
    revision: p.model.revision,
  }));
  const files = data.filesOf(doc);
  return {
    id: doc.id,
    name: doc.name,
    processes,
    business: engine !== null && files !== null ? engine.loadBusinessProject(files) : null,
  };
}

/** The document with process `processId`'s BPMN replaced by `xml` (an edit in Build mode). */
export function withProcessXml(doc: ProjectDocument, processId: string, xml: string): ProjectDocument {
  const list = processesOf(doc);
  if (!list.some((p) => p.slug === processId)) return doc;
  const next = list.map((p) => (p.slug === processId && p.model.xml !== xml ? { ...p, model: { ...p.model, xml } } : p));
  return withProcesses(doc, next, { repository: doc.process !== undefined });
}

/**
 * Structural issues of every process, from the engine's own BPMN validation (the same checks the
 * Advanced editor and the CLI run). Never throws: a process that cannot be read at all becomes
 * one error issue.
 */
export async function structuralIssues(doc: ProjectDocument, locale: 'en' | 'es'): Promise<Issue[]> {
  const all: Issue[] = [];
  for (const p of processesOf(doc)) {
    try {
      const report = await validateBpmnModel(p.model.xml, { locale, scenarios: Object.values(p.scenarios) });
      for (const e of report.errors) {
        all.push({ code: e.code, severity: 'error', locationIds: [e.id], message: e.message, processId: p.slug, source: 'structural' });
      }
      for (const w of report.warnings) {
        all.push({ code: w.code, severity: 'warning', locationIds: [w.id], message: w.message, processId: p.slug, source: 'structural' });
      }
    } catch (error) {
      all.push({
        code: 'E-READ',
        severity: 'error',
        locationIds: [],
        message: error instanceof Error ? error.message : String(error),
        processId: p.slug,
        source: 'structural',
      });
    }
  }
  return all;
}

/** The business engine's semantic issues, when there is an engine and a model. */
export function semanticIssues(engine: BusinessEngine | null, business: BusinessProject | null): readonly Issue[] {
  if (engine === null || business === null) return [];
  return engine.validateProject(business);
}

/** Names of the flow elements of a BPMN document, by id, for showing issues in plain words. */
export function elementNames(xml: string): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const tag = /<(?:\w+:)?(\w+)\b([^>]*?)\/?>/g;
  for (const m of xml.matchAll(tag)) {
    const attrs = m[2] ?? '';
    const id = /\bid="([^"]+)"/.exec(attrs)?.[1];
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
    if (id !== undefined && name !== undefined && name.trim() !== '') names.set(id, decodeXml(name));
  }
  return names;
}

function decodeXml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, (all, e: string) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const n = Number(e.slice(1));
    return Number.isFinite(n) ? String.fromCodePoint(n) : all;
  });
}

/**
 * The business flow of a process, from the engine's own parse of its BPMN (the IR the simulator
 * runs). The business and the technical view both draw this one graph.
 */
export async function processGraph(xml: string, unnamed: (kind: GraphNodeKind) => string): Promise<GraphSpec> {
  const { ir } = await parseBpmn(xml);
  return flowGraph(ir, xml, unnamed);
}

export type { EditOperation };

/** An edit that was refused: nothing changed. `messages` says why, one line each. */
export class ProcessEditError extends Error {
  constructor(readonly messages: readonly string[]) {
    super(messages.join('\n'));
    this.name = 'ProcessEditError';
  }
}

/**
 * Applies structured edit operations (`@lila-modeler/engine/edit`, the same ones the CLI and MCP
 * use) to one process, all or none, and lays the diagram out again. Returns the new BPMN.
 */
export async function editProcessXml(xml: string, operations: readonly EditOperation[], locale: 'en' | 'es'): Promise<string> {
  try {
    const result = await editBpmn(xml, operations, { locale });
    return result.xml;
  } catch (error) {
    if (error instanceof EditError) throw new ProcessEditError(error.issues.map((i) => i.message));
    throw new ProcessEditError([error instanceof Error ? error.message : String(error)]);
  }
}

/** A fresh element id for an added step: an XML name, never reused. */
export function newStepId(): string {
  return `Step_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
}
