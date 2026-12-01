// Impact: reverse closure over stable ids (references, call activities, cross-module rule refs,
// data written by affected processes), broken references and incompatible contracts; regression.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { loadBusinessProject, type BusinessModel } from '@bizmodel/exec';
import { analyzeImpact, asText, diffModels, regress, type ImpactReport } from '../src/index.js';
import { readModelFiles } from '../src/node/index.js';
import { applyStep, cleanup, copyProject, readJson, writeJson } from './helpers.js';

// Validation runs the bounded exploration (about 1 s per run alone); the full suite runs many files at once.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterAll(cleanup);

async function load(dir: string): Promise<{ files: Record<string, Uint8Array>; model: BusinessModel }> {
  const files = await readModelFiles(dir);
  return { files, model: await loadBusinessProject(asText(files)) };
}

async function impactOf(edit: (dir: string) => void): Promise<{ report: ImpactReport; base: BusinessModel; head: BusinessModel }> {
  const base = await load(copyProject());
  const dir = copyProject();
  edit(dir);
  const head = await load(dir);
  const diff = diffModels(base.files, head.files, { before: base.model, after: head.model });
  return { report: analyzeImpact(base.model, head.model, diff), base: base.model, head: head.model };
}

const ids = (items: readonly { id: string }[]): string[] => items.map((i) => i.id).sort();

describe('impact analysis', () => {
  it('changing what a suspended user may do lists the Product and Inventory processes (POC step 9)', async () => {
    const { report } = await impactOf((dir) => applyStep('step-1', dir));
    expect(ids(report.changed)).toEqual(['process-binding-publish-product', 'rule-seller-not-suspended', 'rule-user-can-sell', 'rule-user-suspended', 'scenario-publish-suspended-rejected']);
    expect(report.modules.map((m) => [m.id, m.direct])).toEqual([
      ['module-auth', true],
      ['module-inventory', false],
      ['module-product', true],
    ]);
    const product = report.modules.find((m) => m.id === 'module-product')!;
    expect(product.processes).toEqual(['process-create-product', 'process-deactivate-product', 'process-publish-product', 'process-update-product']);
    const inventory = report.modules.find((m) => m.id === 'module-inventory')!;
    expect(inventory.processes).toEqual(['process-create-stock', 'process-release-stock', 'process-reserve-stock']);
    // Register and suspend do not read anything the change touches.
    expect(ids(report.processes)).not.toContain('process-register');
    expect(ids(report.processes)).not.toContain('process-suspend-user');
    // Create product is reached through the call activity to Authorize seller.
    const create = report.processes.find((p) => p.id === 'process-create-product')!;
    expect(create).toMatchObject({ reason: 'reference', direct: false });
    expect(create.via).toEqual(['rule-user-can-sell', 'process-binding-authorize-seller', 'process-authorize-seller', 'process-create-product']);
    // Create stock is reached through the product records the publish process writes.
    const stock = report.processes.find((p) => p.id === 'process-create-stock')!;
    expect(stock.reason).toBe('data');
    expect(stock.via).toContain('entity-product (records)');
    expect(stock.via).toContain('rule-product-published');
    expect(report.problems).toEqual([]);
    expect(report.stateMachines).toEqual([]);
  });

  it('follows a rule referenced from another module (cross-module @rule) to that module\'s processes', async () => {
    // Both versions: Inventory's "stock count valid" also checks Auth's "email format" by id.
    const crossRef = (dir: string): void => {
      const path = join(dir, 'catalog/rule/rule-stock-count-valid.json');
      const r = readJson(path);
      writeJson(path, { ...r, expression: `(${r['expression'] as string}) and @rule-email-format` });
    };
    const baseDir = copyProject();
    crossRef(baseDir);
    const headDir = copyProject();
    crossRef(headDir);
    const email = join(headDir, 'catalog/rule/rule-email-format.json');
    writeJson(email, { ...readJson(email), expression: 'len(case.email) > 3' });
    const base = await load(baseDir);
    const head = await load(headDir);
    const report = analyzeImpact(base.model, head.model, diffModels(base.files, head.files, { before: base.model, after: head.model }));
    expect(ids(report.changed)).toEqual(['rule-email-format']);
    const stockRule = report.rules.find((r) => r.id === 'rule-stock-count-valid')!;
    expect(stockRule).toMatchObject({ reason: 'reference', direct: true, module: 'module-inventory' });
    const p = report.processes.find((x) => x.id === 'process-create-stock')!;
    expect(p).toMatchObject({ reason: 'reference', module: 'module-inventory' });
    expect(p.via).toEqual(['rule-email-format', 'rule-stock-count-valid', 'process-binding-create-stock', 'process-create-stock']);
    expect(report.modules.find((m) => m.id === 'module-inventory')).toMatchObject({ direct: true });
    // The email rule is also a validation of the user entity, so every user of users is reached too.
    expect(report.modules.find((m) => m.id === 'module-auth')).toMatchObject({ direct: true, processes: expect.arrayContaining(['process-register']) });
    expect(report.entities.find((e) => e.id === 'entity-user')).toMatchObject({ reason: 'reference', direct: true });
  });

  it('reports broken references (new) and incompatible contracts', async () => {
    const { report } = await impactOf((dir) => {
      rmSync(join(dir, 'catalog/rule/rule-user-authorized.json'));
      const path = join(dir, 'catalog/process-binding/process-binding-authorize-seller.json');
      const b = readJson(path) as { contract: { inputs: unknown[] } };
      b.contract.inputs.push({ name: 'channel', type: 'text', required: true });
      writeJson(path, b);
    });
    expect(report.changed.map((c) => [c.id, c.change])).toEqual(expect.arrayContaining([['rule-user-authorized', 'removed'], ['process-binding-authorize-seller', 'modified']]));
    const broken = report.problems.filter((p) => p.kind === 'broken-reference');
    expect(broken.length).toBeGreaterThan(0);
    expect(broken.every((p) => p.new)).toBe(true);
    expect(broken.some((p) => p.issue.message.includes('rule-user-authorized'))).toBe(true);
    const contracts = report.problems.filter((p) => p.kind === 'incompatible-contract');
    expect(contracts.map((c) => c.issue.code)).toContain('E-CONTRACT-INPUT');
    // Every caller of Authorize seller passes userId only: each is reported.
    expect(new Set(contracts.map((c) => c.issue.location.process))).toEqual(new Set(['process-create-product', 'process-update-product', 'process-publish-product', 'process-deactivate-product']));
    expect(report.validation.newErrors).toBeGreaterThan(0);
    // The removed rule's users are affected even though the rule is gone.
    expect(report.rules.find((r) => r.id === 'rule-user-can-sell')).toMatchObject({ reason: 'reference', direct: true });
  });

  it('a changed entity definition reaches its machine, the entities that reference it, and every scenario that loads it', async () => {
    const { report } = await impactOf((dir) => {
      const path = join(dir, 'catalog/entity/entity-user.json');
      const e = readJson(path) as { fields: { key: string; required?: boolean }[] };
      e.fields.find((f) => f.key === 'name')!.required = false;
      writeJson(path, e);
    });
    // Product records reference users (sellerId), so the product entity and its machine are reached too.
    expect(ids(report.stateMachines)).toEqual(['state-machine-product', 'state-machine-reservation', 'state-machine-user']);
    expect(report.entities.find((e) => e.id === 'entity-product')).toMatchObject({ reason: 'reference', direct: true });
    expect(ids(report.processes)).toEqual(expect.arrayContaining(['process-register', 'process-suspend-user', 'process-authorize-seller']));
    expect(report.scenarios.length).toBeGreaterThan(10);
  });

  it('an unchanged model has no impact', async () => {
    const { report } = await impactOf(() => undefined);
    expect(report.changed).toEqual([]);
    expect(report.affected).toEqual([]);
    expect(report.modules).toEqual([]);
  });
});

describe('regression', () => {
  it('re-runs the approved scenarios of the affected processes and reports which outcomes changed (POC step 10)', async () => {
    const { report, base, head } = await impactOf((dir) => applyStep('step-1', dir));
    const r = regress(base, head, { impact: report });
    expect(r.summary).toEqual({ run: 16, changed: 1, regressions: 1, unchanged: 14, added: 1, skipped: 5 });
    const suspended = r.scenarios.find((s) => s.scenario === 'scenario-create-product-suspended')!;
    expect(suspended).toMatchObject({ regression: true, changed: true, expectationChanged: false });
    expect(suspended.before).toMatchObject({ outcome: 'failed', failureCode: 'E-VALIDATION-FAILED', passed: true });
    expect(suspended.after).toMatchObject({ outcome: 'completed', failureCode: null, passed: false });
    expect(suspended.changes).toContain('outcome: failed → completed');
    expect(suspended.changes).toContain('store entity-product/p1: now created');
    const added = r.scenarios.find((s) => s.selected === 'new')!;
    expect(added).toMatchObject({ scenario: 'scenario-publish-suspended-rejected', before: null, regression: false });
    expect(added.after).toMatchObject({ outcome: 'failed', passed: true });
    // Scenarios of unaffected processes are skipped unless asked for.
    expect(r.scenarios.map((s) => s.scenario)).not.toContain('scenario-register-verified');
    const all = regress(base, head, { impact: report, all: true });
    expect(all.summary.run).toBe(21);
    expect(all.summary.skipped).toBe(0);
  });

  it('once the expectation is updated on purpose, nothing regresses and the edit is flagged', async () => {
    const { report, base, head } = await impactOf((dir) => {
      applyStep('step-1', dir);
      applyStep('step-2', dir);
    });
    const r = regress(base, head, { impact: report });
    expect(r.summary.regressions).toBe(0);
    const s = r.scenarios.find((x) => x.scenario === 'scenario-create-product-suspended')!;
    expect(s).toMatchObject({ changed: true, expectationChanged: true, regression: false });
    expect(s.before!.passed).toBe(true);
    expect(s.after!.passed).toBe(true);
  });

  it('a removed scenario that passed is a regression; a run that cannot start is reported, not thrown', async () => {
    const { report, base, head } = await impactOf((dir) => {
      rmSync(join(dir, 'catalog/scenario/scenario-publish-product.json'));
      const path = join(dir, 'catalog/scenario/scenario-update-product.json');
      writeJson(path, { ...readJson(path), process: 'process-nowhere' });
    });
    const r = regress(base, head, { impact: report, all: true });
    expect(r.scenarios.find((s) => s.scenario === 'scenario-publish-product')).toMatchObject({ after: null, regression: true, changes: ['scenario removed'] });
    const broken = r.scenarios.find((s) => s.scenario === 'scenario-update-product')!;
    expect(broken.after).toMatchObject({ outcome: 'setup-error', passed: false });
    expect(broken.regression).toBe(true);
  });
});
