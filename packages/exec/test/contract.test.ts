/**
 * The portable contract (export bundle, JSON Schemas, acceptance cases) and conformance (EXT-13):
 * determinism, schema validation with an independent validator (ajv), case derivation, comparison,
 * the command and HTTP adapters with their limits, command-injection attempts in model data, the
 * reference inventory implementation that passes and the broken copy that fails, and the CLI.
 * The CLI part needs `dist/` (the root `pretest` builds it).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildContract, compareCase, type AcceptanceCase, type BusinessModel } from '../src/index.js';
import { AdapterError, commandAdapter, httpAdapter, loadBusinessProject, runConformance, splitCommand, writeContract, adapterFromSpec } from '../src/node.js';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const shopDir = join(repo, 'examples/poc-business/shop');
const refImpl = join(repo, 'examples/poc-business/reference-impl/inventory.ts');
const brokenImpl = join(repo, 'examples/poc-business/reference-impl/inventory-broken.ts');
const bin = join(repo, 'packages/exec/bin/bizmodel.js');
const node = process.execPath;

// Child processes (the CLI, the reference implementation) are slow on a loaded machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let shop: BusinessModel;
let temp: string;

beforeAll(async () => {
  shop = await loadBusinessProject(shopDir);
  temp = mkdtempSync(join(tmpdir(), 'bizmodel-contract-'));
});

afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function script(name: string, body: string): string {
  const path = join(temp, name);
  writeFileSync(path, body, 'utf8');
  return path;
}

describe('export-contract', () => {
  it('is deterministic: two builds and two CLI exports give the same bytes', async () => {
    const a = await buildContract(shop);
    const b = await buildContract(await loadBusinessProject(shopDir));
    expect(b.files).toEqual(a.files);
    const out1 = join(temp, 'export-1');
    const out2 = join(temp, 'export-2');
    for (const out of [out1, out2]) {
      const r = spawnSync(node, [bin, 'export-contract', shopDir, '--out', out], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
    }
    const list = (d: string): string[] => readdirSync(d, { recursive: true, encoding: 'utf8' }).sort();
    expect(list(out1)).toEqual(list(out2));
    for (const f of list(out1)) if (f.endsWith('.json')) expect(readFileSync(join(out2, f)), f).toEqual(readFileSync(join(out1, f)));
    expect(list(out1).filter((f) => f.startsWith('acceptance/') || f.startsWith('acceptance\\'))).toHaveLength(20);
    expect(readFileSync(join(out1, 'contract.json'), 'utf8')).toBe(a.files['contract.json']);
  });

  it('validates against its own JSON Schemas with an independent validator; broken documents are rejected', async () => {
    const { files } = await buildContract(shop);
    const ajv = new Ajv2020.default({ strict: false, allErrors: true });
    const bundleOk = ajv.compile(JSON.parse(files['contract.schema.json']!) as object);
    expect(bundleOk(JSON.parse(files['contract.json']!)), JSON.stringify(bundleOk.errors?.slice(0, 3))).toBe(true);
    const caseOk = ajv.compile(JSON.parse(files['acceptance-case.schema.json']!) as object);
    for (const [path, text] of Object.entries(files)) {
      if (path.startsWith('acceptance/')) expect(caseOk(JSON.parse(text)), `${path}: ${JSON.stringify(caseOk.errors?.slice(0, 3))}`).toBe(true);
    }
    const resultOk = ajv.compile(JSON.parse(files['actual-result.schema.json']!) as object);
    expect(resultOk({ outcome: 'completed', failureCode: null, decisions: [], transitions: [], finalState: {}, outputs: {} })).toBe(true);
    expect(resultOk({ outcome: 'done' })).toBe(false);

    const bundle = JSON.parse(files['contract.json']!) as Record<string, unknown>;
    delete bundle['modelHash'];
    expect(bundleOk(bundle)).toBe(false);
    const k = JSON.parse(files['acceptance/scenario-reserve-stock.json']!) as AcceptanceCase;
    expect(caseOk({ ...k, expected: { ...k.expected, outcome: 'maybe' } })).toBe(false);
  });

  it('holds the model, the executable view and every scenario with its expected outcome', async () => {
    const { bundle, cases } = await buildContract(shop);
    expect(bundle.model.modules.map((m) => m.id)).toEqual(['module-auth', 'module-inventory', 'module-product']);
    expect(bundle.executable.processes).toHaveLength(10);
    expect(bundle.scenarios).toHaveLength(20);
    const above = bundle.scenarios.find((s) => s.id === 'scenario-reserve-above-stock')!;
    expect(above.expected).toMatchObject({ outcome: 'failed', failureCode: 'E-INSUFFICIENT-STOCK' });
    expect(above.acceptanceCase).toBe('acceptance/scenario-reserve-above-stock.json');
    expect(cases.every((k) => k.derivation.modelHash === bundle.modelHash)).toBe(true);
  });

  it('acceptance cases carry decisions, committed transitions and net data changes', async () => {
    const { cases } = await buildContract(shop);
    const above = cases.find((k) => k.id === 'scenario-reserve-above-stock')!;
    expect(above.expected.decisions).toEqual([{ process: 'process-reserve-stock', decision: 'enough', name: 'Enough stock?', taken: [{ flow: 'Flow_enough_reject', name: 'No', to: 'reject' }] }]);
    expect(above.expected.dataChanges).toEqual([]);
    const release = cases.find((k) => k.id === 'scenario-release-stock')!;
    expect(release.expected.transitions).toEqual([{ entity: 'entity-reservation', id: 'r1', machine: 'state-machine-reservation', transition: 'release', from: 'held', to: 'released' }]);
    expect(release.expected.dataChanges.map((d) => [d.op, d.entity, d.id, d.fields])).toEqual([
      ['update', 'entity-reservation', 'r1', ['state']],
      ['update', 'entity-stock', 's1', ['available', 'reserved']],
    ]);
    // The nested call fails and the draft product is rolled back: no data change, no transition.
    const suspended = cases.find((k) => k.id === 'scenario-create-product-suspended')!;
    expect(suspended.expected).toMatchObject({ outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', transitions: [], dataChanges: [] });
  });

  it('skips a scenario the model does not meet, and says why', async () => {
    const dir = join(temp, 'disagree');
    cpSync(shopDir, dir, { recursive: true });
    const file = join(dir, 'catalog/scenario/scenario-reserve-stock.json');
    const s = JSON.parse(readFileSync(file, 'utf8')) as { expected: { outcome: string } };
    s.expected.outcome = 'failed';
    writeFileSync(file, JSON.stringify(s));
    const { bundle, cases } = await buildContract(await loadBusinessProject(dir));
    expect(cases.some((k) => k.id === 'scenario-reserve-stock')).toBe(false);
    const entry = bundle.scenarios.find((x) => x.id === 'scenario-reserve-stock')!;
    expect(entry.acceptanceCase).toBeNull();
    expect(entry.skipped).toMatch(/does not meet this scenario's expectation: outcome: expected failed, got completed/);
  });

  it('refuses an output folder that holds other files', async () => {
    const dir = join(temp, 'busy');
    cpSync(shopDir, dir, { recursive: true });
    await expect(writeContract(dir, await buildContract(shop))).rejects.toThrow(/not empty/);
  });
});

describe('comparison', () => {
  let reserve: AcceptanceCase;
  beforeAll(async () => {
    reserve = (await buildContract(shop)).cases.find((k) => k.id === 'scenario-reserve-stock')!;
  });
  const good = (k: AcceptanceCase) => ({
    outcome: 'completed' as const,
    failureCode: null,
    decisions: [{ decision: 'enough', taken: ['Flow_enough_reserve'] }],
    transitions: [],
    finalState: {
      ...k.initialState,
      'entity-stock': { s1: { ...k.initialState['entity-stock']!['s1']!, available: 1, reserved: '2.0' } },
      'entity-reservation': { r1: { reservationId: 'r1', stockId: 's1', quantity: 2, state: 'held' } },
    },
    outputs: {},
  });

  it('numbers compare by decimal value', () => {
    const r = compareCase(reserve, good(reserve));
    expect(r.mismatches).toEqual([]);
    expect(r.passed).toBe(true);
  });

  it('reports each kind of difference, and missing sections are failures, not passes', () => {
    const wrong = good(reserve);
    wrong.finalState['entity-stock'] = { s1: { ...wrong.finalState['entity-stock']!['s1']!, available: '0' } };
    const r = compareCase(reserve, { ...wrong, decisions: [{ decision: 'enough', taken: ['Flow_enough_reject'] }], transitions: [{ entity: 'entity-reservation', id: 'r1', from: 'held', to: 'released' }] });
    expect(r.checks).toEqual({ outcome: 'pass', decisions: 'fail', transitions: 'fail', data: 'fail', outputs: 'pass' });
    expect(r.mismatches.map((m) => m.message)).toEqual([
      'decision 1: expected enough → [Flow_enough_reserve], got enough → [Flow_enough_reject]',
      'transition 1: unexpected entity-reservation/r1 held → released',
      'entity-stock/s1.available: expected "1", got "0" (initially "3")',
    ]);
    const bare = compareCase(reserve, { outcome: 'completed' });
    expect(bare.passed).toBe(false);
    expect(bare.mismatches.map((m) => m.check)).toEqual(['decisions', 'transitions', 'data']);
    expect(compareCase(reserve, { outcome: 'completed' }, ['outcome']).passed).toBe(true);
  });

  it('a record that should not exist, or is missing, is reported', () => {
    const extra = good(reserve);
    extra.finalState['entity-reservation'] = { ...extra.finalState['entity-reservation'], r2: { reservationId: 'r2', stockId: 's1', quantity: 1, state: 'held' } };
    expect(compareCase(reserve, extra).mismatches.map((m) => m.message)).toEqual([expect.stringMatching(/^entity-reservation\/r2: expected no record/)]);
    const missing = good(reserve);
    delete (missing.finalState as Record<string, unknown>)['entity-reservation'];
    expect(compareCase(reserve, missing).mismatches.map((m) => m.message)).toEqual([expect.stringMatching(/finalState has no entity entity-reservation/)]);
  });
});

describe('adapters', () => {
  const limits = { timeoutMs: 1500, maxOutputBytes: 2048 };

  it('splits a command line without a shell', () => {
    expect(splitCommand(`node "a b.ts" 'c d' e\\ f`)).toEqual(['node', 'a b.ts', 'c d', 'e f']);
    expect(splitCommand('echo $(touch x) ; rm -rf / | cat')).toEqual(['echo', '$(touch', 'x)', ';', 'rm', '-rf', '/', '|', 'cat']);
    expect(() => splitCommand('node "open')).toThrow(AdapterError);
    expect(() => adapterFromSpec('ftp://x')).toThrow(/unknown adapter/);
    expect(() => adapterFromSpec('cmd:')).toThrow(/empty/);
  });

  it('command: timeout, oversized output, non-zero exit and a missing program are adapter errors', async () => {
    const slow = script('slow.mjs', 'setTimeout(() => process.stdout.write("{}"), 60000);');
    await expect(commandAdapter([node, slow], limits).send('{}')).rejects.toMatchObject({ code: 'E-ADAPTER-TIMEOUT' });
    const big = script('big.mjs', 'process.stdout.write("x".repeat(100000));');
    await expect(commandAdapter([node, big], limits).send('{}')).rejects.toMatchObject({ code: 'E-ADAPTER-SIZE' });
    const exit = script('exit.mjs', 'process.stderr.write("boom"); process.exit(4);');
    await expect(commandAdapter([node, exit], limits).send('{}')).rejects.toMatchObject({ code: 'E-ADAPTER-EXIT', message: expect.stringMatching(/code 4: boom/) });
    await expect(commandAdapter([join(temp, 'no-such-program')], limits).send('{}')).rejects.toMatchObject({ code: 'E-ADAPTER-START' });
  });

  it('non-JSON and wrongly shaped results are reported per case as errors', async () => {
    const text = script('text.mjs', 'process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("all good!"));');
    const shape = script('shape.mjs', 'process.stdin.resume(); process.stdin.on("end", () => process.stdout.write(JSON.stringify({ outcome: "fine" })));');
    const r1 = await runConformance(shop, commandAdapter([node, text], limits), { scenarios: ['scenario-reserve-stock'] });
    expect(r1.cases[0]).toMatchObject({ status: 'error', error: { code: 'E-ADAPTER-JSON' } });
    const r2 = await runConformance(shop, commandAdapter([node, shape], limits), { scenarios: ['scenario-reserve-stock'] });
    expect(r2.cases[0]).toMatchObject({ status: 'error', error: { code: 'E-RESULT-SHAPE' } });
    expect(r2.summary).toMatchObject({ cases: 1, passed: 0, errors: 1 });
  });

  it('command injection attempts in model data stay data: no shell, payload intact on stdin', async () => {
    const dir = join(temp, 'hostile');
    cpSync(shopDir, dir, { recursive: true });
    const marker = join(temp, 'pwned');
    const hostile = `r1"; touch ${marker}; echo "$(touch ${marker})\`touch ${marker}\`|| touch ${marker} &`;
    const file = join(dir, 'catalog/scenario/scenario-reserve-stock.json');
    const s = JSON.parse(readFileSync(file, 'utf8')) as { name: string; inputs: Record<string, unknown>; expected: { store: Record<string, Record<string, unknown>> } };
    s.name = `$(touch ${marker})`;
    s.inputs['reservationId'] = hostile;
    s.expected.store['entity-reservation'] = {};
    writeFileSync(file, JSON.stringify(s));
    const model = await loadBusinessProject(dir);
    const seen = join(temp, 'seen.json');
    const echo = script('echo.mjs', `import { writeFileSync } from 'node:fs'; let t=''; process.stdin.on('data', d => t += d); process.stdin.on('end', () => { writeFileSync(${JSON.stringify(seen)}, t); process.stdout.write('{"outcome":"completed"}'); });`);
    const r = await runConformance(model, adapterFromSpec(`cmd:${JSON.stringify(node)} ${JSON.stringify(echo)}`, limits), { scenarios: ['scenario-reserve-stock'] });
    expect(r.summary.cases).toBe(1);
    expect(existsSync(marker)).toBe(false);
    const got = JSON.parse(readFileSync(seen, 'utf8')) as AcceptanceCase;
    expect(got.inputs['reservationId']).toBe(hostile);
    expect(got.name).toBe(`$(touch ${marker})`);
    // The real reference implementation gets the same hostile text and still behaves.
    const ref = await runConformance(model, commandAdapter([node, refImpl], limits), { scenarios: ['scenario-reserve-stock'] });
    expect(ref.summary.passed).toBe(1);
    expect(existsSync(marker)).toBe(false);
  });

  describe('HTTP', () => {
    let server: Server;
    let base: string;
    beforeAll(async () => {
      server = createServer((req, res) => {
        let body = '';
        req.on('data', (d: Buffer) => (body += d.toString('utf8')));
        req.on('end', () => {
          if (req.url === '/slow') return void setTimeout(() => res.end('{}'), 60000);
          if (req.url === '/big') return void res.end('x'.repeat(100000));
          if (req.url === '/error') {
            res.statusCode = 500;
            return void res.end('it broke');
          }
          // /impl: run the reference implementation's logic through the command adapter.
          commandAdapter([node, refImpl], limits)
            .send(body)
            .then((text) => {
              res.setHeader('content-type', 'application/json');
              res.end(text);
            }, (e: Error) => {
              res.statusCode = 500;
              res.end(e.message);
            });
        });
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    });

    it('POSTs each case and compares the answer', async () => {
      const r = await runConformance(shop, httpAdapter(`${base}/impl`, limits), { module: 'module-inventory' });
      expect(r.summary).toEqual({ cases: 6, passed: 6, failed: 0, errors: 0, skipped: 0 });
      expect(r.adapter.kind).toBe('http');
    });

    it('timeout, oversized response and HTTP errors are adapter errors', async () => {
      await expect(httpAdapter(`${base}/slow`, limits).send('{}')).rejects.toMatchObject({ code: 'E-ADAPTER-TIMEOUT' });
      await expect(httpAdapter(`${base}/big`, limits).send('{}')).rejects.toMatchObject({ code: 'E-ADAPTER-SIZE' });
      await expect(httpAdapter(`${base}/error`, limits).send('{}')).rejects.toMatchObject({ code: 'E-ADAPTER-HTTP', message: 'HTTP 500: it broke' });
    });
  });
});

describe('reference implementation', () => {
  it('passes every inventory case and the product-creation cases', async () => {
    const inv = await runConformance(shop, commandAdapter([node, refImpl]), { module: 'module-inventory' });
    expect(inv.summary).toEqual({ cases: 6, passed: 6, failed: 0, errors: 0, skipped: 0 });
    const product = await runConformance(shop, commandAdapter([node, refImpl]), {
      scenarios: ['scenario-create-product', 'scenario-create-product-suspended', 'scenario-create-product-zero-price', 'scenario-create-product-customer'],
    });
    expect(product.summary.passed).toBe(4);
  });

  it('the broken copy fails the reservation above stock, with a readable reason', async () => {
    const r = await runConformance(shop, commandAdapter([node, brokenImpl]), { module: 'module-inventory' });
    expect(r.summary).toEqual({ cases: 6, passed: 5, failed: 1, errors: 0, skipped: 0 });
    const bad = r.cases.find((c) => c.status === 'fail')!;
    expect(bad.case).toBe('scenario-reserve-above-stock');
    expect(bad.comparison!.mismatches.map((m) => m.message)).toEqual([
      'outcome: expected failed, got completed',
      'failure code: expected E-INSUFFICIENT-STOCK, got none',
      'decision 1: expected enough → [Flow_enough_reject], got enough → [Flow_enough_reserve] in process-reserve-stock',
      'entity-reservation/r1: expected no record, but the implementation has {"reservationId":"r1","stockId":"s1","quantity":"5","state":"held"}',
      'entity-stock/s1.available: expected "3", got "-2" (initially "3")',
      'entity-stock/s1.reserved: expected "0", got "5" (initially "0")',
    ]);
    expect(r.statement).toMatch(/does not prove the implementation correct/);
  });

  it('CLI: exit 0 when it conforms, 1 on a mismatch, 2 on bad usage; the report files are written', () => {
    const good = join(temp, 'report-good');
    const ok = spawnSync(node, [bin, 'conform', shopDir, '--module', 'module-inventory', '--adapter', `cmd:node ${refImpl}`, '--out', good], { encoding: 'utf8' });
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('Verdict: CONFORMS on these cases.');
    expect(JSON.parse(readFileSync(join(good, 'conformance-report.json'), 'utf8'))).toMatchObject({ summary: { cases: 6, passed: 6 } });
    const bad = spawnSync(node, [bin, 'conform', shopDir, '--module', 'module-inventory', '--adapter', `cmd:node ${brokenImpl}`, '--out', join(temp, 'report-bad')], { encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(readFileSync(join(temp, 'report-bad', 'conformance-report.md'), 'utf8')).toContain('FAIL scenario-reserve-above-stock');
    const one = spawnSync(node, [bin, 'conform', shopDir, '--scenario', 'scenario-reserve-stock', '--adapter', `cmd:node ${brokenImpl}`, '--out', join(temp, 'report-one'), '--json'], { encoding: 'utf8' });
    expect(one.status).toBe(0);
    expect(JSON.parse(one.stdout)).toMatchObject({ summary: { cases: 1, passed: 1 } });
    for (const args of [
      ['conform', shopDir],
      ['conform', shopDir, '--adapter', 'ftp://x'],
      ['conform', shopDir, '--adapter', `cmd:node ${refImpl}`, '--scenario', 'scenario-nope'],
      ['conform', shopDir, '--adapter', `cmd:node ${refImpl}`, '--checks', 'vibes'],
      ['conform', shopDir, '--adapter', `cmd:node ${refImpl}`, '--timeout', '-1'],
      ['export-contract', shopDir],
    ]) {
      const r = spawnSync(node, [bin, ...args], { encoding: 'utf8', cwd: temp });
      expect(r.status, args.join(' ')).toBe(2);
    }
  });
});
