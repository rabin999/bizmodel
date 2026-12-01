/**
 * The business-model tools for coding agents (Bizmodel EXT-12) through the official MCP client:
 * every new tool on the POC shop, the feature slice's exact contents, malformed input and unknown
 * ids, draft writes and the refusal to write an approved version. In memory for speed, plus one
 * call over the real stdio server (`lila mcp`). Requires `dist/` for the stdio part.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import { Repository } from '@bizmodel/collab/node';

import { createServer } from '../src/server.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const shop = join(repo, 'examples/poc-business/shop');
const NEW_TOOLS = [
  'apply_model_change',
  'create_model_draft',
  'diff_model_versions',
  'get_change_impact',
  'get_model_version',
  'list_model_versions',
  'get_business_scenarios',
  'get_entities',
  'get_executable_process',
  'get_feature_slice',
  'get_model_structure',
  'get_module',
  'get_module_dependencies',
  'get_process_contracts',
  'get_rules',
  'get_state_machines',
  'propose_model_change',
  'simulate_business_case',
  'validate_model',
];

let client: Client;
let temp: string;

async function call(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const result = await client.callTool({ name, arguments: args });
  return { isError: result.isError === true, text: (result.content as { text: string }[])[0]?.text ?? '' };
}

async function answer<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> {
  const { isError, text } = await call(name, args);
  expect(isError, `${name}: ${text}`).toBe(false);
  return JSON.parse(text) as T;
}

function copyShop(name: string): string {
  const dir = join(temp, name);
  cpSync(shop, dir, { recursive: true });
  return dir;
}

beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), 'lila-mcp-business-'));
  const server = createServer({ actor: { name: 'agent@example.com', role: 'editor' } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'business-tools', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterAll(async () => {
  await client?.close();
  rmSync(temp, { recursive: true, force: true });
});

test('the 19 new tools are listed next to the 25 process tools; read-only ones say so', async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  expect(names).toHaveLength(25 + NEW_TOOLS.length);
  for (const t of NEW_TOOLS) expect(names).toContain(t);
  const readOnly = tools.filter((t) => NEW_TOOLS.includes(t.name) && t.annotations?.readOnlyHint === true).map((t) => t.name);
  expect(readOnly.sort()).toEqual(NEW_TOOLS.filter((t) => t !== 'apply_model_change' && t !== 'create_model_draft').sort());
  expect(tools.find((t) => t.name === 'apply_model_change')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
});

describe('read tools', () => {
  test('get_model_structure', async () => {
    const s = await answer<{ name: string; modules: { id: string }[]; processes: { id: string; module: string }[]; counts: Record<string, number>; problems: unknown[] }>('get_model_structure', { project: shop });
    expect(s.name).toBe('Shop (proof of concept)');
    expect(s.modules.map((m) => m.id)).toEqual(['module-auth', 'module-inventory', 'module-product']);
    expect(s.processes).toHaveLength(10);
    expect(s.counts['scenarios']).toBe(20);
    expect(s.problems).toEqual([]);
  });

  test('get_module', async () => {
    const m = await answer<{ module: { id: string }; processes: { id: string }[]; objects: Record<string, string[]> }>('get_module', { project: shop, module: 'module-auth' });
    expect(m.module.id).toBe('module-auth');
    expect(m.processes.map((p) => p.id)).toEqual(['process-register', 'process-authorize-seller', 'process-suspend-user']);
    expect(m.objects['entity']).toEqual(['entity-user']);
  });

  test('get_executable_process', async () => {
    const p = await answer<{ steps: { id: string; binding: unknown }[]; decisions: { id: string; options: { flow: string }[] }[]; contract: { inputs: unknown[] } }>('get_executable_process', { project: shop, process: 'process-reserve-stock' });
    expect(p.steps.map((s) => s.id)).toEqual(expect.arrayContaining(['checkQuantity', 'enough', 'reserve', 'reject']));
    expect(p.decisions.map((d) => d.id)).toEqual(['enough']);
    expect(p.decisions[0]!.options.map((o) => o.flow).sort()).toEqual(['Flow_enough_reject', 'Flow_enough_reserve']);
    expect(p.contract.inputs).toHaveLength(3);
  });

  test('get_entities, get_state_machines, get_rules', async () => {
    const e = await answer<{ entities: { id: string }[]; relationships: { from: string; to: string }[] }>('get_entities', { project: shop, entity: 'entity-stock' });
    expect(e.entities.map((x) => x.id)).toEqual(['entity-stock']);
    expect(e.relationships.map((r) => `${r.from}→${r.to}`)).toEqual(['entity-reservation→entity-stock', 'entity-stock→entity-product']);
    const m = await answer<{ stateMachines: { id: string; states: string[] }[] }>('get_state_machines', { project: shop, entity: 'entity-reservation' });
    expect(m.stateMachines).toHaveLength(1);
    expect(m.stateMachines[0]!.states).toEqual(['held', 'released', 'fulfilled']);
    const r = await answer<{ rules: { id: string; usedBy: string[] }[] }>('get_rules', { project: shop, module: 'module-inventory', kind: 'invariant' });
    expect(r.rules.map((x) => x.id)).toEqual(['rule-reserved-matches-holds', 'rule-stock-never-negative']);
  });

  test('get_process_contracts and get_module_dependencies', async () => {
    const c = await answer<{ contracts: { process: string; callers: { process: string }[] }[] }>('get_process_contracts', { project: shop, process: 'process-authorize-seller' });
    expect(c.contracts).toHaveLength(1);
    expect(c.contracts[0]!.callers.map((x) => x.process)).toContain('process-create-product');
    const d = await answer<{ modules: { id: string; declared: string[]; usedBy: string[] }[]; undeclared: unknown[] }>('get_module_dependencies', { project: shop });
    expect(d.undeclared).toEqual([]);
    expect(d.modules.find((m) => m.id === 'module-auth')!.usedBy).toEqual(['module-inventory', 'module-product']);
  });

  test('get_business_scenarios with expected outcomes and acceptance cases', async () => {
    const s = await answer<{ scenarios: { id: string; expected: { outcome: string; failureCode?: string } }[]; acceptanceCases: { id: string; expected: { decisions: unknown[] } }[]; skipped: unknown[] }>('get_business_scenarios', {
      project: shop,
      process: 'process-reserve-stock',
      acceptance: true,
    });
    expect(s.scenarios.map((x) => x.id)).toEqual(['scenario-reserve-above-stock', 'scenario-reserve-stock']);
    expect(s.scenarios[0]!.expected).toMatchObject({ outcome: 'failed', failureCode: 'E-INSUFFICIENT-STOCK' });
    expect(s.acceptanceCases.map((k) => k.id)).toEqual(['scenario-reserve-above-stock', 'scenario-reserve-stock']);
    expect(s.skipped).toEqual([]);
  });

  test('validate_model', async () => {
    const v = await answer<{ errors: number; bounded: { label: string } }>('validate_model', { project: shop });
    expect(v.errors).toBe(0);
    expect(v.bounded.label).toMatch(/bounded|not exhaustive/i);
    const broken = await answer<{ errors: number; issues: { code: string }[] }>('validate_model', { project: join(repo, 'examples/poc-business/broken-inventory') });
    expect(broken.issues.map((i) => i.code)).toContain('E-INVARIANT-VIOLATION');
  });
});

test('get_feature_slice returns exactly the process and its transitive dependencies', async () => {
  const s = await answer<{
    processes: { id: string }[];
    processBindings: { id: string }[];
    entities: { id: string }[];
    stateMachines: { id: string }[];
    rules: { id: string }[];
    contracts: { process: string }[];
    modules: { id: string }[];
  }>('get_feature_slice', { project: shop, id: 'process-create-product' });
  expect({
    processes: s.processes.map((x) => x.id),
    processBindings: s.processBindings.map((x) => x.id),
    entities: s.entities.map((x) => x.id),
    stateMachines: s.stateMachines.map((x) => x.id),
    rules: s.rules.map((x) => x.id),
    contracts: s.contracts.map((x) => x.process),
    modules: s.modules.map((x) => x.id),
  }).toEqual({
    processes: ['process-create-product', 'process-authorize-seller'],
    processBindings: ['process-binding-authorize-seller', 'process-binding-create-product'],
    entities: ['entity-product', 'entity-user'],
    stateMachines: ['state-machine-product', 'state-machine-user'],
    rules: ['rule-email-format', 'rule-email-verified', 'rule-price-positive', 'rule-product-publishable', 'rule-published-has-price', 'rule-user-active', 'rule-user-authorized', 'rule-user-can-sell'],
    contracts: ['process-authorize-seller', 'process-create-product'],
    modules: ['module-auth', 'module-product'],
  });
});

test('simulate_business_case: a stored scenario with its expectation, and an ad-hoc case', async () => {
  const stored = await answer<{ outcome: string; failure: { code: string }; expectation: { passed: boolean }; trace: unknown[] }>('simulate_business_case', { project: shop, scenario: 'scenario-reserve-above-stock' });
  expect(stored.outcome).toBe('failed');
  expect(stored.failure.code).toBe('E-INSUFFICIENT-STOCK');
  expect(stored.expectation.passed).toBe(true);
  expect(stored.trace.length).toBeGreaterThan(2);
  const adHoc = await answer<{ outcome: string; store: Record<string, Record<string, Record<string, string>>>; trace?: unknown; expectation: null }>('simulate_business_case', {
    project: shop,
    process: 'process-reserve-stock',
    inputs: { reservationId: 'r9', stockId: 's1', quantity: 3 },
    initialStore: {
      'entity-user': [{ userId: 'u1', email: 'ana@example.com', name: 'Ana', role: 'seller', state: 'active' }],
      'entity-product': [{ productId: 'p1', sellerId: 'u1', title: 'Mug', price: '5', state: 'published' }],
      'entity-stock': [{ stockId: 's1', productId: 'p1', available: 3, reserved: 0 }],
    },
    trace: false,
  });
  expect(adHoc.outcome).toBe('completed');
  expect(adHoc.store['entity-stock']!['s1']).toMatchObject({ available: '0', reserved: '3' });
  expect(adHoc.trace).toBeUndefined();
  expect(adHoc.expectation).toBeNull();
});

describe('versions and drafts (through the versions store)', () => {
  const op = [{ op: 'update', id: 'rule-quantity-positive', set: { explanation: 'At least one unit, please.' }, baseRevision: 1 }];
  let dir: string;
  let v1: string;

  beforeAll(async () => {
    dir = copyShop('versioned');
    const repo = await Repository.open(dir);
    await repo.setStatus({ name: 'olga', role: 'owner' }, 'main', 'under-review');
    v1 = (await repo.target('main')).hash;
    await repo.approve({ name: 'rita', role: 'reviewer' }, 'main', v1, 'MVP accepted');
  });

  test('list_model_versions and get_model_version (by number and by hash) read the approved model', async () => {
    const l = await answer<{ versions: { version: string; hash: string; intact: boolean; approvedBy: string }[]; main: { matches: string } }>('list_model_versions', { project: dir });
    expect(l.versions.map((v) => [v.version, v.hash, v.intact, v.approvedBy])).toEqual([['v1', v1, true, 'rita']]);
    expect(l.main.matches).toBe('v1');
    const byNumber = await answer<{ version: string; hash: string; record: { approvedBy: string }; model: { modules: { id: string }[]; scenarios: unknown[] } }>('get_model_version', { project: dir, version: 'v1' });
    expect(byNumber).toMatchObject({ version: 'v1', hash: v1, record: { approvedBy: 'rita' } });
    expect(byNumber.model.modules.map((m) => m.id)).toEqual(['module-auth', 'module-inventory', 'module-product']);
    expect(byNumber.model.scenarios).toHaveLength(20);
    const byHash = await answer<{ version: string }>('get_model_version', { project: dir, hash: v1 });
    expect(byHash.version).toBe('v1');
    const none = await call('get_model_version', { project: dir, hash: '0'.repeat(64) });
    expect(none).toMatchObject({ isError: true, text: expect.stringMatching(/E-NOT-FOUND: no approved version has the hash/) });
    const both = await call('get_model_version', { project: dir, version: 'v1', hash: v1 });
    expect(both.isError).toBe(true);
  });

  test('read tools take `ref`: the feature slice of the approved version', async () => {
    const s = await answer<{ processes: { id: string }[] }>('get_feature_slice', { project: dir, ref: 'v1', id: 'process-reserve-stock' });
    expect(s.processes.map((p) => p.id)).toEqual(['process-reserve-stock']);
    const sim = await answer<{ outcome: string }>('simulate_business_case', { project: dir, ref: 'latest', scenario: 'scenario-reserve-above-stock', trace: false });
    expect(sim.outcome).toBe('failed');
    const missing = await call('get_model_structure', { project: dir, ref: 'v7' });
    expect(missing).toMatchObject({ isError: true, text: expect.stringMatching(/E-NOT-FOUND: no approved version v7/) });
  });

  test('writes reach drafts only: main and approved versions are immutable; a draft takes the change', async () => {
    const main = await call('apply_model_change', { project: dir, draft: 'main', operations: op, explore: false });
    expect(main).toMatchObject({ isError: true, text: expect.stringMatching(/E-IMMUTABLE/) });
    const version = await call('apply_model_change', { project: dir, draft: 'v1', operations: op, explore: false });
    expect(version).toMatchObject({ isError: true, text: expect.stringMatching(/E-IMMUTABLE: v1 is an approved version/) });
    const before = readFileSync(join(dir, 'versions/approved/v1/catalog/rule/rule-quantity-positive.json'), 'utf8');

    const d = await answer<{ ref: string; base: string; path: string; status: string }>('create_model_draft', { project: dir, title: 'Clearer quantity rule' });
    expect(d).toMatchObject({ base: 'v1', status: 'draft' });
    const proposed = await answer<{ accepted: boolean; target: string; files?: unknown }>('propose_model_change', { project: dir, ref: d.ref, operations: op, explore: false });
    expect(proposed).toMatchObject({ accepted: true, target: d.ref });
    expect(proposed.files).toBeUndefined();
    const applied = await answer<{ accepted: boolean; written: string[]; hashBefore: string; hashAfter: string }>('apply_model_change', { project: dir, draft: d.ref, operations: op, explore: false });
    expect(applied).toMatchObject({ accepted: true, written: ['catalog/rule/rule-quantity-positive.json'], hashBefore: v1 });
    expect(JSON.parse(readFileSync(join(d.path, 'catalog/rule/rule-quantity-positive.json'), 'utf8'))).toMatchObject({ revision: 2 });
    expect(readFileSync(join(dir, 'versions/approved/v1/catalog/rule/rule-quantity-positive.json'), 'utf8')).toBe(before);
    const stale = await answer<{ accepted: boolean; problems: { message: string }[] }>('apply_model_change', { project: dir, draft: d.ref, operations: op, explore: false });
    expect(stale.problems[0]!.message).toMatch(/revision 2, not 1/);
    const breaking = await answer<{ accepted: boolean; written: string[]; validation: { introduced: { code: string }[] } }>('apply_model_change', {
      project: dir,
      draft: d.ref,
      operations: [{ op: 'delete', id: 'entity-reservation' }],
      explore: false,
    });
    expect(breaking).toMatchObject({ accepted: false, written: [] });
    expect(breaking.validation.introduced.map((i) => i.code)).toContain('E-REF-MISSING');

    // Changes between versions: the diff and the impact of the draft against v1.
    const diff = await answer<{ from: string; to: string; changes: { id: string; change: string }[] }>('diff_model_versions', { project: dir, from: 'v1', to: d.ref });
    expect(diff).toMatchObject({ from: 'v1', to: d.ref });
    expect(JSON.stringify(diff)).toContain('rule-quantity-positive');
    const impact = await answer<{ impact: { against: string; target: string }; regression: { summary: { regressions: number } } }>('get_change_impact', { project: dir, target: d.ref, regression: true });
    expect(impact.impact).toMatchObject({ against: 'v1', target: d.ref });
    expect(JSON.stringify(impact.impact)).toContain('process-reserve-stock');
    expect(impact.regression.summary.regressions).toBe(0);
  });

  test('a project without approved versions: drafts cannot be created yet, main stays read-only for the tools', async () => {
    const plain = copyShop('plain');
    const r = await call('create_model_draft', { project: plain });
    expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/no approved version yet/) });
    const w = await call('apply_model_change', { project: plain, draft: 'main', operations: op });
    expect(w).toMatchObject({ isError: true, text: expect.stringMatching(/E-IMMUTABLE/) });
  });
});

describe('bad input', () => {
  test('unknown ids name the known ones', async () => {
    for (const [tool, args, re] of [
      ['get_module', { module: 'module-nope' }, /unknown module "module-nope"; known: module-auth, module-inventory, module-product/],
      ['get_executable_process', { process: 'process-nope' }, /unknown process "process-nope"/],
      ['get_entities', { entity: 'entity-nope' }, /unknown entity/],
      ['get_state_machines', { module: 'module-nope' }, /unknown module/],
      ['get_rules', { module: 'module-nope' }, /unknown module/],
      ['get_process_contracts', { process: 'process-nope' }, /unknown process/],
      ['get_business_scenarios', { scenario: 'scenario-nope' }, /unknown scenario/],
      ['get_feature_slice', { id: 'nope' }, /unknown process, entity, state machine, rule or process binding "nope"/],
      ['simulate_business_case', { scenario: 'scenario-nope' }, /unknown scenario/],
      ['simulate_business_case', { process: 'process-nope' }, /unknown process/],
    ] as const) {
      const r = await call(tool, { project: shop, ...args });
      expect(r.isError, `${tool}: ${r.text}`).toBe(true);
      expect(r.text).toMatch(re);
    }
  });

  test('malformed arguments, folders that are not projects, and bad operations are errors', async () => {
    const missing = await call('get_model_structure', {});
    expect(missing.isError).toBe(true);
    const wrongType = await call('get_module', { project: shop, module: 42 });
    expect(wrongType.isError).toBe(true);
    const nowhere = await call('get_model_structure', { project: join(temp, 'nothing-here') });
    expect(nowhere).toMatchObject({ isError: true, text: expect.stringMatching(/no project folder/) });
    const notAProject = await call('get_model_structure', { project: temp });
    expect(notAProject).toMatchObject({ isError: true, text: expect.stringMatching(/not a business project/) });
    const lilaFile = await call('get_model_structure', { project: join(repo, 'examples/pedido.lila') });
    expect(lilaFile).toMatchObject({ isError: true, text: expect.stringMatching(/not a folder/) });
    const both = await call('simulate_business_case', { project: shop, scenario: 'scenario-reserve-stock', process: 'process-reserve-stock' });
    expect(both).toMatchObject({ isError: true, text: expect.stringMatching(/exactly one of/) });
    const setup = await call('simulate_business_case', { project: shop, process: 'process-reserve-stock', inputs: { quantity: 1 }, initialStore: { 'entity-stock': [{ stockId: 's1', productId: 'p-missing', available: -1, reserved: 0 }] } });
    expect(setup.isError).toBe(true);
    const ops = await answer<{ accepted: boolean; problems: { message: string }[] }>('propose_model_change', { project: shop, operations: [{ op: 'update', id: 'rule-quantity-positive', set: { type: 'entity' } }] });
    expect(ops.accepted).toBe(false);
    expect(ops.problems[0]!.message).toMatch(/cannot be changed/);
    const notList = await answer<{ accepted: boolean }>('propose_model_change', { project: shop, operations: 'delete everything' });
    expect(notList.accepted).toBe(false);
    const draftId = await call('apply_model_change', { project: shop, draft: '../../etc', operations: [] });
    expect(draftId).toMatchObject({ isError: true, text: expect.stringMatching(/E-INPUT: not a draft id/) });
  });
});

test('validation gap 2: a long operator chain is refused with E-EXPR-LIMIT, as in the CLI', async () => {
  const expression = `case.quantity > 0 and ${Array.from({ length: 1981 }, () => '1').join('+')} > 0`;
  const proposed = await answer<{ accepted: boolean; introduced?: { code: string }[]; problems?: { code?: string; message: string }[] }>('propose_model_change', {
    project: shop,
    operations: [{ op: 'update', id: 'rule-quantity-positive', set: { expression } }],
    explore: false,
  });
  expect(proposed.accepted).toBe(false);
  expect(JSON.stringify(proposed)).toMatch(/E-EXPR-LIMIT/);
  expect(JSON.stringify(proposed)).not.toMatch(/call stack/i);
});

test('BIZMODEL_MCP_ROOT confines business projects to one folder (validation gap 10); unset, nothing changes', async () => {
  const saved = process.env['BIZMODEL_MCP_ROOT'];
  try {
    process.env['BIZMODEL_MCP_ROOT'] = join(repo, 'examples');
    expect((await call('get_model_structure', { project: shop })).isError).toBe(false);
    const outside = await call('get_model_structure', { project: join(repo, 'packages') });
    expect(outside).toMatchObject({ isError: true, text: expect.stringMatching(/outside the allowed project root/) });
    const escape = await call('get_model_structure', { project: join(repo, 'examples', '..', '..') });
    expect(escape).toMatchObject({ isError: true, text: expect.stringMatching(/outside the allowed project root/) });
  } finally {
    if (saved === undefined) delete process.env['BIZMODEL_MCP_ROOT'];
    else process.env['BIZMODEL_MCP_ROOT'] = saved;
  }
  expect((await call('get_model_structure', { project: shop })).isError).toBe(false);
});

test('over the real stdio server: get_feature_slice from `lila mcp`', async () => {
  const stdio = new Client({ name: 'business-stdio', version: '0' });
  await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [join(repo, 'packages/engine/bin/lila.js'), 'mcp'], cwd: repo }));
  try {
    const r = await stdio.callTool({ name: 'get_feature_slice', arguments: { project: 'examples/poc-business/shop', id: 'process-reserve-stock' } });
    expect(r.isError ?? false).toBe(false);
    const slice = JSON.parse((r.content as { text: string }[])[0]!.text) as { processes: { id: string }[] };
    expect(slice.processes.map((p) => p.id)).toEqual(['process-reserve-stock']);
  } finally {
    await stdio.close();
  }
});
