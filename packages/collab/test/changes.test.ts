/**
 * Structured model changes on drafts (EXT-12 write path) and the version-aware contract export and
 * conformance commands (EXT-13 regression against an approved version), on a copy of the POC shop.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { applyModelChange, proposeModelChange } from '../src/node/index.js';
import { approveMvp, cleanup, copyProject, editor, openRepo, owner } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
afterAll(cleanup);

const repo_ = fileURLToPath(new URL('../../../', import.meta.url));
const bin = join(repo_, 'packages/collab/bin/bizmodel.js');
const refImpl = join(repo_, 'examples/poc-business/reference-impl/inventory.ts');
const brokenImpl = join(repo_, 'examples/poc-business/reference-impl/inventory-broken.ts');
const op = [{ op: 'update', id: 'rule-quantity-positive', set: { explanation: 'At least one unit.' }, baseRevision: 1 }];

describe('applyModelChange', () => {
  it('writes an accepted change into a draft only; main and approved versions are immutable', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const v1 = await repo.target('v1');
    await expect(applyModelChange(repo, editor, 'main', op, { explore: false })).rejects.toMatchObject({ code: 'E-IMMUTABLE' });
    await expect(applyModelChange(repo, editor, 'v1', op, { explore: false })).rejects.toMatchObject({ code: 'E-IMMUTABLE' });
    await expect(applyModelChange(repo, editor, 'latest', op, { explore: false })).rejects.toMatchObject({ code: 'E-IMMUTABLE' });
    await expect(applyModelChange(repo, editor, 'draft-nope', op, { explore: false })).rejects.toMatchObject({ code: 'E-NOT-FOUND' });
    expect((await repo.target('v1')).hash).toBe(v1.hash);

    const d = await repo.createDraft(editor, { title: 'Clearer rule' });
    const r = await applyModelChange(repo, editor, d.ref, op, { explore: false });
    expect(r).toMatchObject({ accepted: true, written: ['catalog/rule/rule-quantity-positive.json'], deleted: [], hashBefore: v1.hash });
    expect(r.hashAfter).not.toBe(v1.hash);
    expect(JSON.parse(readFileSync(join(d.path!, 'catalog/rule/rule-quantity-positive.json'), 'utf8'))).toMatchObject({ revision: 2, explanation: 'At least one unit.' });
    // The approved version and the main model did not change.
    expect((await repo.target('v1')).hash).toBe(v1.hash);
    expect(JSON.parse(readFileSync(join(dir, 'catalog/rule/rule-quantity-positive.json'), 'utf8'))).toMatchObject({ revision: 1 });
    const diff = await repo.diff('v1', d.ref);
    expect(JSON.stringify(diff)).toContain('rule-quantity-positive');

    // Same operation again: the stored revision is now 2.
    const stale = await applyModelChange(repo, editor, d.ref, op, { explore: false });
    expect(stale.accepted).toBe(false);
    expect(stale.written).toEqual([]);
    // A change that breaks the model writes nothing.
    const broken = await applyModelChange(repo, editor, d.ref, [{ op: 'delete', id: 'entity-reservation' }], { explore: false });
    expect(broken).toMatchObject({ accepted: false, written: [], deleted: [], hashAfter: null });
    expect(existsSync(join(d.path!, 'catalog/entity/entity-reservation.json'))).toBe(true);
    // Create then delete.
    const created = await applyModelChange(repo, editor, d.ref, [{ op: 'create', object: { type: 'rule', id: 'rule-tmp', name: 'Tmp', module: 'module-inventory', kind: 'condition', expression: 'true' } }], { explore: false });
    expect(created.written).toEqual(['catalog/rule/rule-tmp.json']);
    const gone = await applyModelChange(repo, editor, d.ref, [{ op: 'delete', id: 'rule-tmp' }], { explore: false });
    expect(gone.deleted).toEqual(['catalog/rule/rule-tmp.json']);

    // Under review: refused until it is set back to draft.
    await repo.setStatus(owner, d.ref, 'under-review');
    await expect(applyModelChange(repo, editor, d.ref, [{ op: 'update', id: 'rule-quantity-positive', set: { name: 'Q' } }], { explore: false })).rejects.toMatchObject({ code: 'E-STATE' });
  });

  it('a hand-edited approved version is refused even for reading', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const file = join(dir, 'versions/approved/v1/catalog/rule/rule-quantity-positive.json');
    chmodSync(file, 0o644);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, readFileSync(file, 'utf8').replace('A reservation', 'Tampered: a reservation'));
    await expect(proposeModelChange(repo, 'v1', op, { explore: false })).rejects.toMatchObject({ code: 'E-TAMPERED' });
  });

  it('proposeModelChange works on any target and writes nothing', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const p = await proposeModelChange(repo, 'v1', op, { explore: false });
    expect(p).toMatchObject({ accepted: true, target: 'v1' });
    expect((await repo.target('v1')).hash).toBe(p.hash);
  });
});

describe('conform and export-contract on a version', () => {
  it('regression: a later draft is checked against the approved version, which the broken implementation fails', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    const hash = await approveMvp(repo);
    const out = join(dir, '..', 'report-v1');
    const ok = spawnSync(process.execPath, [bin, 'conform', dir, '--target', 'v1', '--module', 'module-inventory', '--adapter', `cmd:node ${refImpl}`, '--out', out], { encoding: 'utf8' });
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain(`Model: approved version v1 (content hash ${hash})`);
    const report = JSON.parse(readFileSync(join(out, 'conformance-report.json'), 'utf8')) as { source: string; summary: { passed: number } };
    expect(report.source).toBe(`approved version v1 (content hash ${hash})`);
    expect(report.summary.passed).toBe(6);
    const bad = spawnSync(process.execPath, [bin, 'conform', dir, '--target', 'latest', '--module', 'module-inventory', '--adapter', `cmd:node ${brokenImpl}`, '--out', join(dir, '..', 'report-bad')], { encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('FAIL scenario-reserve-above-stock');
    const missing = spawnSync(process.execPath, [bin, 'conform', dir, '--target', 'v9', '--adapter', `cmd:node ${refImpl}`], { encoding: 'utf8' });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/E-NOT-FOUND: no approved version v9/);
    const usage = spawnSync(process.execPath, [bin, 'conform', dir, '--target'], { encoding: 'utf8' });
    expect(usage.status).toBe(2);
  });

  it('export-contract of an approved version records which version it is; same version, same bytes', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    const hash = await approveMvp(repo);
    const a = join(dir, '..', 'contract-a');
    const b = join(dir, '..', 'contract-b');
    for (const out of [a, b]) {
      const r = spawnSync(process.execPath, [bin, 'export-contract', dir, '--target', 'v1', '--out', out], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
    }
    const ca = readFileSync(join(a, 'contract.json'), 'utf8');
    expect(readFileSync(join(b, 'contract.json'), 'utf8')).toBe(ca);
    expect((JSON.parse(ca) as { source: string }).source).toBe(`approved version v1 (content hash ${hash})`);
  });
});
