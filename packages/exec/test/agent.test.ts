/**
 * Read views, the feature slice, and structured draft changes (EXT-12) over the real POC project.
 */
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  entitiesView,
  executableProcess,
  featureSlice,
  moduleDependencies,
  modelStructure,
  moduleView,
  processContracts,
  proposeChange,
  rulesView,
  UnknownIdError,
  type BusinessModel,
} from '../src/index.js';
import { applyDraftChange, loadBusinessProject, readProjectFiles, type ApprovalCheck } from '../src/node.js';

const shopDir = fileURLToPath(new URL('../../../examples/poc-business/shop/', import.meta.url));
let shop: BusinessModel;
let temp: string;

beforeAll(async () => {
  shop = await loadBusinessProject(shopDir);
  temp = mkdtempSync(join(tmpdir(), 'bizmodel-agent-'));
});

afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function copyShop(name: string): string {
  const dir = join(temp, name);
  cpSync(shopDir, dir, { recursive: true });
  return dir;
}

describe('read views', () => {
  it('structure lists modules, processes with their module, and counts', () => {
    const s = modelStructure(shop);
    expect(s.modules.map((m) => m.id)).toEqual(['module-auth', 'module-inventory', 'module-product']);
    expect(s.processes.find((p) => p.id === 'process-reserve-stock')).toEqual({
      id: 'process-reserve-stock',
      slug: 'reserve-stock',
      name: 'Reserve stock',
      module: 'module-inventory',
      binding: 'process-binding-reserve-stock',
      file: 'processes/reserve-stock/model.bpmn',
    });
    expect(s.counts).toEqual({ modules: 3, processes: 10, entities: 4, stateMachines: 3, rules: 15, processBindings: 10, scenarios: 20 });
  });

  it('a module lists what it owns and the modules it really uses', () => {
    const m = moduleView(shop, 'module-inventory');
    expect(m.processes.map((p) => p.id)).toEqual(['process-create-stock', 'process-reserve-stock', 'process-release-stock']);
    expect(m.objects.entity).toEqual(['entity-reservation', 'entity-stock']);
    expect(m.dependencies.declared).toEqual(['module-product']);
    // module-auth through the user records in the inventory scenarios' initial data (declared transitively).
    expect(m.dependencies.uses.map((u) => [u.module, u.declared])).toEqual([
      ['module-auth', true],
      ['module-product', true],
    ]);
    expect(() => moduleView(shop, 'module-nope')).toThrow(UnknownIdError);
  });

  it('the executable view of reserve-stock has its steps, bindings and the decision with its options', () => {
    const p = executableProcess(shop, 'process-reserve-stock');
    expect(p.module).toBe('module-inventory');
    expect(p.transaction).toBe(true);
    expect(p.contract?.inputs.map((i) => i.name)).toEqual(['reservationId', 'stockId', 'quantity']);
    const reserve = p.steps.find((s) => s.id === 'reserve')!;
    expect(reserve.binding?.actions.map((a) => a.kind)).toEqual(['create', 'update']);
    expect(p.decisions).toHaveLength(1);
    expect(p.decisions[0]!.id).toBe('enough');
    const options = p.decisions[0]!.options.map((o) => ({ flow: o.flow, to: o.to, default: o.default, condition: o.condition }));
    expect(options).toEqual(
      expect.arrayContaining([
        { flow: 'Flow_enough_reserve', to: 'reserve', default: false, condition: { condition: 'rule-stock-sufficient', negate: false } },
        { flow: 'Flow_enough_reject', to: 'reject', default: true, condition: null },
      ]),
    );
    expect(executableProcess(shop, 'process-create-product').calls).toEqual(['process-authorize-seller']);
    expect(() => executableProcess(shop, 'process-nope')).toThrow(/unknown process "process-nope"; known: process-register/);
  });

  it('entities come with their relationships and machines; rules with their users', () => {
    const e = entitiesView(shop, { module: 'module-inventory' });
    expect(e.entities.map((x) => [x.id, x.stateMachine])).toEqual([
      ['entity-reservation', 'state-machine-reservation'],
      ['entity-stock', null],
    ]);
    expect(e.relationships).toEqual([
      { from: 'entity-reservation', field: 'stockId', to: 'entity-stock', required: true, unique: false, onDelete: 'restrict' },
      { from: 'entity-stock', field: 'productId', to: 'entity-product', required: true, unique: true, onDelete: 'restrict' },
    ]);
    const sufficient = rulesView(shop, { kind: 'condition' }).find((r) => r.id === 'rule-stock-sufficient')!;
    expect(sufficient.usedBy).toEqual(['process-binding-reserve-stock']);
  });

  it('contracts list who calls a process, with the mappings', () => {
    const [auth] = processContracts(shop, 'process-authorize-seller');
    expect(auth!.contract?.outputs.map((o) => o.name)).toEqual(['authorized']);
    expect(auth!.callers.map((c) => c.process)).toContain('process-create-product');
    expect(auth!.callers.find((c) => c.process === 'process-create-product')).toEqual({
      process: 'process-create-product',
      element: 'authorize',
      inputs: { userId: 'case.sellerId' },
      outputs: { sellerAuthorized: 'result.authorized' },
      transaction: true,
    });
  });

  it('cross-module dependencies: every used module is declared in the POC', () => {
    const d = moduleDependencies(shop);
    expect(d.undeclared).toEqual([]);
    const product = d.modules.find((m) => m.id === 'module-product')!;
    expect(product.uses.map((u) => u.module)).toEqual(['module-auth']);
    expect(product.usedBy).toEqual(['module-inventory']);
    expect(product.uses[0]!.references.some((r) => r.from === 'process-binding-create-product' && r.to === 'process-authorize-seller' && r.toKind === 'process')).toBe(true);
  });
});

describe('feature slice', () => {
  it('reserve-stock: exactly the process, its binding and its transitive entities, machines and rules', () => {
    const s = featureSlice(shop, 'process-reserve-stock');
    expect(s.root).toEqual({ id: 'process-reserve-stock', kind: 'process' });
    expect(s.processes.map((p) => p.id)).toEqual(['process-reserve-stock']);
    expect(s.processBindings.map((b) => b.id)).toEqual(['process-binding-reserve-stock']);
    expect(s.entities.map((e) => e.id)).toEqual(['entity-product', 'entity-reservation', 'entity-stock', 'entity-user']);
    expect(s.stateMachines.map((m) => m.id)).toEqual(['state-machine-product', 'state-machine-reservation', 'state-machine-user']);
    expect(s.rules.map((r) => r.id)).toEqual([
      'rule-email-format',
      'rule-email-verified',
      'rule-price-positive',
      'rule-product-publishable',
      'rule-published-has-price',
      'rule-quantity-positive',
      'rule-reserved-matches-holds',
      'rule-stock-never-negative',
      'rule-stock-sufficient',
    ]);
    expect(s.contracts.map((c) => c.process)).toEqual(['process-reserve-stock']);
    expect(s.missing).toEqual([]);
    // Why things are there: the stock entity pulls the product in through its reference field.
    expect(s.reasons['entity-product']).toBe('entity-stock');
    expect(s.reasons['rule-stock-never-negative']).toBe('entity-stock');
    // Nothing else: no other process, no scenario, no unrelated rule.
    expect(s.rules.some((r) => r.id === 'rule-user-active' || r.id === 'rule-product-owner')).toBe(false);
  });

  it('create-product follows the call into authorize-seller and nothing of inventory', () => {
    const s = featureSlice(shop, 'process-create-product');
    expect(s.processes.map((p) => p.id)).toEqual(['process-create-product', 'process-authorize-seller']);
    expect(s.processBindings.map((b) => b.id)).toEqual(['process-binding-authorize-seller', 'process-binding-create-product']);
    expect(s.entities.map((e) => e.id)).toEqual(['entity-product', 'entity-user']);
    expect(s.rules.map((r) => r.id)).toEqual([
      'rule-email-format',
      'rule-email-verified',
      'rule-price-positive',
      'rule-product-publishable',
      'rule-published-has-price',
      'rule-user-active',
      'rule-user-authorized',
      'rule-user-can-sell',
    ]);
    expect(s.modules.map((m) => m.id)).toEqual(['module-auth', 'module-product']);
  });

  it('an entity slice holds its own machine and rules only', () => {
    const s = featureSlice(shop, 'entity-user');
    expect(s.processes).toEqual([]);
    expect(s.entities.map((e) => e.id)).toEqual(['entity-user']);
    expect(s.stateMachines.map((m) => m.id)).toEqual(['state-machine-user']);
    expect(s.rules.map((r) => r.id)).toEqual(['rule-email-format', 'rule-email-verified']);
  });

  it('unknown ids and modules or scenarios as roots are refused with the known ids', () => {
    expect(() => featureSlice(shop, 'process-nope')).toThrow(UnknownIdError);
    expect(() => featureSlice(shop, 'module-auth')).toThrow(UnknownIdError);
    expect(() => featureSlice(shop, 'scenario-reserve-stock')).toThrow(/known: process-register/);
  });
});

describe('draft changes', () => {
  it('propose: an update is validated and returned before/after, with the revision bumped; nothing is written', async () => {
    const files = await readProjectFiles(shopDir);
    const p = await proposeChange(files, [{ op: 'update', id: 'rule-quantity-positive', set: { explanation: 'At least one unit.' }, baseRevision: 1 }], { explore: false });
    expect(p.problems).toEqual([]);
    expect(p.accepted).toBe(true);
    expect(p.changes).toHaveLength(1);
    expect(p.changes[0]!.after).toMatchObject({ id: 'rule-quantity-positive', revision: 2, explanation: 'At least one unit.' });
    expect(p.files!['catalog/rule/rule-quantity-positive.json']).toContain('"revision": 2');
    expect(readFileSync(join(shopDir, 'catalog/rule/rule-quantity-positive.json'), 'utf8')).toContain('"revision": 1');
  });

  it('refuses malformed operations, protected fields, unknown ids, stale revisions, duplicate ids and bad objects', async () => {
    const files = await readProjectFiles(shopDir);
    const cases: [unknown, RegExp][] = [
      ['not a list', /operations/],
      [[], /operations/],
      [[{ op: 'explode', id: 'rule-x' }], /operations\[0\]/],
      [[{ op: 'update', id: 'rule-quantity-positive', set: { id: 'rule-other' } }], /cannot be changed/],
      [[{ op: 'update', id: 'rule-quantity-positive', set: JSON.parse('{"__proto__": 1}') as unknown }], /reserved name/],
      [[{ op: 'update', id: 'rule-nope', set: { name: 'x' } }], /no object rule-nope/],
      [[{ op: 'update', id: 'rule-quantity-positive', set: { name: 'x' }, baseRevision: 7 }], /revision 1, not 7/],
      [[{ op: 'create', object: { type: 'rule', id: 'rule-quantity-positive', name: 'Dup', module: 'module-inventory', kind: 'validation', expression: 'true' } }], /already used/],
      [[{ op: 'create', object: { type: 'rule', id: 'rule-new', name: 'Bad', module: 'module-inventory', kind: 'magic', expression: 'true' } }], /kind/],
      [[{ op: 'create', object: { type: 'widget', id: 'widget-a', name: 'W' } }], /not a model type/],
      [[{ op: 'create', object: { type: 'rule', id: '../../etc/passwd', name: 'x' } }], /operations\[0\]\.object\.id/],
      [[{ op: 'replace', object: { type: 'entity', id: 'rule-quantity-positive', name: 'x' } }], /its type cannot change/],
    ];
    for (const [ops, re] of cases) {
      const p = await proposeChange(files, ops, { explore: false });
      expect(p.accepted, JSON.stringify(ops)).toBe(false);
      expect(p.problems.map((x) => x.message).join('\n'), JSON.stringify(ops)).toMatch(re);
      expect(p.files).toBeUndefined();
    }
  });

  it('refuses a change that introduces a validation error (deleting a rule still in use)', async () => {
    const files = await readProjectFiles(shopDir);
    const p = await proposeChange(files, [{ op: 'delete', id: 'rule-stock-sufficient' }], { explore: false });
    expect(p.accepted).toBe(false);
    expect(p.validation!.introduced.some((i) => i.code === 'E-REF-MISSING')).toBe(true);
    expect(p.problems.some((x) => /E-REF-MISSING/.test(x.message))).toBe(true);
  });

  it('a new rule referencing a new entity in the same change set is accepted (all or none, in order)', async () => {
    const files = await readProjectFiles(shopDir);
    const p = await proposeChange(
      files,
      [
        { op: 'create', object: { type: 'entity', id: 'entity-warehouse', name: 'Warehouse', module: 'module-inventory', businessId: 'code', fields: [{ key: 'code', type: 'text', required: true, unique: true }] } },
        { op: 'create', object: { type: 'rule', id: 'rule-has-warehouse', name: 'Has a warehouse', module: 'module-inventory', kind: 'invariant', expression: 'count(@entity-warehouse) >= 0' } },
      ],
      { explore: false },
    );
    expect(p.problems).toEqual([]);
    expect(p.accepted).toBe(true);
    expect(Object.keys(p.files!).filter((f) => f.includes('warehouse'))).toEqual(['catalog/entity/entity-warehouse.json', 'catalog/rule/rule-has-warehouse.json']);
  });

  it('apply writes through the catalog writer; the files load again and validate', async () => {
    const dir = copyShop('apply');
    const r = await applyDraftChange(dir, [{ op: 'update', id: 'rule-quantity-positive', set: { explanation: 'At least one unit.' } }]);
    expect(r.refusedBy).toEqual([]);
    expect(r.accepted).toBe(true);
    expect(r.written).toEqual(['catalog/rule/rule-quantity-positive.json']);
    const again = await loadBusinessProject(dir);
    expect(again.problems).toEqual([]);
    expect(again.catalog.rules.get('rule-quantity-positive')).toMatchObject({ revision: 2, explanation: 'At least one unit.' });
    const del = await applyDraftChange(dir, [{ op: 'create', object: { type: 'rule', id: 'rule-tmp', name: 'Tmp', module: 'module-inventory', kind: 'condition', expression: 'true' } }], { explore: false });
    expect(del.written).toEqual(['catalog/rule/rule-tmp.json']);
    const gone = await applyDraftChange(dir, [{ op: 'delete', id: 'rule-tmp', baseRevision: 1 }], { explore: false });
    expect(gone.deleted).toEqual(['catalog/rule/rule-tmp.json']);
  });

  it('the approval guard refuses an approved snapshot folder, a read-only file, and a custom check; nothing is written', async () => {
    const approved = join(temp, 'project', 'versions', 'approved', 'v1');
    mkdirSync(join(approved, '..'), { recursive: true });
    cpSync(shopDir, approved, { recursive: true });
    const before = readFileSync(join(approved, 'catalog/rule/rule-quantity-positive.json'), 'utf8');
    const op = [{ op: 'update', id: 'rule-quantity-positive', set: { explanation: 'x' } }];
    const r1 = await applyDraftChange(approved, op, { explore: false });
    expect(r1.accepted).toBe(false);
    expect(r1.refusedBy.join('\n')).toMatch(/approved version/);
    expect(readFileSync(join(approved, 'catalog/rule/rule-quantity-positive.json'), 'utf8')).toBe(before);

    const ro = copyShop('read-only');
    const file = join(ro, 'catalog/rule/rule-quantity-positive.json');
    chmodSync(file, 0o444);
    try {
      const r2 = await applyDraftChange(ro, op, { explore: false });
      if (process.getuid?.() !== 0) {
        expect(r2.accepted).toBe(false);
        expect(r2.refusedBy.join('\n')).toMatch(/read-only/);
        expect(r2.written).toEqual([]);
      }
    } finally {
      chmodSync(file, 0o644);
    }

    const custom: ApprovalCheck = (t) => (t.path.startsWith('catalog/rule/') ? 'rules are approved (test hook)' : undefined);
    const r3 = await applyDraftChange(copyShop('custom'), op, { explore: false, checks: [custom] });
    expect(r3.refusedBy).toEqual(['rules are approved (test hook)']);
  });

  it('refuses to write into a version 2 project', async () => {
    const dir = copyShop('v2');
    const manifest = JSON.parse(readFileSync(join(dir, 'lila-project.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(dir, 'lila-project.json'), JSON.stringify({ ...manifest, version: 2 }));
    const r = await applyDraftChange(dir, [{ op: 'update', id: 'rule-quantity-positive', set: { explanation: 'x' } }], { explore: false });
    expect(r.accepted).toBe(false);
    expect(r.problems[0]!.message).toMatch(/version 3/);
  });
});
