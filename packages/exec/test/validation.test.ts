/** One fixture per defect class: each expects its code, location and the four explanation fields. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateProject, type BusinessModel, type Issue } from '../src/index.js';
import { binding, flow, mod, obj, project, rule, scenario, userEntity } from './helpers.js';

const start = '<bpmn:startEvent id="S" />';
const end = (id = 'E') => `<bpmn:endEvent id="${id}" />`;
const simple = { id: 'process-p', bpmn: 'P', body: [start, '<bpmn:task id="T" />', end(), flow('S', 'T'), flow('T', 'E')].join('\n') };

function issues(model: BusinessModel, explore = false): Issue[] {
  return [...validateProject(model, { explore }).issues];
}

function find(list: Issue[], code: string): Issue {
  const issue = list.find((i) => i.code === code);
  expect(issue, `${code} in ${list.map((i) => i.code).join(', ')}`).toBeDefined();
  for (const field of ['message', 'affected', 'reproduce', 'fix'] as const) expect(issue![field].length, `${code}.${field}`).toBeGreaterThan(0);
  return issue!;
}

describe('references and modules', () => {
  it('missing, wrongly typed and undeclared cross-module references', async () => {
    const m = await project(
      [simple],
      [
        mod('module-a'),
        mod('module-b'),
        obj('rule', 'rule-b', { module: 'module-b', kind: 'condition', expression: 'true' }),
        rule('rule-a', 'condition', '@rule-b and @rule-ghost'),
        binding('process-p', { elements: { T: { actions: [{ kind: 'create', entity: 'rule-a', values: {} }, { kind: 'read', entity: 'entity-ghost', id: '"x"', as: 'x' }] } } }),
      ],
    );
    const list = issues(m);
    expect(find(list, 'E-DEP-UNDECLARED').location).toMatchObject({ object: 'rule-a' });
    expect(list.filter((i) => i.code === 'E-REF-MISSING').map((i) => i.location.path)).toEqual(expect.arrayContaining(['expression', 'elements.T.actions[1].entity']));
    expect(find(list, 'E-REF-KIND').location).toMatchObject({ object: 'process-binding-p', path: 'elements.T.actions[0].entity' });
  });

  it('module dependency cycles', async () => {
    const m = await project([simple], [mod('module-a', ['module-b']), mod('module-b', ['module-c']), mod('module-c', ['module-a'])]);
    const cycles = issues(m).filter((i) => i.code === 'E-MODULE-CYCLE');
    expect(cycles).toHaveLength(1);
    expect(cycles[0]!.message).toContain('module-a → module-b → module-c → module-a');
  });

  it('unreadable catalog files and bindings to elements that do not exist', async () => {
    const m = await project(
      [simple],
      [mod('module-a'), rule('my-rule', 'condition', 'true'), binding('process-p', { elements: { Nope: { actions: [] } }, flows: { F_nope: { condition: 'rule-x' } } })],
      { 'catalog/rule/rule-bad.json': '{"type":"rule","id":"rule-bad"}', 'catalog/entity/entity-x.json': 'not json' },
    );
    const list = issues(m);
    expect(find(list, 'E-CATALOG-SCHEMA').location.file).toBe('catalog/rule/rule-bad.json');
    find(list, 'E-CATALOG-JSON');
    expect(list.filter((i) => i.code === 'E-BINDING-ELEMENT').map((i) => i.location.element ?? i.location.flow)).toEqual(['Nope', 'F_nope']);
    expect(find(list, 'W-ID-PREFIX').location.object).toBe('my-rule');
  });
});

describe('gateways', () => {
  const gw = (withDefault: boolean) => ({
    id: 'process-p',
    bpmn: 'P',
    body: [start, `<bpmn:exclusiveGateway id="G"${withDefault ? ' default="F_G_C"' : ''} />`, '<bpmn:task id="A" />', '<bpmn:task id="B" />', '<bpmn:task id="C" />', end(), flow('S', 'G'), flow('G', 'A'), flow('G', 'B'), flow('G', 'C'), flow('A', 'E'), flow('B', 'E'), flow('C', 'E')].join('\n'),
  });

  it('an outgoing flow without condition and not default; a gateway without default', async () => {
    const m = await project([gw(false)], [mod('module-a'), rule('rule-x', 'condition', 'case.x > 1'), binding('process-p', { flows: { F_G_A: { condition: 'rule-x' } } })]);
    const list = issues(m);
    const uncovered = list.filter((i) => i.code === 'E-GATEWAY-UNCOVERED').map((i) => i.location.flow);
    expect(uncovered).toEqual(['F_G_B', 'F_G_C']);
    expect(find(list, 'W-GATEWAY-NO-DEFAULT').location.element).toBe('G');
  });

  it('two flows with the same condition (conflicting rules)', async () => {
    const m = await project([gw(true)], [mod('module-a'), rule('rule-x', 'condition', 'case.x > 1'), binding('process-p', { flows: { F_G_A: { condition: 'rule-x' }, F_G_B: { condition: 'rule-x' } } })]);
    expect(find(issues(m), 'E-GATEWAY-OVERLAP').location).toMatchObject({ element: 'G', flow: 'F_G_B' });
  });

  it('the bounded exploration finds inputs where no flow can be taken, and overlapping conditions', async () => {
    const m = await project(
      [gw(false)],
      [
        mod('module-a'),
        rule('rule-big', 'condition', 'case.x > 5'),
        rule('rule-small', 'condition', 'case.x < 3'),
        rule('rule-two', 'condition', 'case.x == 2'),
        binding('process-p', { flows: { F_G_A: { condition: 'rule-big' }, F_G_B: { condition: 'rule-small' }, F_G_C: { condition: 'rule-two' } } }),
        scenario('scenario-x', 'process-p', { inputs: { x: 10 }, expected: { outcome: 'completed' } }),
      ],
    );
    const report = validateProject(m, { projectPath: 'proj' });
    const noOutcome = find([...report.issues], 'W-NO-OUTCOME');
    expect(noOutcome.reproduce).toMatch(/bizmodel exec proj scenario-x, with inputs\.x = (3|4|5)/);
    expect(find([...report.issues], 'W-GATEWAY-OVERLAP').location.element).toBe('G');
    expect(report.bounded.label).toContain('not exhaustive');
  });
});

describe('state machines and transitions', () => {
  it('unknown states, transitions out of final states, unreachable and dead-end states, unknown transitions', async () => {
    const m = await project(
      [simple],
      [
        mod('module-a'),
        userEntity,
        obj('state-machine', 'state-machine-item', {
          module: 'module-a',
          entity: 'entity-item',
          initial: 'new',
          states: ['new', 'open', 'island', 'done', 'limbo'],
          terminal: ['done'],
          transitions: [
            { id: 'open', from: ['new'], to: 'open' },
            { id: 'finish', from: ['open'], to: 'done' },
            { id: 'reopen', from: ['done'], to: 'open' },
            { id: 'stray', from: ['ghost'], to: 'limbo' },
          ],
        }),
        binding('process-p', { elements: { T: { actions: [{ kind: 'transition', machine: 'state-machine-item', transition: 'fly', id: '"i1"' }] } } }),
      ],
    );
    const list = issues(m);
    expect(find(list, 'E-MACHINE-STATE').location.path).toBe('transitions[3].from[0]');
    expect(find(list, 'E-MACHINE-TERMINAL').message).toContain('reopen');
    expect(find(list, 'W-MACHINE-UNREACHABLE').message).toContain('"island"');
    expect(list.filter((i) => i.code === 'W-MACHINE-DEAD-END').map((i) => i.message).join(' ')).toContain('"limbo"');
    expect(find(list, 'E-TRANSITION-UNKNOWN').location).toMatchObject({ element: 'T', path: 'elements.T.actions[0].transition' });
  });
});

describe('rules and expressions', () => {
  it('syntax errors, unknown names and functions, wrong kinds, cycles, duplicates', async () => {
    const m = await project(
      [simple],
      [
        mod('module-a'),
        rule('rule-syntax', 'condition', 'case.x >'),
        rule('rule-names', 'condition', 'secret.x > 1 and launch(1)'),
        rule('rule-c1', 'condition', '@rule-c2'),
        rule('rule-c2', 'condition', '@rule-c1'),
        rule('rule-d1', 'validation', 'case.a  >  1'),
        rule('rule-d2', 'validation', '(case.a > 1)'),
        rule('rule-calc', 'calculation', 'case.a * 2'),
        binding('process-p', { elements: { T: { actions: [{ kind: 'validate', rule: 'rule-calc' }] } } }),
      ],
    );
    const list = issues(m);
    expect(find(list, 'E-EXPR-SYNTAX').location.object).toBe('rule-syntax');
    expect(list.filter((i) => i.code === 'E-EXPR-NAME' && i.location.object === 'rule-names')).toHaveLength(2);
    find(list, 'E-RULE-CYCLE');
    expect(find(list, 'W-RULE-DUPLICATE').message).toContain('rule-d1 and rule-d2');
    expect(find(list, 'E-RULE-KIND').location.path).toBe('elements.T.actions[0].rule');
  });
});

describe('call activities and contracts', () => {
  it('missing and unknown inputs, undeclared outputs, calledElement mismatch, unbound call', async () => {
    const parent = {
      id: 'process-parent',
      bpmn: 'Parent',
      body: [start, '<bpmn:callActivity id="C1" calledElement="Other" />', '<bpmn:callActivity id="C2" />', end(), flow('S', 'C1'), flow('C1', 'C2'), flow('C2', 'E')].join('\n'),
    };
    const child = { id: 'process-child', bpmn: 'Child', body: [start, end(), flow('S', 'E')].join('\n') };
    const m = await project(
      [parent, child],
      [
        mod('module-a'),
        binding('process-parent', { elements: { C1: { call: { process: 'process-child', inputs: { extra: '1' }, outputs: { y: 'result.secret' } } } } }),
        binding('process-child', { contract: { inputs: [{ name: 'needed', type: 'text' }], outputs: [{ name: 'done', type: 'boolean' }] } }),
      ],
    );
    const list = issues(m);
    const inputs = list.filter((i) => i.code === 'E-CONTRACT-INPUT').map((i) => i.message);
    expect(inputs.join('\n')).toContain('does not pass required input needed');
    expect(inputs.join('\n')).toContain('passes extra');
    expect(find(list, 'E-CONTRACT-OUTPUT').message).toContain('result.secret');
    expect(find(list, 'W-CALLED-ELEMENT').location.element).toBe('C1');
    expect(find(list, 'W-CALL-UNBOUND').location.element).toBe('C2');
  });
});

describe('scenarios and invariants', () => {
  it('a scenario that does not meet its expectation, and an invariant broken by a boundary input', async () => {
    const m = await project(
      [simple],
      [
        mod('module-a'),
        userEntity,
        rule('rule-cap', 'invariant', 'record.count <= 10', { entity: 'entity-item' }),
        binding('process-p', { elements: { T: { actions: [{ kind: 'update', entity: 'entity-item', id: '"i1"', values: { count: 'record.count + case.add' } }] } } }),
        scenario('scenario-add', 'process-p', { initialStore: { 'entity-item': [{ itemId: 'i1', count: 1 }] }, inputs: { add: 2 }, expected: { outcome: 'completed', store: { 'entity-item': { i1: { count: 4 } } } } }),
      ],
    );
    const list = issues(m, true);
    expect(find(list, 'E-SCENARIO-MISMATCH').message).toContain('store entity-item/i1.count: expected 4, got "3"');
    const inv = find(list, 'E-INVARIANT-VIOLATION');
    expect(inv.location).toMatchObject({ object: 'rule-cap', process: 'process-p', element: 'T' });
    expect(inv.reproduce).toContain('with inputs.add = 10');
  });

  it('an endless loop found by a scenario is reported as a bounded step limit', async () => {
    const loop = { id: 'process-p', bpmn: 'P', body: [start, '<bpmn:task id="T" />', '<bpmn:exclusiveGateway id="G" default="F_G_E" />', end(), flow('S', 'T'), flow('T', 'G'), flow('G', 'T'), flow('G', 'E')].join('\n') };
    const m = await project([loop], [mod('module-a'), rule('rule-again', 'condition', 'true'), binding('process-p', { flows: { F_G_T: { condition: 'rule-again' } } }), scenario('scenario-loop', 'process-p', { maxSteps: 30 })]);
    expect(find(issues(m, true), 'W-STEP-LIMIT').message).toContain('step limit');
  });
});

describe('contradictory rules (validation gap 5, bounded)', () => {
  const item = (validations: string[]) => ({ ...userEntity, validations });
  const twoChecks = { id: 'process-p', bpmn: 'P', body: [start, '<bpmn:task id="T" />', end(), flow('S', 'T'), flow('T', 'E')].join('\n') };

  it('a rule that is false for every tried value is reported, labelled bounded', async () => {
    const m = await project(
      [twoChecks],
      [mod('module-a'), rule('rule-never', 'condition', 'case.n > 5 and case.n < 3'), scenario('scenario-n', 'process-p', { inputs: { n: 1 } })],
    );
    const report = validateProject(m, { explore: true });
    const never = find([...report.issues], 'W-RULE-NEVER-TRUE');
    expect(never.location.object).toBe('rule-never');
    expect(never.message).toMatch(/was false in every one of the \d+ value combination\(s\) tried \(bounded, not exhaustive: case\.n ∈/);
    expect(report.bounded.label).toMatch(/Rules that can never hold: \d+ rule\(s\) and \d+ pair\(s\) tried on boundary values/);
    expect(report.bounded.label).toMatch(/other values were not tried/);
  });

  it('two validations of one entity that cannot both hold are reported as a pair', async () => {
    const m = await project([simple], [mod('module-a'), item(['rule-big', 'rule-small']), rule('rule-big', 'validation', 'record.count > 5'), rule('rule-small', 'validation', 'record.count < 3')]);
    const list = issues(m, true);
    const pair = find(list, 'W-RULES-CONTRADICT');
    expect(pair.message).toMatch(/"rule-big" \(rule-big\) and "rule-small" \(rule-small\) must both hold for every record of entity-item/);
    expect(pair.message).toMatch(/bounded, not exhaustive/);
    expect(list.filter((i) => i.code === 'W-RULE-NEVER-TRUE')).toEqual([]);
  });

  it('two validate actions of one step that cannot both hold are reported at that step', async () => {
    const m = await project(
      [twoChecks],
      [
        mod('module-a'),
        rule('rule-is-vip', 'validation', 'case.tier == "vip"'),
        rule('rule-is-basic', 'validation', 'case.tier == "basic"'),
        binding('process-p', { elements: { T: { actions: [{ kind: 'validate', rule: 'rule-is-vip' }, { kind: 'validate', rule: 'rule-is-basic' }] } } }),
        scenario('scenario-t', 'process-p', { inputs: { tier: 'vip' } }),
      ],
    );
    const pair = find(issues(m, true), 'W-RULES-CONTRADICT');
    expect(pair.location).toMatchObject({ process: 'process-p', element: 'T' });
  });

  it('no false alarm on rules that can hold (decimal gaps, text checks) or that need stored data; nothing without exploration', async () => {
    const m = await project(
      [twoChecks],
      [
        mod('module-a'),
        item(['rule-between', 'rule-email']),
        rule('rule-between', 'validation', 'record.count > 5 and record.count < 6'),
        rule('rule-email', 'validation', 'contains(record.itemId, "@") and len(record.itemId) >= 3'),
        rule('rule-stored', 'condition', 'count(@entity-item) > 1 and count(@entity-item) < 0'),
      ],
    );
    const list = issues(m, true);
    expect(list.filter((i) => i.code === 'W-RULE-NEVER-TRUE' || i.code === 'W-RULES-CONTRADICT')).toEqual([]);
    const contradiction = await project([simple], [mod('module-a'), item(['rule-big', 'rule-small']), rule('rule-big', 'validation', 'record.count > 5'), rule('rule-small', 'validation', 'record.count < 3')]);
    expect(issues(contradiction, false).filter((i) => i.code === 'W-RULES-CONTRADICT')).toEqual([]);
  });
});

describe('browser safety', () => {
  it('no node:* import outside the folder reader, the CLI and the Node-only parts (*-node.ts, conform/), in model and exec', () => {
    const src = (pkg: string) => fileURLToPath(new URL(`../../${pkg}/src/`, import.meta.url));
    const offenders: string[] = [];
    for (const pkg of ['model', 'exec']) {
      const walk = (dir: string): void => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, e.name);
          if (e.isDirectory()) walk(full);
          else if (e.name.endsWith('.ts') && !(pkg === 'exec' && (e.name === 'node.ts' || e.name === 'cli.ts' || e.name.endsWith('-node.ts') || dir.endsWith(`${sep}conform`)))) {
            const text = readFileSync(full, 'utf8');
            if (/from ['"]node:|require\(|import\(['"]node:|(^|[^.\w])process\.(env|exit|argv|stdout|stderr)|\beval\(|new Function\(/.test(text)) offenders.push(full);
          }
        }
      };
      walk(src(pkg));
    }
    expect(offenders).toEqual([]);
  });
});
