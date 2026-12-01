// The adapter on real data: the example projects, the engine's parse, validation and edit operations.
import { describe, expect, it } from 'vitest';
import { newModelXml } from '../../project';
import { proyectoDeEjemplo } from '../../ejemplos';
import type { ProjectDocument } from '../../store/ProjectStore';
import { fakeEngine, MODEL, SEMANTIC_ISSUE } from '../testing/fixtures';
import {
  DEFAULT_DATA,
  editProcessXml,
  elementNames,
  engineReport,
  INSTALLED_ENGINE,
  loadBusiness,
  processGraph,
  ProcessEditError,
  structuralIssues,
  toWorkspaceProject,
  withProcessXml,
} from './adapter';

const unnamed = (k: string): string => `(${k})`;

function twoProcesses(): ProjectDocument {
  const doc = proyectoDeEjemplo('pedido');
  const second = { slug: 'billing', name: 'Billing', model: { id: 'Process_B', name: 'model.bpmn', xml: newModelXml('Billing'), revision: 0 }, scenarios: {}, scenarioRevisions: {}, runs: [] };
  return { ...doc, process: { slug: 'pedido', name: doc.name }, processes: [second] };
}

describe('workspace data adapter', () => {
  it('the business engine is installed; a project without catalog still gets files for it', () => {
    expect(INSTALLED_ENGINE).not.toBeNull();
    const files = DEFAULT_DATA.filesOf(proyectoDeEjemplo('pedido'))!;
    expect(Object.keys(files).sort()).toEqual(['lila-project.json', 'processes/restaurant-order/model.bpmn']);
    expect(JSON.parse(files['lila-project.json']!).version).toBe(2);
  });

  it('lists the processes of a one-process and a multi-process project', () => {
    expect(toWorkspaceProject(proyectoDeEjemplo('pedido')).processes.map((p) => p.name)).toEqual(['Restaurant order']);
    const many = toWorkspaceProject(twoProcesses());
    expect(many.processes.map((p) => [p.id, p.name, p.bpmnId])).toEqual([['pedido', 'Restaurant order', 'Process_Restaurante'], ['billing', 'Billing', 'Process_B']]);
  });

  it('loads the business model through a given engine, and reports its issues', async () => {
    const engine = fakeEngine({ issues: [SEMANTIC_ISSUE] });
    const business = await loadBusiness(proyectoDeEjemplo('pedido'), { engine, filesOf: () => ({}) });
    expect(business?.model).toBe(MODEL);
    expect(engineReport(engine, business)?.issues).toEqual([SEMANTIC_ISSUE]);
    expect(engineReport(null, business)).toBeNull();
    expect(await loadBusiness(proyectoDeEjemplo('pedido'), { engine: null, filesOf: () => ({}) })).toBeNull();
    expect(await loadBusiness(proyectoDeEjemplo('pedido'), { engine, filesOf: () => null })).toBeNull();
  });

  it('reports the engine\'s structural validation per process', async () => {
    const issues = await structuralIssues(proyectoDeEjemplo('pedido'), 'en');
    expect(issues.map((i) => [i.code, i.severity, i.processId, i.source])).toEqual([['W-MSGFLOW', 'warning', 'restaurant-order', 'structural']]);
    // An empty new process has no start and no end: real errors, in the active language.
    const empty = await structuralIssues(twoProcesses(), 'en');
    expect(empty.filter((i) => i.processId === 'billing').map((i) => i.code).sort()).toEqual(['E-SIN-END', 'E-SIN-START']);
  });

  it('turns an unreadable process into one issue instead of throwing', async () => {
    const doc = { ...proyectoDeEjemplo('pedido'), model: { ...proyectoDeEjemplo('pedido').model, xml: '<not-bpmn' } };
    const issues = await structuralIssues(doc, 'en');
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.severity === 'error')).toBe(true);
  });

  it('draws the business flow from the parsed BPMN, with the original ids and the flow names', async () => {
    const xml = proyectoDeEjemplo('pedido').model.xml;
    const spec = await processGraph(xml, unnamed);
    const names = elementNames(xml);
    expect(spec.nodes.length).toBeGreaterThan(5);
    for (const n of spec.nodes) expect(xml).toContain(`id="${n.id}"`);
    expect(spec.nodes.find((n) => n.label === 'Take order')?.kind).toBe('task');
    expect(spec.nodes.some((n) => n.kind === 'decision')).toBe(true);
    expect(spec.nodes.some((n) => n.kind === 'parallel')).toBe(true);
    expect(spec.edges.some((e) => e.label === 'Approved')).toBe(true);
    expect(names.get(spec.nodes[0]!.id)).toBeDefined();
  });

  it('marks call activities with the process they call', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="x">
<bpmn:process id="P" isExecutable="true">
<bpmn:startEvent id="S"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
<bpmn:callActivity id="C" name="Check dealer" calledElement="Process_B"><bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing></bpmn:callActivity>
<bpmn:endEvent id="E"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
<bpmn:sequenceFlow id="f1" sourceRef="S" targetRef="C"/><bpmn:sequenceFlow id="f2" sourceRef="C" targetRef="E"/>
</bpmn:process></bpmn:definitions>`;
    const spec = await processGraph(xml, unnamed);
    expect(spec.nodes.find((n) => n.id === 'C')).toMatchObject({ kind: 'call', calls: 'Process_B', label: 'Check dealer', meta: 'bpmn:callActivity' });
    expect(spec.nodes.find((n) => n.id === 'S')).toMatchObject({ kind: 'start', label: '(start)' });
  });

  it('edits a process through the engine\'s structured operations, all or none', async () => {
    const xml = proyectoDeEjemplo('pedido').model.xml;
    const before = await processGraph(xml, unnamed);
    const take = before.nodes.find((n) => n.label === 'Take order')!;
    const renamed = await editProcessXml(xml, [{ op: 'rename', id: take.id, name: 'Take the order' }], 'en');
    expect((await processGraph(renamed, unnamed)).nodes.find((n) => n.id === take.id)?.label).toBe('Take the order');

    const added = await editProcessXml(xml, [{ op: 'add', step: { id: 'Step_new', name: 'Check payment' }, after: take.id }], 'en');
    const graph = await processGraph(added, unnamed);
    expect(graph.nodes.find((n) => n.id === 'Step_new')?.label).toBe('Check payment');
    expect(graph.edges.some((e) => e.source === take.id && e.target === 'Step_new')).toBe(true);

    await expect(editProcessXml(xml, [{ op: 'rename', id: 'Nope', name: 'x' }], 'en')).rejects.toBeInstanceOf(ProcessEditError);
  });

  it('adds the first step to an empty process', async () => {
    const xml = await editProcessXml(newModelXml(), [{ op: 'add', step: { id: 'Step_1', name: 'First step' } }], 'en');
    expect((await processGraph(xml, unnamed)).nodes.map((n) => n.label)).toEqual(['First step']);
  });

  it('replaces one process\'s BPMN and leaves the others alone', () => {
    const doc = twoProcesses();
    const next = withProcessXml(doc, 'billing', '<x/>');
    expect(next.processes?.[0]?.model.xml).toBe('<x/>');
    expect(next.model.xml).toBe(doc.model.xml);
    expect(withProcessXml(doc, 'missing', '<x/>')).toBe(doc);
  });

  it('reads element names with XML entities decoded', () => {
    expect(elementNames('<task id="a" name="Fish &amp; chips"/><task id="b" name=""/>')).toEqual(new Map([['a', 'Fish & chips']]));
  });
});
