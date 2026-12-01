/**
 * End to end over the real proof-of-concept project files in `examples/poc-business/`: load the
 * folder, run every stored scenario, compare with its expectation and its committed golden trace,
 * check determinism, validate the project, and drive the CLI. The CLI part needs `dist/` (the root
 * `pretest` builds it).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { checkScenario, createRun, validateProject, type BusinessModel } from '../src/index.js';
import { loadBusinessProject, readProjectFiles } from '../src/node.js';

const root = fileURLToPath(new URL('../../../examples/poc-business/', import.meta.url));
const shopDir = join(root, 'shop');
const brokenDir = join(root, 'broken-inventory');
const bin = fileURLToPath(new URL('../bin/bizmodel.js', import.meta.url));

let shop: BusinessModel;
let broken: BusinessModel;

beforeAll(async () => {
  shop = await loadBusinessProject(shopDir);
  broken = await loadBusinessProject(brokenDir);
});

describe('the shop project loads as connected modules', () => {
  it('has three modules referencing each other by id and every process bound', () => {
    expect(shop.problems).toEqual([]);
    expect(shop.version).toBe(3);
    expect([...shop.catalog.modules.keys()]).toEqual(['module-auth', 'module-inventory', 'module-product']);
    expect(shop.catalog.modules.get('module-product')!.dependencies).toEqual(['module-auth']);
    expect(shop.catalog.modules.get('module-inventory')!.dependencies).toEqual(['module-product']);
    expect(shop.processes.size).toBe(10);
    for (const id of shop.processes.keys()) expect(shop.catalog.bindingOf(id), id).toBeDefined();
    expect(shop.catalog.scenarios.size).toBe(20);
  });

  it('loads the same from files passed in (the browser path)', async () => {
    const files = await readProjectFiles(shopDir);
    const { loadBusinessProject: fromFiles } = await import('../src/index.js');
    const again = await fromFiles(files);
    expect([...again.catalog.scenarios.keys()]).toEqual([...shop.catalog.scenarios.keys()]);
  });
});

describe('every stored scenario', () => {
  it('meets its expectation and matches its golden trace byte for byte', () => {
    for (const id of shop.catalog.scenarios.keys()) {
      const check = checkScenario(shop, id);
      expect(check.mismatches, id).toEqual([]);
      const golden = readFileSync(join(shopDir, 'golden', `${id}.json`), 'utf8');
      expect(`${JSON.stringify(check.result, null, 2)}\n`, `golden trace of ${id}`).toBe(golden);
    }
  });

  it('is deterministic: two runs give identical bytes, stepping equals runToEnd', () => {
    for (const id of shop.catalog.scenarios.keys()) {
      const a = JSON.stringify(createRun(shop, id).runToEnd());
      const b = JSON.stringify(createRun(shop, id).runToEnd());
      expect(a, id).toBe(b);
      const run = createRun(shop, id);
      const steps = [];
      for (let s = run.step(); s !== undefined; s = run.step()) steps.push(s);
      expect(JSON.stringify(steps), id).toBe(JSON.stringify(JSON.parse(a).trace));
    }
  });
});

describe('the demonstrations', () => {
  it('register → verify → activate, with the simulated email recorded and not sent', () => {
    const r = createRun(shop, 'scenario-register-verified').runToEnd();
    expect(r.outcome).toBe('completed');
    expect(r.store['entity-user']!['u4']).toMatchObject({ email: 'dana@example.com', state: 'active' });
    const email = r.trace.flatMap((s) => s.external);
    expect(email).toEqual([
      { key: 'verificationEmail', system: 'Email service', operation: 'send verification email', request: { to: 'dana@example.com', userId: 'u4' }, response: { messageId: 'msg-0001', accepted: true }, simulated: true },
    ]);
    const transition = r.trace.flatMap((s) => s.stateChanges)[0]!;
    expect(transition.transition).toEqual({ machine: 'state-machine-user', id: 'activate', from: 'pending', to: 'active' });
    const gateway = r.trace.find((s) => s.element.id === 'verified')!;
    expect(gateway.decision!.taken[0]!.flow).toBe('Flow_verified_activate');
    expect(gateway.decision!.explanation.join('\n')).toContain('case.confirmed (true) == true');
  });

  it('a duplicate email is rejected and nothing is created', () => {
    const r = createRun(shop, 'scenario-register-duplicate-email').runToEnd();
    expect(r.outcome).toBe('failed');
    expect(r.failure).toMatchObject({ code: 'E-CONSTRAINT-UNIQUE', element: 'createUser' });
    expect(r.failure!.message).toContain('already used by User "u1"');
    expect(Object.keys(r.store['entity-user']!)).toEqual(['u1']);
  });

  it('a suspended user cannot create a product: the nested call fails and the draft is rolled back', () => {
    const r = createRun(shop, 'scenario-create-product-suspended').runToEnd();
    expect(r.outcome).toBe('failed');
    expect(r.failure).toMatchObject({ code: 'E-VALIDATION-FAILED', element: 'checkSeller', process: 'process-authorize-seller', rolledBack: 1, propagatedThrough: ['process-authorize-seller', 'process-create-product'] });
    const frames = r.trace.map((s) => `${s.frame.depth}:${s.frame.module}:${s.element.id}`);
    expect(frames).toEqual(['0:module-product:StartEvent', '0:module-product:createDraft', '0:module-product:authorize', '1:module-auth:StartEvent', '1:module-auth:loadUser', '1:module-auth:checkSeller']);
    expect(r.trace.at(-1)!.dataChanges.map((c) => c.op)).toEqual(['undo']);
    expect(r.store['entity-product']).toEqual({});
    expect(r.failure!.explanation.join('\n')).toContain('lookup(@entity-user, case.userId).state ("suspended") == "active" ("active") → false');
  });

  it('a reservation above stock is rejected by the gateway and changes nothing', () => {
    const r = createRun(shop, 'scenario-reserve-above-stock').runToEnd();
    expect(r.failure!.code).toBe('E-INSUFFICIENT-STOCK');
    expect(r.store['entity-stock']!['s1']).toMatchObject({ available: '3', reserved: '0' });
    expect(r.store['entity-reservation']).toEqual({});
  });

  it('release restores stock', () => {
    const r = createRun(shop, 'scenario-release-stock').runToEnd();
    expect(r.outcome).toBe('completed');
    expect(r.store['entity-stock']!['s1']).toMatchObject({ available: '3', reserved: '0' });
    expect(r.store['entity-reservation']!['r1']!['state']).toBe('released');
  });
});

describe('validation', () => {
  it('finds no errors or warnings in the shop and labels the exploration bounded', () => {
    const report = validateProject(shop);
    expect(report.issues).toEqual([]);
    expect(report.bounded.runs).toBeGreaterThan(20);
    expect(report.bounded.label).toMatch(/^Bounded check, not exhaustive/);
  });

  it('detects the deliberately broken invariant with reproduction steps', () => {
    expect(checkScenario(broken, 'scenario-reserve-two').passed).toBe(true);
    const report = validateProject(broken, { projectPath: 'examples/poc-business/broken-inventory' });
    expect(report.issues.map((i) => i.code)).toEqual(['E-INVARIANT-VIOLATION']);
    const issue = report.issues[0]!;
    expect(issue.location).toMatchObject({ object: 'rule-stock-never-negative', process: 'process-reserve-stock', element: 'reserve' });
    expect(issue.reproduce).toContain('bizmodel exec examples/poc-business/broken-inventory scenario-reserve-two, with inputs.quantity = 4');
    expect(issue.message).toContain('bounded exploration');
  });
});

describe('browser build', () => {
  it('bundles the main entry for the browser (no node:*) and runs the POC from files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bizmodel-browser-'));
    try {
      const outfile = join(dir, 'exec.mjs');
      await build({ entryPoints: [fileURLToPath(new URL('../dist/index.js', import.meta.url))], bundle: true, platform: 'browser', format: 'esm', outfile, logLevel: 'silent' });
      const bundled = (await import(pathToFileURL(outfile).href)) as typeof import('../src/index.js');
      const model = await bundled.loadBusinessProject(await readProjectFiles(shopDir));
      const r = bundled.createRun(model, 'scenario-create-product-suspended').runToEnd();
      expect(`${JSON.stringify(r, null, 2)}\n`).toBe(readFileSync(join(shopDir, 'golden', 'scenario-create-product-suspended.json'), 'utf8'));
      expect(bundled.validateProject(model).errors).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CLI', () => {
  it('exec prints the trace and exits 0 when the expectation holds', () => {
    const out = execFileSync(process.execPath, [bin, 'exec', shopDir, 'scenario-create-product-suspended'], { encoding: 'utf8' });
    expect(out).toContain('calls process “Authorize seller”');
    expect(out).toContain('Expectation: met.');
  });

  it('exec text shows the field values each data change wrote (validation gap 6)', () => {
    const out = execFileSync(process.execPath, [bin, 'exec', shopDir, 'scenario-reserve-stock'], { encoding: 'utf8' });
    expect(out).toContain('update entity-stock/s1: available: "3" → "1", reserved: "0" → "2"');
    expect(out).toContain('create entity-reservation/r1: reservationId = "r1", stockId = "s1", quantity = "2"');
  });

  it('exec --json gives the run result', () => {
    const out = execFileSync(process.execPath, [bin, 'exec', shopDir, 'scenario-reserve-stock', '--json'], { encoding: 'utf8' });
    const json = JSON.parse(out) as { outcome: string; expectation: { passed: boolean } };
    expect(json.outcome).toBe('completed');
    expect(json.expectation.passed).toBe(true);
  });

  it('check exits 0 on the shop and 1 on the broken project', () => {
    const ok = spawnSync(process.execPath, [bin, 'check', shopDir], { encoding: 'utf8' });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('Bounded check, not exhaustive');
    const bad = spawnSync(process.execPath, [bin, 'check', brokenDir, '--json'], { encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect((JSON.parse(bad.stdout) as { errors: number }).errors).toBe(1);
  });

  it('usage errors exit 2', () => {
    expect(spawnSync(process.execPath, [bin, 'run'], { encoding: 'utf8' }).status).toBe(2);
    expect(spawnSync(process.execPath, [bin, 'exec', shopDir, 'scenario-nope'], { encoding: 'utf8' }).status).toBe(2);
  });
});
