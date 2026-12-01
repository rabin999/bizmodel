// @vitest-environment jsdom
// Build editors and exploration over the REAL command layer and engine (the POC shop): every save
// is one command; a refusal says why and changes nothing; deleting a step also removes its binding.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { readProjectFiles } from '@bizmodel/exec/node';
import { AgentWorkspace, runCommand, type Files } from '@bizmodel/agent';
import { ModelEditingContext, type ModelEditing } from './editing';
import { checkExpressionLive, EntityFieldsEditor, LifecyclePanel, parseInputs, RuleEditor, ScenarioEditor, TransitionsEditor, WhyRule } from './Editors';
import { FlowView } from './FlowView';
import { workspaceProjectOf } from '../model/files';
import { POC } from '../review/testing';
import { button, click, installReactFlowShims, mount, settle, submit, type, type Mounted } from '../testing/dom';
import { W } from '../words';

vi.setConfig({ testTimeout: 60_000 });
beforeAll(installReactFlowShims);

let shop: Files;
beforeAll(async () => { shop = await readProjectFiles(join(POC, 'shop')); });
let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });

function editing(ws: AgentWorkspace, navigate = vi.fn()): ModelEditing {
  return { ws, canEdit: true, command: (name, input) => runCommand(ws, name, input), navigate, rev: 0 };
}

async function until(check: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for the UI');
    await settle(30);
  }
}

const raw = (ws: AgentWorkspace, path: string): Record<string, unknown> => JSON.parse(ws.view()[path]!) as Record<string, unknown>;

describe('Build editors (command layer)', () => {
  it('checks an expression live against the model', () => {
    expect(checkExpressionLive('case.quantity > 0', shop).ok).toBe(true);
    expect(checkExpressionLive('case.quantity > 0', shop).reads).toEqual(['case.quantity']);
    expect(checkExpressionLive('@rule-user-active and @rule-user-authorized', shop).uses).toHaveLength(2);
    expect(checkExpressionLive('@rule-user-active', shop).uses[0]).toBe(JSON.parse(shop['catalog/rule/rule-user-active.json']!).name);
    expect(checkExpressionLive('@rule-nope', shop).message).toBe(W.build.unknownRef('rule-nope'));
    expect(checkExpressionLive('eval(1)', shop).ok).toBe(false);
    expect(checkExpressionLive('case.quantity >', shop).ok).toBe(false);
    expect(checkExpressionLive('who.cares', shop).message).toBe(W.build.unknownName('who'));
  });

  it('edits a rule: invalid expressions cannot be saved; a valid one is written with its rationale', async () => {
    const ws = new AgentWorkspace({ ref: 'main', kind: 'working', files: shop });
    const onDone = vi.fn();
    m = await mount(<ModelEditingContext.Provider value={editing(ws)}><RuleEditor id="rule-quantity-positive" onDone={onDone} /></ModelEditingContext.Provider>);
    const expr = m.host.querySelector('.ws-expr textarea');
    await type(expr, 'case.quantity >');
    expect(expr?.getAttribute('aria-invalid')).toBe('true');
    expect(button(m.host, W.build.save)!.disabled).toBe(true);
    await type(expr, 'case.quantity >= 1');
    await type(m.host.querySelectorAll('.ws-editor-form textarea')[2], 'A reservation of nothing is a mistake.');
    await submit(m.host.querySelector('.ws-editor-form'));
    await until(() => onDone.mock.calls.length > 0);
    const r = raw(ws, 'catalog/rule/rule-quantity-positive.json');
    expect(r['expression']).toBe('case.quantity >= 1');
    expect(r['rationale']).toBe('A reservation of nothing is a mistake.');
  });

  it('a refused save says why and changes nothing', async () => {
    const ws = new AgentWorkspace({ ref: 'v1', kind: 'readonly', files: shop, baseline: { ref: 'v1', files: shop } });
    m = await mount(<ModelEditingContext.Provider value={editing(ws)}><RuleEditor id="rule-quantity-positive" onDone={() => {}} /></ModelEditingContext.Provider>);
    await submit(m.host.querySelector('.ws-editor-form'));
    await until(() => m!.host.querySelector('[role="alert"]') !== null);
    expect(m.host.querySelector('[role="alert"]')?.textContent).toContain('cannot change');
    expect(ws.view()).toBe(shop);
  });

  it('adds and removes entity fields', async () => {
    const ws = new AgentWorkspace({ ref: 'main', kind: 'working', files: shop });
    const fields = (): { key: string; type: string }[] => raw(ws, 'catalog/entity/entity-product.json')['fields'] as { key: string; type: string }[];
    const count = fields().length;
    const onDone = vi.fn();
    m = await mount(<ModelEditingContext.Provider value={editing(ws)}><EntityFieldsEditor id="entity-product" onDone={onDone} /></ModelEditingContext.Provider>);
    await click(button(m.host, W.build.addField));
    let rows = m.host.querySelectorAll('.ws-field-row');
    await type(rows[rows.length - 1]!.querySelectorAll('input')[0], 'weight');
    await type(rows[rows.length - 1]!.querySelector('select'), 'decimal');
    await submit(m.host.querySelector('.ws-editor-form'));
    await until(() => onDone.mock.calls.length > 0 || m!.host.querySelector('[role="alert"]') !== null);
    expect(m.host.querySelector('[role="alert"]')).toBeNull();
    expect(fields().find((f) => f.key === 'weight')?.type).toBe('decimal');
    expect(fields()).toHaveLength(count + 1);
    await m.unmount();
    m = await mount(<ModelEditingContext.Provider value={editing(ws)}><EntityFieldsEditor id="entity-product" onDone={onDone} /></ModelEditingContext.Provider>);
    rows = m.host.querySelectorAll('.ws-field-row');
    await click(rows[rows.length - 1]!.querySelector('.ws-icon-button'));
    await submit(m.host.querySelector('.ws-editor-form'));
    await until(() => onDone.mock.calls.length > 1);
    expect(fields().map((f) => f.key)).not.toContain('weight');
  });

  it('changes state machine transitions (guard rule) and scenario expectations; reports the scenario check', async () => {
    const ws = new AgentWorkspace({ ref: 'main', kind: 'working', files: shop });
    const machine = [...Object.keys(shop)].find((p) => p.startsWith('catalog/state-machine/'))!;
    const id = machine.split('/')[2]!.replace('.json', '');
    const onDone = vi.fn();
    m = await mount(<ModelEditingContext.Provider value={editing(ws)}><TransitionsEditor id={id} onDone={onDone} /></ModelEditingContext.Provider>);
    const guard = m.host.querySelectorAll('.ws-field-row select')[2] as HTMLSelectElement;
    await type(guard, 'rule-user-active');
    await submit(m.host.querySelector('.ws-editor-form'));
    await until(() => onDone.mock.calls.length > 0);
    const t = (raw(ws, machine)['transitions'] as { guard?: string }[])[0]!;
    expect(t.guard).toBe('rule-user-active');
    await m.unmount();

    expect(parseInputs('quantity = 3\nnote = hello').inputs).toEqual({ quantity: 3, note: 'hello' });
    expect(parseInputs('nonsense').bad).toBe('nonsense');
    m = await mount(<ModelEditingContext.Provider value={editing(ws)}><ScenarioEditor id="scenario-reserve-above-stock" processes={[]} onDone={() => {}} /></ModelEditingContext.Provider>);
    await type(m.host.querySelectorAll('.ws-editor-form select')[0], 'completed');
    await submit(m.host.querySelector('.ws-editor-form'));
    await until(() => m!.host.querySelector('.ws-done') !== null || m!.host.querySelector('[role="alert"]') !== null);
    expect((raw(ws, 'catalog/scenario/scenario-reserve-above-stock.json')['expected'] as { outcome: string }).outcome).toBe('completed');
  });

  it('deleting a step in the flow also removes its binding entry; gateway conditions are bound to rules', async () => {
    const ws = new AgentWorkspace({ ref: 'main', kind: 'working', files: shop });
    const project = workspaceProjectOf(ws.view(), 'Shop');
    const process = project.processes.find((p) => p.id === 'reserve-stock')!;
    const bindingPath = Object.keys(shop).find((p) => p.startsWith('catalog/process-binding/') && JSON.parse(shop[p]!).process === 'process-reserve-stock')!;
    const step = Object.keys((JSON.parse(shop[bindingPath]!) as { elements: Record<string, unknown> }).elements)[0]!;
    m = await mount(<ModelEditingContext.Provider value={editing(ws)}>
      <FlowView process={process} processes={project.processes} editable modelProcessId="process-reserve-stock" />
    </ModelEditingContext.Provider>);
    await until(() => m!.host.querySelector(`.react-flow__node[data-id="${step}"]`) !== null);
    // Lanes: the step sits in its module's lane.
    expect(m.host.querySelector('.ws-lane-label')?.textContent).toBe('Inventory');
    await click(m.host.querySelector(`.react-flow__node[data-id="${step}"]`));
    await click(button(m.host, 'Delete step'));
    await until(() => !(ws.view()[process.xml === '' ? '' : `processes/reserve-stock/model.bpmn`] ?? '').includes(`id="${step}"`));
    const binding = JSON.parse(ws.view()[bindingPath]!) as { elements: Record<string, unknown> };
    expect(Object.keys(binding.elements)).not.toContain(step);
  });

  it('why this rule and an entity lifecycle, with clickable uses', async () => {
    const ws = new AgentWorkspace({ ref: 'main', kind: 'working', files: shop });
    const navigate = vi.fn();
    m = await mount(<ModelEditingContext.Provider value={editing(ws, navigate)}><WhyRule id="rule-user-can-sell" /><LifecyclePanel entityId="entity-user" /></ModelEditingContext.Provider>);
    await until(() => m!.host.querySelectorAll('.ws-explore').length === 2);
    expect(m.host.textContent).toContain(W.explore.usedBy);
    await click(m.host.querySelector('.ws-explore .ws-chip'));
    expect(navigate).toHaveBeenCalled();
    expect(m.host.querySelectorAll('.ws-lifecycle-row').length).toBeGreaterThan(1);
  });
});
