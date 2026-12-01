import { resolveScenarioPath } from '@lila-modeler/engine/schema';
import { marcarExportador } from '@lila-modeler/engine/bpmn';
import type { ProcessIR } from '@lila-modeler/engine';
import { decodeLilaArchive, encodeLila, processesOf, ProjectFormatError, readProjectDocument } from '@lila-modeler/engine/project';
import type { LilaPreserved, ProcessDocument } from '@lila-modeler/engine/project';
import type { ProjectErrorCode } from '@lila-modeler/engine/project';
import type { ProjectDocument, ProjectSessionStore, ProjectStore, ScenarioDocument } from './store/ProjectStore';
import { strings } from './i18n';
import { forgetV3, joinV3, rememberV3, splitV3, splitV3Files, v3Of } from './projectV3';
import { strToU8, zipSync } from 'fflate';

export function projectStore(store: ProjectStore): ProjectSessionStore | null {
  const candidate = store as Partial<ProjectSessionStore>;
  return typeof candidate.openProject === 'function' && typeof candidate.saveProject === 'function' && typeof candidate.createProject === 'function'
    ? candidate as ProjectSessionStore : null;
}
/**
 * Localized wrapper over the engine's structural validation (ADR-027). The rules themselves moved
 * to `@lila-modeler/engine/project` so that the `.lila` container, the desktop folder reader and this app
 * cannot disagree about what a project is; what stays here is the wording, keyed by the stable
 * `code` each failure carries instead of by its English message.
 */
const MENSAJES: Record<ProjectErrorCode, (S: ReturnType<typeof strings>) => string> = {
  'LILA-DOCUMENT': (S) => S.proyecto.errorDocumento,
  'LILA-PROBLEMS': (S) => S.proyecto.errorDiagnostico,
  'LILA-RUN': (S) => S.proyecto.errorCorrida,
  'LILA-RUN-INPUTS': (S) => S.proyecto.errorEntradasCorrida,
  'LILA-ZIP': (S) => S.proyecto.errorZip,
  'LILA-NO-MANIFEST': (S) => S.proyecto.errorSinManifiesto,
  'LILA-MANIFEST': (S) => S.proyecto.errorManifiesto,
  'LILA-NO-MODEL': (S) => S.proyecto.errorSinModelo,
  'LILA-ENTRY-PATH': (S) => S.proyecto.errorEntrada,
};

/**
 * `Record` and not `Partial<Record<…>>` on purpose: the map is the app's coverage of the engine's
 * codes, so a new one there has to fail the typecheck here instead of leaking the engine's English
 * message into a Spanish UI (finding 5 of the QA on #323).
 */
function localizado(error: unknown): never {
  if (error instanceof ProjectFormatError) throw new Error(MENSAJES[error.code](strings()));
  throw error;
}

export function readProject(value: unknown): ProjectDocument {
  try {
    return readProjectDocument(value);
  } catch (error) {
    localizado(error);
  }
}

/**
 * What the last `.lila` read of each project kept beside its document (RM-01 § 1.4, #725): the
 * entries it could not use (an unreadable scenario or run, a file outside the layout), by project
 * id. In memory only — the document is what reaches `localStorage`, and bytes cannot go there — so
 * `encodeProject` writes them back on every save to a file, and a reload loses them.
 */
const conservadas = new Map<string, LilaPreserved>();

/**
 * `decodeLila` with the same localized wording as `readProject` — the only way this app should
 * open a `.lila`. Calling `decodeLila` straight from a store bypasses the catalog and shows the
 * engine's English text. It also keeps what the archive held beside the document, for
 * `encodeProject`.
 */
export function readLila(bytes: Uint8Array): ProjectDocument {
  let leido: ReturnType<typeof decodeLilaArchive>;
  // A version 3 project (ADR-0005): read as the v2 archive it contains, with its catalog kept aside.
  const v3 = splitV3(bytes);
  try {
    leido = decodeLilaArchive(v3?.bytes ?? bytes);
  } catch (error) {
    localizado(error);
  }
  const { document, preserved } = leido;
  if (v3 !== null) rememberV3(document.id, v3.extra);
  else forgetV3(document.id);
  if (Object.keys(preserved.entries).length > 0) conservadas.set(document.id, preserved);
  else conservadas.delete(document.id);
  return document;
}

/**
 * A project given as its files' text (`lila-project.json`, `processes/<slug>/model.bpmn`,
 * `catalog/…`): the examples gallery's built-in projects. Read through the same door as a `.lila`.
 */
export function readProjectFiles(files: Readonly<Record<string, string>>): ProjectDocument {
  const v3 = splitV3Files(files);
  const bytes = v3?.bytes ?? zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
  const document = readLila(bytes);
  if (v3 !== null) rememberV3(document.id, v3.extra);
  return document;
}

/**
 * `encodeLila` with what the last `readLila` of the same project kept beside it: what every save
 * to a file writes, so an entry this version could not use survives it byte for byte (#725).
 */
export function encodeProject(doc: ProjectDocument): Uint8Array<ArrayBuffer> {
  const bytes = encodeLila(doc, conservadas.get(doc.id) ?? null);
  // A version 3 project saves as version 3, with its catalog (ADR-0005).
  const v3 = v3Of(doc.id);
  return v3 === undefined ? bytes : joinV3(bytes, doc, v3);
}

/**
 * Parameters a start event or a task gets when nobody has configured it yet (times in seconds):
 * 20 arrivals one minute apart, one minute of work. Used by the default scenarios and, since #420, for each start or task
 * drawn on the canvas, so a process built from «New» runs with numbers and not with zeros.
 */
export function defaultElement(type: 'start' | 'task'): Record<string, unknown> {
  return type === 'start'
    ? { triggerCount: 20, interTriggerTimer: { type: 'constant', value: 60 } }
    : { processingTime: { type: 'constant', value: 60 } };
}

export function defaultScenarios(ir: ProcessIR): Record<string, ScenarioDocument> {
  const S = strings();
  const elements: Record<string, unknown> = {};
  for (const [id, node] of Object.entries(ir.nodes)) {
    if (node.type === 'start' || node.type === 'task') elements[id] = defaultElement(node.type);
  }
  return {
    'as-is.scenario.json': { version: 1, name: S.proyecto.escenarioAsIs, model: 'model.bpmn', run: { start: '2026-09-07T08:00:00Z', duration: 3600, warmup: 0, replications: 3, seed: 42, baseTimeUnit: 'min', currency: 'MXN' }, elements },
    'to-be.scenario.json': { version: 1, name: S.proyecto.escenarioToBe, extends: 'as-is.scenario.json' },
  };
}
/**
 * Documento «New process» (#409): un `bpmn:process` sin figuras, con DI vacío pero enlazado al
 * proceso; ids distintos en cada proyecto. Antes de #409 esta función sembraba inicio → tarea →
 * fin (ver `seedModelXml`); ahora arranca de verdad en blanco, como dice la pista de la bienvenida
 * («⌘N · creates an empty .bpmn»).
 */
export function newModelXml(nombre?: string): string {
  const S = strings();
  const suffix = crypto.randomUUID().replaceAll('-', '');
  const p = `Process_${suffix}`;
  // #498: a process added with the canvas «+» carries the name the user typed.
  const nombreXml = (nombre ?? S.proyecto.procesoNuevo).replace(/[&<>"]/g, (c) => `&${({ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' } as const)[c as '&']};`);
  return marcarExportador(`<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="Definitions_${suffix}" targetNamespace="https://lila-modeler.org/bpmn">
<bpmn:process id="${p}" name="${nombreXml}" isExecutable="false"/>
<bpmndi:BPMNDiagram id="Diagram_${suffix}"><bpmndi:BPMNPlane id="Plane_${suffix}" bpmnElement="${p}"/></bpmndi:BPMNDiagram></bpmn:definitions>`);
}

/**
 * Documento inicio → tarea → fin con DI; ids distintos en cada proyecto. Es el `newModelXml` de
 * antes de #409, conservado solo como fixture de pruebas (`App.test.tsx` reescribe su tarea a
 * `Task_Preparar`): la app ya no lo usa para «Nuevo».
 */
export function seedModelXml(): string {
  const S = strings();
  const suffix = crypto.randomUUID().replaceAll('-', '');
  const p = `Process_${suffix}`, a = `Start_${suffix}`, b = `Task_${suffix}`, c = `End_${suffix}`, f = `Flow_A_${suffix}`, g = `Flow_B_${suffix}`;
  return marcarExportador(`<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="Definitions_${suffix}" targetNamespace="https://lila-modeler.org/bpmn">
<bpmn:process id="${p}" name="${S.proyecto.procesoNuevo}" isExecutable="false">
<bpmn:startEvent id="${a}" name="${S.proyecto.inicio}"><bpmn:outgoing>${f}</bpmn:outgoing></bpmn:startEvent>
<bpmn:task id="${b}" name="${S.proyecto.actividad}"><bpmn:incoming>${f}</bpmn:incoming><bpmn:outgoing>${g}</bpmn:outgoing></bpmn:task>
<bpmn:endEvent id="${c}" name="${S.proyecto.fin}"><bpmn:incoming>${g}</bpmn:incoming></bpmn:endEvent>
<bpmn:sequenceFlow id="${f}" sourceRef="${a}" targetRef="${b}"/><bpmn:sequenceFlow id="${g}" sourceRef="${b}" targetRef="${c}"/>
</bpmn:process><bpmndi:BPMNDiagram id="Diagram_${suffix}"><bpmndi:BPMNPlane id="Plane_${suffix}" bpmnElement="${p}">
<bpmndi:BPMNShape id="ShapeA_${suffix}" bpmnElement="${a}"><dc:Bounds x="160" y="180" width="36" height="36"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="ShapeB_${suffix}" bpmnElement="${b}"><dc:Bounds x="260" y="158" width="100" height="80"/></bpmndi:BPMNShape>
<bpmndi:BPMNShape id="ShapeC_${suffix}" bpmnElement="${c}"><dc:Bounds x="430" y="180" width="36" height="36"/></bpmndi:BPMNShape>
<bpmndi:BPMNEdge id="EdgeA_${suffix}" bpmnElement="${f}"><di:waypoint x="196" y="198"/><di:waypoint x="260" y="198"/></bpmndi:BPMNEdge>
<bpmndi:BPMNEdge id="EdgeB_${suffix}" bpmnElement="${g}"><di:waypoint x="360" y="198"/><di:waypoint x="430" y="198"/></bpmndi:BPMNEdge>
</bpmndi:BPMNPlane></bpmndi:BPMNDiagram></bpmn:definitions>`);
}
export function changeToken(id: string, modelRevision: number, scenarios: Readonly<Record<string, number>>, runIds: readonly string[]): string {
  return JSON.stringify([id, modelRevision, scenarios, runIds]);
}

/** What the change token of a repository (#498) reads from each process. */
export interface ProcessTokenPart {
  readonly slug: string;
  readonly name: string;
  readonly revision: number;
  readonly scenarioRevisions: Readonly<Record<string, number>>;
  readonly runIds: readonly string[];
}

/**
 * The change token of a project with more than one process: every process in order, so adding,
 * renaming, deleting or editing any of them — not only the one on the canvas — marks it dirty, and
 * switching tabs does not. A one-process project keeps `changeToken`, whose tuple the loose-diagram
 * save still parses (`App.tsx`).
 */
export function repositoryToken(id: string, processes: readonly ProcessTokenPart[]): string {
  return JSON.stringify([id, processes.map((p) => [p.slug, p.name, p.revision, p.scenarioRevisions, p.runIds])]);
}

export function tokenPart(process: ProcessDocument): ProcessTokenPart {
  return { slug: process.slug, name: process.name, revision: process.model.revision, scenarioRevisions: process.scenarioRevisions, runIds: process.runs.map((r) => r.id) };
}

/** The change token of a whole document, as saved or opened. */
export function documentToken(doc: ProjectDocument): string {
  return (doc.processes?.length ?? 0) > 0
    ? repositoryToken(doc.id, processesOf(doc).map(tokenPart))
    : changeToken(doc.id, doc.model.revision, doc.scenarioRevisions, doc.runs.map((r) => r.id));
}

/** The one model file of a project folder or `.lila`. */
export const MODELO_PROYECTO = 'model.bpmn';

/** `scenarios` with every `model` that named `suelto` naming the project's `model.bpmn` instead (#613). */
export function escenariosDelProyecto(scenarios: Readonly<Record<string, ScenarioDocument>>, suelto: string): Record<string, ScenarioDocument> {
  return Object.fromEntries(Object.entries(scenarios).map(([nombre, s]) => [nombre, s['model'] === suelto ? { ...s, model: MODELO_PROYECTO } : s]));
}

/**
 * A process of a loose diagram saved as a project (#613): its model is the project's `model.bpmn`
 * from then on, the name the manifest gives it, and its scenarios that named the loose file (a
 * CLI-style folder, `"model": "ventas.bpmn"`) name `model.bpmn`, or the project would not run once
 * reopened. A process already named `model.bpmn` comes back as it is.
 */
export function procesoDelProyecto<T extends Pick<ProcessDocument, 'model' | 'scenarios'>>(p: T): T {
  if (p.model.name === MODELO_PROYECTO) return p;
  return { ...p, model: { ...p.model, name: MODELO_PROYECTO }, scenarios: escenariosDelProyecto(p.scenarios, p.model.name) };
}

/** `doc`, a loose diagram (and the processes it grew), as the project «Save As» writes (#613). */
export function proyectoDeSuelto(doc: ProjectDocument): ProjectDocument {
  const top = procesoDelProyecto(doc);
  return doc.processes === undefined ? top : { ...top, processes: doc.processes.map(procesoDelProyecto) };
}

/** Editar un padre invalida sus descendientes; los escenarios independientes siguen actuales. */
export function nextScenarioRevisions(file: string, scenarios: Readonly<Record<string, ScenarioDocument>>, revisions: Readonly<Record<string, number>>): Record<string, number> {
  const affected = new Set([file]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, raw] of Object.entries(scenarios)) {
      if (typeof raw.extends === 'string' && affected.has(resolveScenarioPath(name, raw.extends)) && !affected.has(name)) { affected.add(name); grew = true; }
    }
  }
  return { ...revisions, ...Object.fromEntries([...affected].map((name) => [name, (revisions[name] ?? 0) + 1])) };
}
