// The command layer: valid and invalid input for every command, constraint checks on each
// change, approved targets refused, and the staged / explain / confirm / apply rules of a draft.
import { describe, expect, it, vi } from 'vitest';
import { loadBusinessProject } from '@bizmodel/exec';
import { AgentError, readNotes, runCommand, type AgentWorkspace, type ChangeSet } from '../src/index.js';
import { approvedWorkspace, shopFiles, workingWorkspace } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });

async function refused(p: Promise<unknown>, code: string, pattern?: RegExp): Promise<AgentError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AgentError);
    expect((e as AgentError).code).toBe(code);
    if (pattern !== undefined) expect((e as AgentError).message).toMatch(pattern);
    return e as AgentError;
  }
  throw new Error(`expected ${code}, but it succeeded`);
}

async function base(): Promise<AgentWorkspace> {
  const ws = workingWorkspace();
  await runCommand(ws, 'upsert_module', { id: 'module-auth', name: 'Auth' });
  await runCommand(ws, 'upsert_entity', { id: 'entity-user', module: 'module-auth', name: 'User', businessId: 'userId', fields: [{ key: 'userId', type: 'text', required: true, unique: true }, { key: 'email', type: 'text', required: true, unique: true }] });
  return ws;
}

describe('modules, entities, machines, rules', () => {
  it('creates and extends objects, bumping the revision and keeping what was not given', async () => {
    const ws = await base();
    const c = await runCommand(ws, 'upsert_entity', { id: 'entity-user', fields: [{ key: 'name', type: 'text' }] });
    expect(c).toMatchObject({ command: 'upsert_entity', staged: false, files: [{ path: 'catalog/entity/entity-user.json', change: 'modified' }], objects: ['entity-user'] });
    const user = (await ws.model()).catalog.entities.get('entity-user')!;
    expect(user.fields.map((f) => f.key)).toEqual(['userId', 'email', 'name']);
    expect(user.revision).toBe(2);
    // The same content again is no change.
    const again = await runCommand(ws, 'upsert_entity', { id: 'entity-user', fields: [{ key: 'name', type: 'text' }] });
    expect(again.files).toEqual([]);
    expect(again.summary).toMatch(/no change/);
  });

  it('refuses invalid input with the reason, and nothing is written', async () => {
    const ws = await base();
    const before = { ...ws.view() };
    await refused(runCommand(ws, 'upsert_module', {}), 'E-INPUT', /needs a name/);
    await refused(runCommand(ws, 'upsert_module', { id: 'auth', name: 'x' }), 'E-INPUT', /module-/);
    await refused(runCommand(ws, 'upsert_module', { id: 'module-x', name: 'x', dependencies: ['module-nope'] }), 'E-INPUT', /does not exist/);
    await refused(runCommand(ws, 'upsert_module', { id: 'module-auth', dependencies: ['module-auth'] }), 'E-INPUT', /itself/);
    await refused(runCommand(ws, 'upsert_module', { id: 'module-auth', name: 'x', extra: 1 }), 'E-INPUT', /extra|Unrecognized/i);
    await refused(runCommand(ws, 'upsert_entity', { id: 'entity-x', module: 'module-nope', name: 'X', fields: [{ key: 'a', type: 'text' }] }), 'E-INPUT', /module-nope does not exist/);
    await refused(runCommand(ws, 'upsert_entity', { id: 'entity-x', module: 'module-auth', name: 'X', fields: [{ key: 'state', type: 'text' }] }), 'E-INPUT', /reserved/);
    await refused(runCommand(ws, 'upsert_entity', { id: 'entity-x', module: 'module-auth', name: 'X', fields: [{ key: 'a', type: 'enum' }] }), 'E-INPUT', /values/);
    await refused(runCommand(ws, 'upsert_entity', { id: 'entity-x', module: 'module-auth', name: 'X', fields: [{ key: 'o', type: 'reference', reference: { entity: 'entity-nope' } }] }), 'E-INPUT', /entity-nope/);
    await refused(runCommand(ws, 'upsert_entity', { id: 'entity-x', module: 'module-auth', name: 'X', fields: [{ key: '__proto__', type: 'text' }] }), 'E-INPUT');
    await refused(runCommand(ws, 'upsert_entity', { id: 'module-auth', module: 'module-auth', name: 'X', fields: [{ key: 'a', type: 'text' }] }), 'E-INPUT', /entity-/);
    await refused(runCommand(ws, 'upsert_rule', { id: 'rule-x', module: 'module-auth', name: 'X', kind: 'condition', expression: 'case.a ==' }), 'E-INPUT', /E-EXPR/);
    await refused(runCommand(ws, 'upsert_rule', { id: 'rule-x', module: 'module-auth', name: 'X', kind: 'condition', expression: '@rule-nope' }), 'E-INPUT', /@rule-nope does not exist/);
    // Validation gap 2: a long operator chain is an expression limit, not a stack overflow.
    const chain = `${Array.from({ length: 1981 }, () => '1').join('+')} > 0`;
    await refused(runCommand(ws, 'upsert_rule', { id: 'rule-x', module: 'module-auth', name: 'X', kind: 'condition', expression: chain }), 'E-INPUT', /E-EXPR-LIMIT.*more than 128 operators/);
    await refused(runCommand(ws, 'upsert_rule', { id: 'rule-x', module: 'module-auth', name: 'X', kind: 'condition', expression: '@module-auth' }), 'E-INPUT', /expressions name rules and entities/);
    await refused(runCommand(ws, 'upsert_rule', { id: 'rule-x', module: 'module-auth', name: 'X', kind: 'condition', expression: 'true', checkOnSave: true }), 'E-INPUT', /checkOnSave/);
    await refused(runCommand(ws, 'upsert_state_machine', { id: 'state-machine-user', module: 'module-auth', entity: 'entity-user', name: 'L', initial: 'a', states: ['b'] }), 'E-INPUT', /state a/);
    await refused(runCommand(ws, 'upsert_state_machine', { id: 'state-machine-user', module: 'module-auth', entity: 'entity-user', name: 'L', initial: 'a', states: ['a'], transitions: [{ id: 't', from: ['a'], to: 'z' }] }), 'E-INPUT', /state z/);
    await refused(runCommand(ws, 'upsert_state_machine', { id: 'state-machine-user', module: 'module-auth', entity: 'entity-user', name: 'L', initial: 'a', states: ['a'], transitions: [{ id: 't', from: ['a'], to: 'a', guard: 'rule-nope' }] }), 'E-INPUT', /rule-nope/);
    await refused(runCommand(ws, 'no_such_command', {}), 'E-UNKNOWN-TOOL');
    expect(ws.view()).toEqual(before);
    expect(ws.log.length).toBe(2);
  });

  it('one machine per entity; checkOnSave attaches a validation rule to its entity', async () => {
    const ws = await base();
    await runCommand(ws, 'upsert_state_machine', { id: 'state-machine-user', module: 'module-auth', entity: 'entity-user', name: 'L', initial: 'a', states: ['a', 'b'], transitions: [{ id: 't', from: ['a'], to: 'b' }] });
    await refused(runCommand(ws, 'upsert_state_machine', { id: 'state-machine-user-2', module: 'module-auth', entity: 'entity-user', name: 'L', initial: 'a', states: ['a'] }), 'E-INPUT', /already has a state machine/);
    const c = await runCommand(ws, 'upsert_rule', { id: 'rule-email', module: 'module-auth', name: 'E', kind: 'validation', entity: 'entity-user', expression: 'contains(record.email, "@")', checkOnSave: true });
    expect(c.objects).toEqual(['rule-email', 'entity-user']);
    expect((await ws.model()).catalog.entities.get('entity-user')!.validations).toEqual(['rule-email']);
  });
});

describe('processes, bindings, scenarios', () => {
  async function withProcess(): Promise<AgentWorkspace> {
    const ws = await base();
    await runCommand(ws, 'upsert_rule', { id: 'rule-ok', module: 'module-auth', name: 'OK', kind: 'condition', expression: 'case.ok == true' });
    const c = await runCommand(ws, 'create_process', {
      id: 'process-sign-up',
      module: 'module-auth',
      name: 'Sign up',
      outline: { name: 'Sign up', steps: [{ id: 'save', name: 'Save user' }, { id: 'ok', type: 'xor', name: 'OK?', branches: [{ label: 'Yes', to: 'done' }, { label: 'No', end: true, default: true }] }, { id: 'done', name: 'Done', end: true }] },
    });
    expect(c.objects).toEqual(['process-sign-up', 'process-binding-sign-up']);
    expect((c.details as { gatewayFlows: { id: string }[] }).gatewayFlows.map((f) => f.id)).toContain('Flow_ok_done');
    return ws;
  }

  it('creates a process from an outline (manifest, BPMN, binding) and binds actions and gateway conditions', async () => {
    const ws = await withProcess();
    const model = await ws.model();
    expect(model.processes.get('process-sign-up')!.bpmnProcessId).toBe('Process_SignUp');
    const b = await runCommand(ws, 'bind_process', {
      process: 'process-sign-up',
      contract: { inputs: [{ name: 'userId', type: 'text' }, { name: 'email', type: 'text' }, { name: 'ok', type: 'boolean' }] },
      elements: { save: { actions: [{ kind: 'create', entity: 'entity-user', values: { userId: 'case.userId', email: 'case.email' } }] } },
      flows: { Flow_ok_done: { condition: 'rule-ok' } },
    });
    expect(b.validation.errors).toBe(0);
    const s = await runCommand(ws, 'upsert_scenario', { id: 'scenario-sign-up', process: 'process-sign-up', name: 'Sign up', inputs: { userId: 'u1', email: 'a@b.c', ok: true }, expected: { outcome: 'completed', visited: ['done'] } });
    expect(s.details).toMatchObject({ check: { passed: true, outcome: 'completed' } });
    expect((await ws.model()).catalog.scenarios.get('scenario-sign-up')!.module).toBe('module-auth');
    // A wrong expectation is written (it is the person's statement) but reported as not met by the engine.
    const wrong = await runCommand(ws, 'upsert_scenario', { id: 'scenario-sign-up-wrong', process: 'process-sign-up', name: 'Wrong', inputs: { userId: 'u1', email: 'a@b.c', ok: false }, expected: { outcome: 'completed', visited: ['done'] } });
    expect(wrong.details).toMatchObject({ check: { passed: false } });
  });

  it('refuses bindings that name what is not there', async () => {
    const ws = await withProcess();
    await refused(runCommand(ws, 'bind_process', { process: 'process-nope' }), 'E-INPUT', /does not exist/);
    await refused(runCommand(ws, 'bind_process', { process: 'process-sign-up', elements: { nope: { actions: [] } } }), 'E-INPUT', /not an element/);
    await refused(runCommand(ws, 'bind_process', { process: 'process-sign-up', elements: { save: { actions: [{ kind: 'create', entity: 'entity-nope' }] } } }), 'E-INPUT', /entity-nope/);
    await refused(runCommand(ws, 'bind_process', { process: 'process-sign-up', elements: { save: { actions: [{ kind: 'validate', rule: 'entity-user' }] } } }), 'E-INPUT', /is a entity, not a rule/);
    await refused(runCommand(ws, 'bind_process', { process: 'process-sign-up', elements: { save: { actions: [{ kind: 'create', entity: 'entity-user', values: { userId: 'case.' } }] } } }), 'E-INPUT', /E-EXPR/);
    await refused(runCommand(ws, 'bind_process', { process: 'process-sign-up', elements: { save: { actions: [], call: { process: 'process-sign-up' } } } }), 'E-INPUT', /not a call activity/);
    await refused(runCommand(ws, 'bind_process', { process: 'process-sign-up', flows: { 'Flow_save_ok': { condition: 'rule-ok' } } }), 'E-INPUT', /gateway|not a flow/);
    await refused(runCommand(ws, 'bind_process', { process: 'process-sign-up', flows: { Flow_ok_done: { condition: 'rule-nope' } } }), 'E-INPUT', /rule-nope/);
    await refused(runCommand(ws, 'bind_process', { process: 'process-sign-up', elements: { save: { actions: [{ kind: 'eval', code: 'x' }] } } }), 'E-INPUT');
    await refused(runCommand(ws, 'create_process', { id: 'process-sign-up', module: 'module-auth', name: 'Again', outline: { name: 'x', steps: [{ id: 'a', end: true }] } }), 'E-INPUT', /exists/);
    await refused(runCommand(ws, 'create_process', { id: 'process-bad', module: 'module-auth', name: 'Bad', outline: { name: 'x', steps: [{ id: 'a', next: 'nowhere' }] } }), 'E-INPUT', /outline/);
    await refused(runCommand(ws, 'create_process', { id: 'process-calls', module: 'module-auth', name: 'Calls', outline: { name: 'x', steps: [{ id: 'c', type: 'callActivity', end: true }] }, calls: { c: 'process-nope' } }), 'E-INPUT', /process-nope/);
    await refused(runCommand(ws, 'upsert_scenario', { id: 'scenario-x', process: 'process-sign-up', name: 'x', initialStore: { 'entity-nope': [] } }), 'E-INPUT', /entity-nope/);
  });

  it('edits a process with edit operations; removing a step also removes its binding entries', async () => {
    const ws = await withProcess();
    await runCommand(ws, 'bind_process', { process: 'process-sign-up', elements: { done: { actions: [{ kind: 'calculate', expression: 'true', as: 'finished' }] } }, flows: { Flow_ok_done: { condition: 'rule-ok' } } });
    const e = await runCommand(ws, 'edit_process', { process: 'process-sign-up', operations: [{ op: 'add', step: { id: 'notify', name: 'Notify' }, after: 'save' }] });
    expect((e.details as { elements: { id: string }[] }).elements.map((x) => x.id)).toContain('notify');
    const r = await runCommand(ws, 'edit_process', { process: 'process-sign-up', operations: [{ op: 'remove', id: 'done' }] });
    expect((r.details as { cleanedBindingEntries: string[] }).cleanedBindingEntries).toContain('done');
    expect(r.files.map((f) => f.path)).toEqual(expect.arrayContaining(['processes/sign-up/model.bpmn', expect.stringMatching(/^catalog\/process-binding\//)]));
    expect(r.validation.introduced.map((i) => i.code)).not.toContain('E-BINDING-ELEMENT');
    const binding = (await ws.model()).catalog.bindingOf('process-sign-up')!;
    expect(Object.keys(binding.elements)).not.toContain('done');
    await refused(runCommand(ws, 'edit_process', { process: 'process-sign-up', operations: [{ op: 'remove', id: 'nothing-here' }] }), 'E-INPUT', /operations/);
    await refused(runCommand(ws, 'edit_process', { process: 'process-sign-up', operations: [] }), 'E-INPUT');
  });

  it('call activities: calledElement set from the process id, then the call contract is bound', async () => {
    const ws = await withProcess();
    const c = await runCommand(ws, 'create_process', { id: 'process-outer', module: 'module-auth', name: 'Outer', outline: { name: 'Outer', steps: [{ id: 'call', type: 'callActivity', name: 'Sign up', end: true }] }, calls: { call: 'process-sign-up' } });
    expect(c.validation.introduced.map((i) => i.code)).not.toContain('W-CALLED-ELEMENT');
    const model = await ws.model();
    expect(model.processes.get('process-outer')!.calledElements.get('call')).toBe('Process_SignUp');
    const b = await runCommand(ws, 'bind_process', { process: 'process-outer', elements: { call: { actions: [], call: { process: 'process-sign-up', inputs: { userId: 'case.userId' } } } } });
    expect(b.validation.resolved).toBeGreaterThan(0);
  });
});

describe('assumptions and decisions are model objects', () => {
  it('records, resolves and removes them; about must name real objects', async () => {
    const ws = await base();
    await runCommand(ws, 'record_decision', { id: 'decision-roles', question: 'Which roles exist?', options: ['customer/seller', 'customer/seller/admin'], about: ['entity-user'] });
    await refused(runCommand(ws, 'record_decision', { id: 'decision-roles', status: 'resolved' }), 'E-INPUT', /resolution/);
    await runCommand(ws, 'record_decision', { id: 'decision-roles', status: 'resolved', resolution: 'customer, seller, admin' });
    await runCommand(ws, 'record_assumption', { id: 'assumption-ids', statement: 'Ids come from the caller.', about: ['entity-user'] });
    await refused(runCommand(ws, 'record_assumption', { id: 'assumption-x', statement: 'x', about: ['entity-nope'] }), 'E-INPUT', /entity-nope/);
    expect(readNotes(ws.view()).map((n) => [n.id, n.status])).toEqual([['assumption-ids', 'open'], ['decision-roles', 'resolved']]);
    expect(ws.label('entity-user').label).toBe('assumption');
    // Notes are kept as catalog objects the engine does not interpret.
    const model = await loadBusinessProject(ws.view());
    expect(model.problems).toEqual([]);
    expect(model.foreign).toEqual(['catalog/assumption/assumption-ids.json', 'catalog/decision/decision-roles.json']);
    await runCommand(ws, 'remove_object', { id: 'assumption-ids' });
    expect(readNotes(ws.view()).map((n) => n.id)).toEqual(['decision-roles']);
    await refused(runCommand(ws, 'remove_object', { id: 'process-x' }), 'E-INPUT');
  });
});

describe('approved versions and drafts', () => {
  it('refuses every command on an approved version; create a draft first', async () => {
    const files = await shopFiles();
    const { ws, store } = approvedWorkspace(files);
    await refused(runCommand(ws, 'upsert_module', { id: 'module-auth', name: 'Changed' }), 'E-IMMUTABLE', /create_draft/);
    await refused(runCommand(ws, 'remove_object', { id: 'rule-user-active' }), 'E-IMMUTABLE');
    await refused(ws.apply(async () => true), 'E-IMMUTABLE');
    expect(ws.view()).toBe(files);
    // The store refuses writes to a version too (second line of defence).
    await refused(store.write('v1', [{ path: 'catalog/module/module-auth.json', text: '{}' }]), 'E-IMMUTABLE');
    expect(store.versions.get('v1')).toBe(files);
  });

  it('in a draft, changes are staged; apply needs an explanation of the exact content and a confirmation', async () => {
    const files = await shopFiles();
    const { ws, store } = approvedWorkspace(files);
    const { ref } = await ws.createDraft('Rename');
    expect(ws.kind).toBe('draft');
    await refused(ws.createDraft('again'), 'E-STATE');
    await refused(ws.explain(), 'E-STATE', /nothing is staged/);
    const c: ChangeSet = await runCommand(ws, 'upsert_rule', { id: 'rule-quantity-positive', expression: 'case.quantity >= 1' });
    expect(c.staged).toBe(true);
    expect(store.drafts.get(ref)!['catalog/rule/rule-quantity-positive.json']).toBe(files['catalog/rule/rule-quantity-positive.json']);
    await refused(ws.apply(async () => true), 'E-STATE', /explain/);
    const e = await ws.explain();
    expect(e.changes.map((x) => x.id)).toEqual(['rule-quantity-positive']);
    expect(e.impact.processes.map((p) => p.id)).toContain('process-reserve-stock');
    // Content moved after the explanation: refused.
    await runCommand(ws, 'upsert_rule', { id: 'rule-quantity-positive', explanation: 'At least one unit.' });
    await refused(ws.apply(async () => true), 'E-STATE', /explain/);
    await ws.explain();
    await refused(ws.apply(undefined), 'E-NOT-CONFIRMED');
    await refused(ws.apply(async () => false), 'E-NOT-CONFIRMED');
    expect(ws.status().staged).toBe(1);
    const applied = await ws.apply(async () => true);
    expect(applied.files).toEqual([{ path: 'catalog/rule/rule-quantity-positive.json', change: 'modified' }]);
    expect(JSON.parse(store.drafts.get(ref)!['catalog/rule/rule-quantity-positive.json']!).expression).toBe('case.quantity >= 1');
    expect(store.versions.get('v1')).toBe(files);
    // discard
    await runCommand(ws, 'remove_object', { id: 'rule-quantity-positive' });
    expect(ws.discard()).toEqual({ discarded: 1 });
    expect(ws.view()['catalog/rule/rule-quantity-positive.json']).toBeDefined();
  });
});

describe('markers and event triggers (ADR-0010)', () => {
  async function withProcess(): Promise<AgentWorkspace> {
    const ws = workingWorkspace();
    await runCommand(ws, 'upsert_module', { id: 'module-a', name: 'A' });
    await runCommand(ws, 'create_process', { id: 'process-p', module: 'module-a', name: 'P', outline: { name: 'P', steps: [{ id: 'each', name: 'Each' }, { id: 'tell', type: 'sendTask', name: 'Tell', end: true }] } });
    return ws;
  }

  it('sets a multi-instance or loop marker the engine reads, and removes it', async () => {
    const ws = await withProcess();
    await runCommand(ws, 'set_activity_marker', { process: 'process-p', element: 'each', marker: 'sequential' });
    let p = (await loadBusinessProject(ws.view())).processes.get('process-p')!;
    expect(p.graph.nodes['each']!.multiInstance).toEqual({ sequential: true });
    await runCommand(ws, 'set_activity_marker', { process: 'process-p', element: 'each', marker: 'loop', loopMaximum: 4 });
    p = (await loadBusinessProject(ws.view())).processes.get('process-p')!;
    expect(p.graph.nodes['each']!.loop).toEqual({ maximum: 4 });
    await runCommand(ws, 'set_activity_marker', { process: 'process-p', element: 'each', marker: 'none' });
    p = (await loadBusinessProject(ws.view())).processes.get('process-p')!;
    expect(p.graph.nodes['each']!.loop).toBeUndefined();
    await refused(runCommand(ws, 'set_activity_marker', { process: 'process-p', element: 'nope', marker: 'loop' }), 'E-INPUT', /not an element/);
    await refused(runCommand(ws, 'set_activity_marker', { process: 'process-p', element: 'StartEvent', marker: 'loop' }), 'E-INPUT', /only tasks/);
    await refused(runCommand(ws, 'set_activity_marker', { process: 'process-p', element: 'each', marker: 'parallel', loopMaximum: 2 }), 'E-INPUT', /only for a loop/);
  });

  it('makes a start event a message start event, read as such by the engine', async () => {
    const ws = await withProcess();
    await runCommand(ws, 'set_event_trigger', { process: 'process-p', element: 'StartEvent', trigger: 'message', message: 'go' });
    const p = (await loadBusinessProject(ws.view())).processes.get('process-p')!;
    expect(p.graph.nodes['StartEvent']).toMatchObject({ type: 'start', messageRole: 'start', messageName: 'go' });
    await refused(runCommand(ws, 'set_event_trigger', { process: 'process-p', element: 'each', trigger: 'message', message: 'go' }), 'E-INPUT', /only start, end/);
    await refused(runCommand(ws, 'set_event_trigger', { process: 'process-p', element: 'StartEvent', trigger: 'message' }), 'E-INPUT', /needs the message name/);
  });
});
