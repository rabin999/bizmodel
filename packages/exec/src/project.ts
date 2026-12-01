/**
 * Loading a business project from its files: the manifest (versions 1, 2 and 3), every process's
 * BPMN (parsed with the upstream `parseBpmn` and checked with the upstream structural `validate`)
 * and the catalog objects of the unified model. No I/O here: the caller passes the files' text
 * (`readProjectFiles` in `@bizmodel/exec/node` reads a folder; the browser passes what it has).
 */
import { parseBpmn, rawAttributeLiterals, validate, type ValidationResult } from '@lila-modeler/engine/bpmn';
import type { ProcessIR } from '@lila-modeler/engine';
import { buildCaseGraph, type CaseGraph } from './graph.js';
import { ModelCatalog, parseCatalogFile, type LoadProblem, type ModelObject } from '@bizmodel/model';

/** Project-relative POSIX path → file text. */
export type ProjectFiles = Readonly<Record<string, string>>;

export interface ProcessInfo {
  /** Stable process id: the v3 manifest's `processes[].id` (`process-<slug>` for v1/v2 projects). */
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  /** Path of the BPMN file inside the project. */
  readonly file: string;
  /** The BPMN `process@id` actually parsed. */
  readonly bpmnProcessId: string;
  readonly ir: ProcessIR;
  /** What the case engine walks: the IR plus timers, messages, compensation (`graph.ts`). */
  readonly graph: CaseGraph;
  /** IR id → BPMN `$type` (`bpmn:CallActivity`, …). */
  readonly types: Readonly<Record<string, string>>;
  /** Call activity id → its `calledElement` attribute, when the BPMN has one. */
  readonly calledElements: ReadonlyMap<string, string>;
  /** The upstream structural validation of this BPMN. */
  readonly structural: ValidationResult;
}

/** A loaded project: processes plus the unified business model. Immutable once loaded. */
export interface BusinessModel {
  readonly name: string;
  /** Manifest version as read (1, 2 or 3). */
  readonly version: 1 | 2 | 3;
  readonly processes: ReadonlyMap<string, ProcessInfo>;
  readonly catalog: ModelCatalog;
  /** Problems found while loading (bad JSON, schema errors, missing BPMN…). */
  readonly problems: readonly LoadProblem[];
  /** Catalog objects of types this package does not interpret, kept as they are. */
  readonly foreign: readonly string[];
}

interface ManifestProcess {
  id: string;
  slug: string;
  name: string;
  file: string;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function readManifest(files: ProjectFiles, problems: LoadProblem[]): { name: string; version: 1 | 2 | 3; processes: ManifestProcess[] } {
  const text = files['lila-project.json'];
  if (text === undefined) {
    if (files['model.bpmn'] !== undefined) {
      return { name: 'Project', version: 1, processes: [{ id: 'process-main', slug: 'main', name: 'Main', file: 'model.bpmn' }] };
    }
    problems.push({ code: 'E-MANIFEST', path: 'lila-project.json', message: 'no lila-project.json and no model.bpmn: not a project' });
    return { name: 'Project', version: 3, processes: [] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    problems.push({ code: 'E-MANIFEST', path: 'lila-project.json', message: `not valid JSON: ${(e as Error).message}` });
    return { name: 'Project', version: 3, processes: [] };
  }
  const m = asRecord(raw) ?? {};
  const name = typeof m['name'] === 'string' ? m['name'] : 'Project';
  const version = m['version'];
  if (version === 1) {
    const model = asRecord(m['model']);
    const file = typeof model?.['name'] === 'string' ? model['name'] : 'model.bpmn';
    return { name, version: 1, processes: [{ id: 'process-main', slug: 'main', name, file }] };
  }
  if (version !== 2 && version !== 3) {
    problems.push({ code: 'E-MANIFEST', path: 'lila-project.json', message: `unknown manifest version ${JSON.stringify(version)} (1, 2 or 3)` });
    return { name, version: 3, processes: [] };
  }
  const list = Array.isArray(m['processes']) ? m['processes'] : [];
  const processes: ManifestProcess[] = [];
  list.forEach((p, i) => {
    const r = asRecord(p);
    const slug = r?.['slug'];
    const model = asRecord(r?.['model']);
    if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
      problems.push({ code: 'E-MANIFEST', path: 'lila-project.json', message: `processes[${i}] has no valid slug` });
      return;
    }
    const id = version === 3 ? r?.['id'] : `process-${slug}`;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
      problems.push({ code: 'E-MANIFEST', path: 'lila-project.json', message: `processes[${i}] has no valid id` });
      return;
    }
    const fileName = typeof model?.['name'] === 'string' ? model['name'] : 'model.bpmn';
    processes.push({ id, slug, name: typeof r?.['name'] === 'string' ? r['name'] : slug, file: `processes/${slug}/${fileName}` });
  });
  return { name, version, processes };
}

/**
 * Loads a project from its files. Never throws for a broken model: what could not be read is in
 * `problems` (and `validateProject` reports it as issues).
 */
export async function loadBusinessProject(files: ProjectFiles): Promise<BusinessModel> {
  const problems: LoadProblem[] = [];
  const manifest = readManifest(files, problems);
  const processes = new Map<string, ProcessInfo>();
  for (const p of manifest.processes) {
    const xml = files[p.file];
    if (xml === undefined) {
      problems.push({ code: 'E-MANIFEST', path: p.file, message: `process ${p.id}: BPMN file missing` });
      continue;
    }
    if (processes.has(p.id)) {
      problems.push({ code: 'E-MANIFEST', path: 'lila-project.json', message: `process id ${p.id} is listed twice` });
      continue;
    }
    try {
      const parsed = await parseBpmn(xml);
      const structural = validate(parsed.ir, {
        unsupported: parsed.unsupported,
        messageFlowCount: parsed.messageFlowCount,
        conditionFlowIds: parsed.conditionFlowIds,
      });
      processes.set(p.id, {
        id: p.id,
        slug: p.slug,
        name: p.name,
        file: p.file,
        bpmnProcessId: parsed.ir.id,
        ir: parsed.ir,
        graph: await buildCaseGraph(xml, parsed.ir),
        types: parsed.types ?? {},
        calledElements: rawAttributeLiterals(xml, 'callActivity', 'calledElement'),
        structural,
      });
    } catch (e) {
      problems.push({ code: 'E-MANIFEST', path: p.file, message: `process ${p.id}: BPMN could not be read: ${(e as Error).message}` });
    }
  }
  const objects: ModelObject[] = [];
  const foreign: string[] = [];
  for (const path of Object.keys(files).sort()) {
    if (!path.startsWith('catalog/')) continue;
    const parsed = parseCatalogFile(path, files[path]!);
    if (parsed.kind === 'object') objects.push(parsed.object);
    else if (parsed.kind === 'foreign') foreign.push(path);
    else problems.push(parsed.problem);
  }
  const catalog = new ModelCatalog(objects);
  problems.push(...catalog.problems);
  return { name: manifest.name, version: manifest.version, processes, catalog, problems, foreign };
}
