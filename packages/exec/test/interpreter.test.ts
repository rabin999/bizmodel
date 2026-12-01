import { describe, expect, it } from 'vitest';
import { createRun, RunSetupError, type BusinessModel, type RunInput } from '../src/index.js';
import { binding, flow, mod, project, rule, scenario, userEntity } from './helpers.js';

const start = (id = 'S') => `<bpmn:startEvent id="${id}" />`;
const end = (id = 'E') => `<bpmn:endEvent id="${id}" />`;
const task = (id: string, name = id) => `<bpmn:task id="${id}" name="${name}" />`;
const calc = (as: string, expression: string) => ({ actions: [{ kind: 'calculate', as, expression }] });

function run(model: BusinessModel, what: string | RunInput, maxSteps?: number) {
  return createRun(model, what, maxSteps === undefined ? {} : { maxSteps }).runToEnd();
}

describe('parallel branches', () => {
  it('runs AND branches in BPMN order and joins them', async () => {
    const m = await project(
      [{ id: 'process-p', bpmn: 'P', body: [start(), '<bpmn:parallelGateway id="G1" />', task('A'), task('B'), '<bpmn:parallelGateway id="G2" />', task('C'), end(), flow('S', 'G1'), flow('G1', 'A'), flow('G1', 'B'), flow('A', 'G2'), flow('B', 'G2'), flow('G2', 'C'), flow('C', 'E')].join('\n') }],
      [mod('module-a'), binding('process-p', { elements: { A: calc('a', '1'), B: calc('b', '2'), C: calc('c', 'case.a + case.b') } })],
    );
    const r = run(m, { process: 'process-p' });
    expect(r.outcome).toBe('completed');
    expect(r.visited).toEqual(['S', 'G1', 'A', 'B', 'G2', 'C', 'E']);
    expect(r.case['c']).toBe('3');
    const split = r.trace[1]!;
    expect(split.decision!.taken.map((t) => t.to)).toEqual(['A', 'B']);
  });

  it('runs inclusive branches whose condition is true and joins when nothing else can arrive', async () => {
    const m = await project(
      [{ id: 'process-p', bpmn: 'P', body: [start(), '<bpmn:inclusiveGateway id="G1" />', task('A'), task('B'), task('X'), '<bpmn:inclusiveGateway id="G2" />', end(), flow('S', 'G1'), flow('G1', 'A'), flow('G1', 'B'), flow('G1', 'X'), flow('A', 'G2'), flow('B', 'G2'), flow('X', 'G2'), flow('G2', 'E')].join('\n') }],
      [
        mod('module-a'),
        rule('rule-yes', 'condition', 'true'),
        rule('rule-no', 'condition', 'false'),
        binding('process-p', { elements: { A: calc('a', '1'), B: calc('b', '1') }, flows: { F_G1_A: { condition: 'rule-yes' }, F_G1_B: { condition: 'rule-no', negate: true }, F_G1_X: { condition: 'rule-no' } } }),
      ],
    );
    const r = run(m, { process: 'process-p' });
    expect(r.outcome).toBe('completed');
    expect(r.visited.filter((v) => v === 'G2')).toHaveLength(1);
    expect(r.visited).not.toContain('X');
    expect(r.case).toMatchObject({ a: '1', b: '1' });
  });

  it('a terminate end stops the other branches', async () => {
    const m = await project(
      [{ id: 'process-p', bpmn: 'P', body: [start(), '<bpmn:parallelGateway id="G1" />', '<bpmn:endEvent id="T"><bpmn:terminateEventDefinition /></bpmn:endEvent>', task('B'), end(), flow('S', 'G1'), flow('G1', 'T'), flow('G1', 'B'), flow('B', 'E')].join('\n') }],
      [mod('module-a'), binding('process-p', { elements: { B: calc('b', '1') } })],
    );
    const r = run(m, { process: 'process-p' });
    expect(r.outcome).toBe('completed');
    expect(r.visited).not.toContain('B');
  });
});

describe('loops', () => {
  const loopModel = (cond: string, withDefault: boolean) =>
    project(
      [{ id: 'process-p', bpmn: 'P', body: [start(), task('Inc'), `<bpmn:exclusiveGateway id="G"${withDefault ? ' default="F_G_E"' : ''} />`, end(), flow('S', 'Inc'), flow('Inc', 'G'), flow('G', 'Inc'), flow('G', 'E')].join('\n') }],
      [mod('module-a'), rule('rule-again', 'condition', cond), binding('process-p', { elements: { Inc: calc('n', 'case.n + 1') }, flows: { F_G_Inc: { condition: 'rule-again' } } })],
    );

  it('loops through a gateway until the condition is false', async () => {
    const r = run(await loopModel('case.n < 3', true), { process: 'process-p', inputs: { n: 0 } });
    expect(r.outcome).toBe('completed');
    expect(r.case['n']).toBe('3');
    expect(r.visited.filter((v) => v === 'Inc')).toHaveLength(3);
  });

  it('stops an endless loop at the step limit and says so', async () => {
    const r = run(await loopModel('true', true), { process: 'process-p', inputs: { n: 0 } }, 40);
    expect(r.outcome).toBe('step-limit');
    expect(r.steps).toBe(40);
    expect(r.failure!.code).toBe('E-STEP-LIMIT');
    expect(r.failure!.message).toContain('bounded');
  });

  it('fails with E-NO-OUTCOME when no flow can be taken', async () => {
    const r = run(await loopModel('false', false), { process: 'process-p', inputs: { n: 0 } });
    expect(r.outcome).toBe('failed');
    expect(r.failure!.code).toBe('E-NO-CONDITION');
  });
});

describe('failures, boundaries, rollback', () => {
  const items = [mod('module-a'), userEntity];

  it('an error boundary on a task catches its failure and undoes its partial changes', async () => {
    const m = await project(
      [{ id: 'process-p', bpmn: 'P', body: [start(), task('T'), '<bpmn:boundaryEvent id="B" attachedToRef="T"><bpmn:errorEventDefinition /></bpmn:boundaryEvent>', task('Recover'), end(), end('E2'), flow('S', 'T'), flow('T', 'E'), flow('B', 'Recover'), flow('Recover', 'E2')].join('\n') }],
      [...items, binding('process-p', { elements: { T: { actions: [{ kind: 'create', entity: 'entity-item', values: { itemId: '"i1"' } }, { kind: 'fail', code: 'E-OOPS', message: 'it broke' }] }, Recover: calc('recovered', 'true') } })],
    );
    const r = run(m, { process: 'process-p' });
    expect(r.outcome).toBe('completed');
    expect(r.visited).toEqual(['S', 'T', 'B', 'Recover', 'E2']);
    const failed = r.trace[1]!;
    expect(failed.failure).toMatchObject({ code: 'E-OOPS', caughtBy: 'B', rolledBack: 1 });
    expect(failed.dataChanges.map((c) => c.op)).toEqual(['create', 'undo']);
    expect(r.store['entity-item']).toEqual({});
  });

  it('an error boundary on an embedded sub-process catches a failure inside it', async () => {
    const body = [
      start(),
      '<bpmn:subProcess id="Sub">',
      '<bpmn:startEvent id="SS" />',
      task('Inner'),
      '<bpmn:endEvent id="SE" />',
      flow('SS', 'Inner'),
      flow('Inner', 'SE'),
      '</bpmn:subProcess>',
      '<bpmn:boundaryEvent id="B" attachedToRef="Sub"><bpmn:errorEventDefinition /></bpmn:boundaryEvent>',
      end(),
      end('E2'),
      flow('S', 'Sub'),
      flow('Sub', 'E'),
      flow('B', 'E2'),
    ].join('\n');
    const m = await project([{ id: 'process-p', bpmn: 'P', body }], [...items, binding('process-p', { elements: { Inner: { actions: [{ kind: 'fail', code: 'E-INNER', message: 'inner failure' }] } } })]);
    const r = run(m, { process: 'process-p' });
    expect(r.outcome).toBe('completed');
    expect(r.visited).toContain('B');
    expect(r.visited).toContain('E2');
    expect(r.visited).not.toContain('E');
  });

  it('a fail binding on an end event is an error end that fails the case', async () => {
    const m = await project([{ id: 'process-p', bpmn: 'P', body: [start(), end(), flow('S', 'E')].join('\n') }], [...items, binding('process-p', { elements: { E: { fail: { code: 'E-REJECTED', message: 'rejected' } } } })]);
    const r = run(m, { process: 'process-p' });
    expect(r.outcome).toBe('failed');
    expect(r.failure).toMatchObject({ code: 'E-REJECTED', element: 'E' });
  });

  const nested = async (transaction: boolean, boundary: boolean) =>
    project(
      [
        {
          id: 'process-parent',
          bpmn: 'Parent',
          body: [start(), task('Before'), '<bpmn:callActivity id="Call" calledElement="Child" />', boundary ? '<bpmn:boundaryEvent id="B" attachedToRef="Call"><bpmn:errorEventDefinition /></bpmn:boundaryEvent>' : '', end(), end('E2'), flow('S', 'Before'), flow('Before', 'Call'), flow('Call', 'E'), boundary ? flow('B', 'E2') : ''].join('\n'),
        },
        { id: 'process-child', bpmn: 'Child', body: [start(), task('Make'), task('Break'), end(), flow('S', 'Make'), flow('Make', 'Break'), flow('Break', 'E')].join('\n') },
      ],
      [
        ...items,
        binding('process-parent', {
          elements: {
            Before: { actions: [{ kind: 'create', entity: 'entity-item', values: { itemId: '"parent"' } }] },
            Call: { call: { process: 'process-child', inputs: { id: '"child"' } }, transaction },
          },
        }),
        binding('process-child', {
          contract: { inputs: [{ name: 'id', type: 'text' }], outputs: [] },
          elements: {
            Make: { actions: [{ kind: 'create', entity: 'entity-item', values: { itemId: 'case.id' } }] },
            Break: { actions: [{ kind: 'fail', code: 'E-CHILD', message: 'child failed' }] },
          },
        }),
      ],
    );

  it('a nested call runs the called process in its own frame', async () => {
    const r = run(await nested(false, false), { process: 'process-parent' });
    expect(r.trace.map((s) => `${s.frame.depth}${s.frame.path.join('/')}:${s.element.id}`)).toEqual(['0:S', '0:Before', '0:Call', '1Call:S', '1Call:Make', '1Call:Break']);
    expect(r.failure).toMatchObject({ code: 'E-CHILD', process: 'process-child', propagatedThrough: ['process-child', 'process-parent'] });
    // No transaction anywhere: the child's committed step stays.
    expect(Object.keys(r.store['entity-item']!)).toEqual(['parent', 'child']);
  });

  it('a transaction on the call rolls back only the called process, and the boundary catches it', async () => {
    const r = run(await nested(true, true), { process: 'process-parent' });
    expect(r.outcome).toBe('completed');
    expect(r.visited.slice(-2)).toEqual(['B', 'E2']);
    expect(Object.keys(r.store['entity-item']!)).toEqual(['parent']);
    const failed = r.trace.find((s) => s.failure !== undefined)!;
    expect(failed.failure).toMatchObject({ caughtBy: 'B', rolledBack: 1 });
  });

  it('refuses a call whose required input is missing (contract)', async () => {
    const m = await nested(false, false);
    const parent = m.catalog.bindings.get('process-binding-parent')!;
    (parent.elements['Call']!.call as { inputs: Record<string, string> }).inputs = {};
    const r = run(m, { process: 'process-parent' });
    expect(r.failure).toMatchObject({ code: 'E-CONTRACT-INPUT' });
  });

  it('stops recursion at the call depth limit', async () => {
    const m = await project(
      [{ id: 'process-p', bpmn: 'P', body: [start(), '<bpmn:callActivity id="Call" />', end(), flow('S', 'Call'), flow('Call', 'E')].join('\n') }],
      [mod('module-a'), binding('process-p', { elements: { Call: { call: { process: 'process-p' } } } })],
    );
    const r = run(m, { process: 'process-p' }, 5000);
    expect(r.failure!.code).toBe('E-CALL-DEPTH');
  });
});

describe('simulated people and systems, invariants, setup', () => {
  const base = async () =>
    project(
      [{ id: 'process-p', bpmn: 'P', body: [start(), task('Ask'), task('Call'), task('Bump'), end(), flow('S', 'Ask'), flow('Ask', 'Call'), flow('Call', 'Bump'), flow('Bump', 'E')].join('\n') }],
      [
        mod('module-a'),
        userEntity,
        rule('rule-small', 'invariant', 'record.count <= 5', { entity: 'entity-item', explanation: 'At most five.' }),
        binding('process-p', {
          elements: {
            Ask: { actions: [{ kind: 'humanInput', key: 'form', fields: [{ name: 'qty', type: 'number' }] }] },
            Call: { actions: [{ kind: 'externalCall', key: 'erp', system: 'ERP', operation: 'check', request: { qty: 'case.qty' }, as: 'erp' }] },
            Bump: { actions: [{ kind: 'update', entity: 'entity-item', id: '"i1"', values: { count: 'record.count + case.qty' } }] },
          },
        }),
        scenario('scenario-ok', 'process-p', { initialStore: { 'entity-item': [{ itemId: 'i1', count: 1 }] }, humanResponses: { form: [{ qty: 2 }] }, externalResponses: { erp: [{ ok: true }] } }),
      ],
    );

  it('records simulated human input and external calls', async () => {
    const r = run(await base(), 'scenario-ok');
    expect(r.outcome).toBe('completed');
    expect(r.trace.flatMap((s) => s.human)).toEqual([{ key: 'form', prompt: null, response: { qty: 2 } }]);
    expect(r.trace.flatMap((s) => s.external)).toEqual([{ key: 'erp', system: 'ERP', operation: 'check', request: { qty: '2' }, response: { ok: true }, simulated: true }]);
    expect(r.store['entity-item']!['i1']!['count']).toBe('3');
  });

  it('fails clearly when the scenario lacks a simulated response', async () => {
    const r = run(await base(), { process: 'process-p', initialStore: { 'entity-item': [{ itemId: 'i1', count: 1 }] }, humanResponses: { form: [{ qty: 2 }] } });
    expect(r.failure).toMatchObject({ code: 'E-MISSING-RESPONSE', element: 'Call' });
    expect(r.failure!.message).toContain('externalResponses.erp');
  });

  it('stops at the first step that breaks an invariant', async () => {
    const r = run(await base(), { process: 'process-p', initialStore: { 'entity-item': [{ itemId: 'i1', count: 1 }] }, humanResponses: { form: [{ qty: 9 }] }, externalResponses: { erp: [{}] } });
    expect(r.outcome).toBe('invariant-violated');
    expect(r.trace.at(-1)!.element.id).toBe('Bump');
    expect(r.invariantViolations[0]).toMatchObject({ rule: 'rule-small', entity: 'entity-item', id: 'i1' });
    expect(r.invariantViolations[0]!.message).toContain('At most five.');
  });

  it('refuses to start with an unknown scenario, process or a broken initial store', async () => {
    const m = await base();
    expect(() => createRun(m, 'scenario-nope')).toThrow(RunSetupError);
    expect(() => createRun(m, { process: 'process-nope' })).toThrow(RunSetupError);
    expect(() => createRun(m, { process: 'process-p', initialStore: { 'entity-item': [{ count: 1 }] } })).toThrow(/business id/);
  });

  it('steps one element at a time and stays done', async () => {
    const run1 = createRun(await base(), 'scenario-ok');
    const first = run1.step()!;
    expect(first).toMatchObject({ step: 1, kind: 'start', element: { id: 'S' } });
    expect(run1.done).toBe(false);
    expect(run1.snapshot()['entity-item']!['i1']!['count']).toBe('1');
    const all = run1.runToEnd();
    expect(run1.step()).toBeUndefined();
    expect(all.trace[0]).toBe(first);
  });
});
