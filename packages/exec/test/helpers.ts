/** In-memory projects for the interpreter and validation tests. */
import { loadBusinessProject, type BusinessModel } from '../src/index.js';

export interface ProcessSpec {
  id: string;
  /** BPMN process id. */
  bpmn: string;
  /** Flow elements inside `<bpmn:process>`. */
  body: string;
  /** Root elements before the process (`<bpmn:message>`…). */
  roots?: string;
}

export function bpmnXml(p: ProcessSpec): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="Defs_${p.bpmn}" targetNamespace="urn:test">
${p.roots ?? ''}
  <bpmn:process id="${p.bpmn}" isExecutable="true">
${p.body}
  </bpmn:process>
</bpmn:definitions>
`;
}

/** `a->b` sequence flow ids are `F_a_b`. */
export function flow(from: string, to: string, extra = ''): string {
  return `<bpmn:sequenceFlow id="F_${from}_${to}" sourceRef="${from}" targetRef="${to}"${extra} />`;
}

const env = { revision: 1, modelFormat: 1 } as const;

export function obj(type: string, id: string, fields: Record<string, unknown>): Record<string, unknown> {
  return { type, id, name: (fields['name'] as string | undefined) ?? id, ...env, ...fields };
}

export function mod(id: string, dependencies: string[] = []): Record<string, unknown> {
  return obj('module', id, { dependencies });
}

export function rule(id: string, kind: string, expression: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return obj('rule', id, { module: 'module-a', kind, expression, ...extra });
}

export function binding(process: string, fields: Record<string, unknown>): Record<string, unknown> {
  return obj('process-binding', `process-binding-${process.replace(/^process-/, '')}`, { module: 'module-a', process, ...fields });
}

export function scenario(id: string, process: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return obj('scenario', id, { module: 'module-a', process, ...fields });
}

export const userEntity = obj('entity', 'entity-item', {
  module: 'module-a',
  businessId: 'itemId',
  fields: [
    { key: 'itemId', type: 'text', required: true, unique: true },
    { key: 'count', type: 'number', required: true, default: 0 },
  ],
});

export async function project(processes: ProcessSpec[], objects: Record<string, unknown>[], extraFiles: Record<string, string> = {}): Promise<BusinessModel> {
  const files: Record<string, string> = {
    'lila-project.json': JSON.stringify({
      version: 3,
      id: 'test',
      name: 'Test',
      processes: processes.map((p) => ({ id: p.id, slug: p.id.replace(/^process-/, ''), name: p.id, model: { id: p.bpmn, name: 'model.bpmn', revision: 1 }, scenarioRevisions: {} })),
    }),
    ...extraFiles,
  };
  for (const p of processes) files[`processes/${p.id.replace(/^process-/, '')}/model.bpmn`] = bpmnXml(p);
  for (const o of objects) files[`catalog/${o['type'] as string}/${o['id'] as string}.json`] = JSON.stringify(o);
  return loadBusinessProject(files);
}
