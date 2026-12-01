/**
 * The business-model tools for coding agents (Bizmodel EXT-12) through the official MCP client:
 * every new tool on the POC shop, the feature slice's exact contents, malformed input and unknown
 * ids, draft writes and the refusal to write an approved version. In memory for speed, plus one
 * call over the real stdio server (`lila mcp`). Requires `dist/` for the stdio part.
 */
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import { createServer } from '../src/server.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const shop = join(repo, 'examples/poc-business/shop');
const NEW_TOOLS = [
  'apply_model_change',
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
  const server = createServer({
    approvalChecks: [(t) => (t.realDir.endsWith('frozen-by-hook') ? 'approved by the test hook' : undefined)],
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'business-tools', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterAll(async () => {
  await client?.close();
  rmSync(temp, { recursive: true, force: true });
});

test('the new tools are listed next to the 25 process tools; read-only ones say so', async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  expect(names).toHaveLength(25 + NEW_TOOLS.length);
  for (const t of NEW_TOOLS) expect(names).toContain(t);
  const readOnly = tools.filter((t) => NEW_TOOLS.includes(t.name) && t.annotations?.readOnlyHint === true).map((t) => t.name);
  expect(readOnly.sort()).toEqual(NEW_TOOLS.filter((t) => t !== 'apply_model_change'));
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

describe('draft changes', () => {
  const op = [{ op: 'update', id: 'rule-quantity-positive', set: { explanation: 'At least one unit, please.' }, baseRevision: 1 }];

  test('propose writes nothing; apply writes the draft; a stale revision is then refused', async () => {
    const dir = copyShop('draft');
    const file = join(dir, 'catalog/rule/rule-quantity-positive.json');
    const before = readFileSync(file, 'utf8');
    const p = await answer<{ accepted: boolean; changes: { after: { revision: number } }[]; files?: unknown }>('propose_model_change', { project: dir, operations: op, explore: false });
    expect(p.accepted).toBe(true);
    expect(p.changes[0]!.after.revision).toBe(2);
    expect(p.files).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe(before);
    const a = await answer<{ accepted: boolean; written: string[] }>('apply_model_change', { project: dir, operations: op, explore: false });
    expect(a).toMatchObject({ accepted: true, written: ['catalog/rule/rule-quantity-positive.json'] });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ revision: 2, explanation: 'At least one unit, please.' });
    const again = await answer<{ accepted: boolean; problems: { message: string }[] }>('apply_model_change', { project: dir, operations: op, explore: false });
    expect(again.accepted).toBe(false);
    expect(again.problems[0]!.message).toMatch(/revision 2, not 1/);
  });

  test('a change that breaks the model is refused and writes nothing', async () => {
    const dir = copyShop('breaking');
    const r = await answer<{ accepted: boolean; written: string[]; validation: { introduced: { code: string }[] } }>('apply_model_change', {
      project: dir,
      operations: [{ op: 'delete', id: 'entity-reservation' }],
      explore: false,
    });
    expect(r.accepted).toBe(false);
    expect(r.written).toEqual([]);
    expect(r.validation.introduced.map((i) => i.code)).toContain('E-REF-MISSING');
    expect(readFileSync(join(dir, 'catalog/entity/entity-reservation.json'), 'utf8')).toContain('"entity-reservation"');
  });

  test('writes to an approved version are refused: snapshot folder, read-only file, and the server hook', async () => {
    const approved = join(temp, 'p', 'versions', 'approved', 'v1');
    mkdirSync(join(approved, '..'), { recursive: true });
    cpSync(shop, approved, { recursive: true });
    const r1 = await answer<{ accepted: boolean; refusedBy: string[]; written: string[] }>('apply_model_change', { project: approved, operations: op });
    expect(r1).toMatchObject({ accepted: false, written: [] });
    expect(r1.refusedBy[0]).toMatch(/approved version/);

    const ro = copyShop('ro');
    const file = join(ro, 'catalog/rule/rule-quantity-positive.json');
    chmodSync(file, 0o444);
    try {
      const r2 = await answer<{ accepted: boolean; refusedBy: string[] }>('apply_model_change', { project: ro, operations: op, explore: false });
      if (process.getuid?.() !== 0) expect(r2.refusedBy.join(' ')).toMatch(/read-only/);
    } finally {
      chmodSync(file, 0o644);
    }

    const hooked = copyShop('frozen-by-hook');
    const r3 = await answer<{ accepted: boolean; refusedBy: string[] }>('apply_model_change', { project: hooked, operations: op, explore: false });
    expect(r3.refusedBy).toEqual(['approved by the test hook']);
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
    const notList = await answer<{ accepted: boolean }>('apply_model_change', { project: copyShop('not-list'), operations: 'delete everything' });
    expect(notList.accepted).toBe(false);
  });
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
