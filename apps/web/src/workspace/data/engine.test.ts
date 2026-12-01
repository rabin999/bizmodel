// The real business engine (`@bizmodel/exec`) through the workspace adapter, on the proof-of-concept
// projects in `examples/poc-business`: model mapping, validation, runs, scenario checks, and the
// version 3 project round trip (catalog kept on save).
import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { proyectoDeEjemplo } from '../../ejemplos';
import { encodeProject, readLila } from '../../project';
import { v3Of } from '../../projectV3';
import { businessFilesOf, DEFAULT_DATA, engineReport, loadBusiness, toWorkspaceProject } from './adapter';
import { stateLabel } from './engine';
import { businessExample, businessExampleFiles } from './examples';
import type { BusinessProject, Scenario } from './types';

const engine = DEFAULT_DATA.engine!;

async function shop(): Promise<{ project: BusinessProject; doc: ReturnType<typeof businessExample> }> {
  const doc = businessExample('shop');
  const project = await loadBusiness(doc);
  if (project === null) throw new Error('no model');
  return { project, doc };
}

const scenario = (p: BusinessProject, id: string): Scenario => p.model.scenarios.find((s) => s.id === id)!;

describe('business engine through the adapter', () => {
  it('the gallery example is the POC folder: manifest, 10 processes, the whole catalog', () => {
    const files = businessExampleFiles('shop');
    expect(Object.keys(files).filter((f) => f.startsWith('catalog/')).length).toBe(55);
    expect(Object.keys(files).filter((f) => f.endsWith('.bpmn')).length).toBe(10);
    expect(files['lila-project.json']).toContain('"version": 3');
  });

  it('maps the shop model: 3 modules with their processes, entities, machines, rules and scenarios', async () => {
    const { project, doc } = await shop();
    const m = project.model;
    expect(toWorkspaceProject(doc).processes).toHaveLength(10);
    expect(m.modules.map((x) => x.name).sort()).toEqual(['Authentication & Users', 'Inventory', 'Product management']);
    const auth = m.modules.find((x) => x.id === 'module-auth')!;
    expect(auth.processIds).toEqual(expect.arrayContaining(['register', 'authorize-seller', 'suspend-user']));
    expect(m.modules.find((x) => x.id === 'module-inventory')!.dependsOn).toEqual(['module-product']);
    expect(m.entities.map((e) => e.name).sort()).toEqual(['Product', 'Reservation', 'Stock', 'User']);
    const product = m.entities.find((e) => e.id === 'entity-product')!;
    expect(product.fields.find((f) => f.id === 'sellerId')).toMatchObject({ name: 'Seller', type: 'reference', references: 'entity-user', required: true });
    expect(product.stateMachineId).toBe('state-machine-product');
    const user = m.stateMachines.find((s) => s.id === 'state-machine-user')!;
    expect(user.states.map((s) => s.name)).toEqual(['Pending', 'Active', 'Suspended', 'Closed']);
    expect(user.states.find((s) => s.id === 'closed')?.final).toBe(true);
    // "Close" leaves from three states: three edges.
    expect(user.transitions.filter((t) => t.to === 'closed').map((t) => t.from)).toEqual(['pending', 'active', 'suspended']);
    expect(m.rules).toHaveLength(15);
    expect(m.rules.find((r) => r.id === 'rule-user-can-sell')).toMatchObject({
      description: 'Only active users with the seller or admin role may manage products.',
      rationale: 'Shop policy: suspended accounts keep their data but cannot act.',
      expression: '@rule-user-active and @rule-user-authorized',
    });
    expect(m.scenarios).toHaveLength(20);
    expect(scenario(project, 'scenario-create-product-suspended')).toMatchObject({ processId: 'create-product', expectedOutcome: 'Failed (E-VALIDATION-FAILED)' });
  });

  it('validates the shop: no issues, and the check says it is bounded', async () => {
    const { project } = await shop();
    const report = engineReport(engine, project)!;
    expect(report.issues).toEqual([]);
    expect(report.bounded).toMatch(/^Bounded check, not exhaustive/);
  });

  it('opens Consultant Trade Rewards from the gallery: no issues, every scenario meets its expectation', async () => {
    const project = (await loadBusiness(businessExample('consultant-trade-rewards')))!;
    const report = engineReport(engine, project)!;
    expect(report.issues).toEqual([]);
    expect(Object.keys(businessExampleFiles('consultant-trade-rewards'))).toContain('catalog/decision/decision-points-rate.json');
    const run = engine.createRun(project, scenario(project, 'scenario-redeem-concurrent'));
    while (run.step() !== null);
    expect(run.done).toBe(true);
  });

  it('finds the invariant defect of broken-inventory, with where, why and how to reproduce', async () => {
    const project = (await loadBusiness(businessExample('broken-inventory')))!;
    const issue = engineReport(engine, project)!.issues.find((i) => i.code === 'E-INVARIANT-VIOLATION')!;
    expect(issue).toMatchObject({ severity: 'error', processId: 'reserve-stock', source: 'semantic' });
    expect(issue.locationIds).toEqual(expect.arrayContaining(['reserve', 'rule-stock-never-negative']));
    expect(issue.reproduction?.[0]).toContain('scenario-reserve-two');
    expect(issue.suggestion).toBeTruthy();
    expect(issue.affectedBehaviour).toBeTruthy();
  });

  it('runs a suspended seller creating a product: the called process fails, the transaction rolls back', async () => {
    const { project, doc } = await shop();
    const run = engine.createRun(project, scenario(project, 'scenario-create-product-suspended'));
    const first = run.step()!;
    expect(first).toMatchObject({ step: 1, frame: { processId: 'create-product', depth: 0 }, kind: 'start' });
    const trace = run.runToEnd();
    expect(run.done).toBe(true);
    expect(trace.map((t) => t.frame.processId)).toEqual(['create-product', 'create-product', 'create-product', 'authorize-seller', 'authorize-seller', 'authorize-seller']);
    // Every element id is a BPMN id of its process, so the diagram highlight finds it.
    const xmlOf = new Map(toWorkspaceProject(doc).processes.map((p) => [p.id, p.xml]));
    for (const t of trace) expect(xmlOf.get(t.frame.processId)).toContain(`id="${t.elementId}"`);
    expect(trace[1]!.dataChanges.map((c) => [c.entity, c.recordId, c.field, c.after])).toContainEqual(['Product', 'p1', 'Title', 'Red mug']);
    const last = trace[trace.length - 1]!;
    expect(last.failure).toMatchObject({ code: 'E-VALIDATION-FAILED', rolledBack: 1 });
    expect(last.explanation?.join('\n')).toContain('User may sell');
    expect(run.outcome()).toMatchObject({ status: 'failed' });
    // The draft is gone after the rollback.
    expect(run.snapshot()['Product']).toEqual([]);
    expect(engine.checkScenario!(project, 'scenario-create-product-suspended')).toEqual({ passed: true, mismatches: [] });
  });

  it('registers a verified user: a simulated email, a decision with its reason, Pending → Active', async () => {
    const { project } = await shop();
    const trace = engine.createRun(project, scenario(project, 'scenario-register-verified')).runToEnd();
    const email = trace.flatMap((t) => t.externalActions)[0]!;
    expect(email).toMatchObject({ name: 'send verification email', system: 'Email service' });
    const decision = trace.find((t) => t.decision !== undefined)!.decision!;
    expect(decision.outcome).toBe('Yes');
    expect(decision.explanation).toContain('Email verified');
    expect(trace.flatMap((t) => t.stateChanges)).toContainEqual({ entity: 'User', recordId: 'u4', from: 'Pending', to: 'Active' });
  });

  it('a reservation above stock is rejected; with the input changed it runs as a new case, not compared', async () => {
    const { project } = await shop();
    const above = scenario(project, 'scenario-reserve-above-stock');
    const run = engine.createRun(project, above);
    run.runToEnd();
    expect(run.outcome()?.status).toBe('failed');
    expect(engine.checkScenario!(project, above.id).passed).toBe(true);
    const qty = above.inputs.find((i) => i.name === 'quantity')!;
    const smaller = engine.createRun(project, above, { [qty.name]: '1' });
    smaller.runToEnd();
    expect(smaller.outcome()?.status).toBe('completed');
  });

  it('releases stock as expected', async () => {
    const { project } = await shop();
    const run = engine.createRun(project, scenario(project, 'scenario-release-stock'));
    run.runToEnd();
    expect(run.outcome()?.status).toBe('completed');
    expect(engine.checkScenario!(project, 'scenario-release-stock').passed).toBe(true);
  });

  it('an unknown scenario or process cannot start, and says why in words', async () => {
    const { project } = await shop();
    expect(() => engine.createRun(project, { id: 'scenario-nope', name: 'x', processId: 'nope', inputs: [] })).toThrow(/scenario/i);
  });

  it('a project without a catalog loads with an empty model and its structural checks', async () => {
    const project = (await loadBusiness(proyectoDeEjemplo('pedido')))!;
    expect(project.model.entities).toEqual([]);
    expect(project.model.modules).toEqual([]);
    const report = engineReport(engine, project)!;
    // Nothing is bound to the process yet: a note, not an error.
    expect(report.issues.map((i) => [i.code, i.severity, i.processId])).toEqual([['I-UNBOUND-PROCESS', 'info', 'restaurant-order']]);
  });

  it('a version 3 project saves as version 3, keeps its catalog byte for byte, and reopens', () => {
    const doc = businessExample('shop');
    const files = businessExampleFiles('shop');
    const bytes = encodeProject(doc);
    const entries = unzipSync(bytes);
    const manifest = JSON.parse(strFromU8(entries['lila-project.json']!)) as { version: number; processes: { id: string; slug: string }[] };
    expect(manifest.version).toBe(3);
    expect(manifest.processes.find((p) => p.slug === 'create-product')?.id).toBe('process-create-product');
    for (const [name, text] of Object.entries(files)) if (name.startsWith('catalog/')) expect(strFromU8(entries[name]!)).toBe(text);
    const again = readLila(bytes);
    expect(again.id).toBe(doc.id);
    expect(Object.keys(v3Of(again.id)!.catalog)).toHaveLength(55);
    expect(Object.keys(businessFilesOf(again)!).filter((f) => f.startsWith('catalog/'))).toHaveLength(55);
  });

  it('reads a state id as a word', () => {
    expect(stateLabel('on-hold')).toBe('On hold');
    expect(stateLabel('active')).toBe('Active');
  });
});
