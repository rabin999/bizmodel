/**
 * POC steps 7-10 end to end through the `bizmodel` command line (local single-user mode), on a
 * copy of `examples/poc-business/shop`: approve v1 → draft → "suspended users cannot publish
 * products" → impact lists Product and Inventory → regression reports the changed outcome →
 * approval refused while validation has errors, accepted once clean → v1 still byte-identical and
 * restorable → merge. Needs `dist/` (the root `pretest` builds it).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanup, CHANGE, copyProject, SHOP } from './helpers.js';

const bin = fileURLToPath(new URL('../bin/bizmodel.js', import.meta.url));

afterAll(cleanup);

function bizmodel(...args: string[]): { code: number; out: string; err: string; json: () => unknown } {
  const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, BIZMODEL_USER: 'cli-user' } });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) as unknown };
}

describe('POC steps 7-10 through the CLI', () => {
  it('runs the whole collaboration flow', { timeout: 60_000 }, () => {
    const shop = copyProject();
    const v1Bytes = readFileSync(join(SHOP, 'catalog/rule/rule-user-can-sell.json'));

    // 7. The client explores and approves the MVP as v1.
    expect(bizmodel('review', 'status', shop, '--set', 'under-review', '--user', 'editor').code).toBe(0);
    const h1 = bizmodel('version', 'hash', shop).out.trim();
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    const a1 = bizmodel('version', 'approve', shop, '--hash', h1, '--user', 'client', '--feedback', 'MVP accepted', '--json');
    expect(a1.code).toBe(0);
    expect(a1.json()).toMatchObject({ version: { version: 'v1', hash: h1 }, approval: { approver: 'client', validation: { errors: 0 } } });

    // 8. A new requirement extends the approved model in a draft.
    const draft = bizmodel('version', 'draft', shop, '--title', 'Suspended users cannot publish products', '--json').json() as { ref: string; path: string; base: string };
    expect(draft.base).toBe('v1');
    cpSync(join(CHANGE, 'step-1'), draft.path, { recursive: true });
    const comment = bizmodel('review', 'comment', draft.path, '--on', 'process-publish-product#checkOwner', '--change-request', '--user', 'client', 'Suspended users cannot publish products.');
    expect(comment.code).toBe(0);

    const diff = bizmodel('version', 'diff', shop, 'v1', draft.ref, '--json').json() as { summary: object };
    expect(diff.summary).toEqual({ added: 3, removed: 0, modified: 2, renamed: 0 });

    // 9. Impact lists Product and Inventory.
    const impact = bizmodel('impact', draft.path, '--json').json() as { against: string; modules: { id: string; processes: string[] }[] };
    expect(impact.against).toBe('v1');
    expect(impact.modules.map((m) => m.id)).toEqual(['module-auth', 'module-inventory', 'module-product']);
    expect(impact.modules.find((m) => m.id === 'module-product')!.processes).toContain('process-publish-product');
    expect(impact.modules.find((m) => m.id === 'module-inventory')!.processes).toEqual(['process-create-stock', 'process-release-stock', 'process-reserve-stock']);
    const impactText = bizmodel('impact', draft.path).out;
    expect(impactText).toContain('indirect module-inventory "Inventory"');

    // 10. The approved scenarios are re-run; the changed outcome is a regression (exit 1).
    const reg = bizmodel('regress', draft.path, '--json');
    expect(reg.code).toBe(1);
    expect((reg.json() as { summary: object }).summary).toEqual({ run: 16, changed: 1, regressions: 1, unchanged: 14, added: 1, skipped: 5 });
    expect(bizmodel('regress', draft.path).out).toContain('REGRESSION scenario-create-product-suspended: failed E-VALIDATION-FAILED ✓ → completed ✗');

    // Approval refused while validation has errors.
    expect(bizmodel('review', 'status', draft.path, '--set', 'under-review').code).toBe(0);
    const h2 = bizmodel('version', 'hash', draft.path).out.trim();
    const refused = bizmodel('version', 'approve', draft.path, '--hash', h2, '--user', 'client');
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('E-VALIDATION: approval refused: validation found 1 error(s)');
    expect(refused.err).toContain('E-SCENARIO-MISMATCH');
    expect(bizmodel('review', 'request-changes', draft.path, '--hash', h2, '--feedback', 'Update the suspended-user scenario', '--user', 'client').code).toBe(0);

    // The editor accepts the new behaviour on purpose; the regression is gone; approval accepted.
    cpSync(join(CHANGE, 'step-2'), draft.path, { recursive: true });
    expect(bizmodel('regress', draft.path).code).toBe(0);
    bizmodel('review', 'status', draft.path, '--set', 'under-review');
    const h3 = bizmodel('version', 'hash', draft.path).out.trim();
    const a2 = bizmodel('version', 'approve', draft.path, '--hash', h3, '--user', 'client', '--json');
    expect(a2.code).toBe(0);
    expect(a2.json()).toMatchObject({ version: { version: 'v2', parent: 'v1', hash: h3 } });

    // v1 is still byte-identical; merge v2 into main; restore v1.
    expect(readFileSync(join(shop, 'versions/approved/v1/catalog/rule/rule-user-can-sell.json'))).toEqual(v1Bytes);
    const merged = bizmodel('version', 'merge', shop, 'v2', '--json');
    expect(merged.code).toBe(0);
    expect(merged.json()).toMatchObject({ fastForward: true, main: { matches: 'v2' } });
    expect(bizmodel('version', 'hash', shop).out.trim()).toBe(h3);
    const restored = bizmodel('version', 'restore', shop, 'v1', '--json');
    expect(restored.json()).toMatchObject({ matches: 'v1', hash: h1 });
    expect(readFileSync(join(shop, 'catalog/rule/rule-user-can-sell.json'))).toEqual(v1Bytes);

    const list = bizmodel('version', 'list', shop, '--json').json() as { versions: { version: string; intact: boolean }[] };
    expect(list.versions.map((v) => [v.version, v.intact])).toEqual([
      ['v1', true],
      ['v2', true],
    ]);
    const history = bizmodel('review', 'status', shop, '--target', draft.ref, '--json').json() as { approvals: { decision: string }[]; comments: { kind: string }[] };
    expect(history.approvals.map((a) => a.decision)).toEqual(['changes-requested', 'approved']);
    expect(history.comments.map((c) => c.kind)).toEqual(['change-request']);
  });

  it('usage errors exit 2; exec and check still work through the same binary', () => {
    expect(bizmodel('version').code).toBe(2);
    expect(bizmodel('version', 'list').code).toBe(2);
    expect(bizmodel('version', 'list', SHOP, '--bogus').code).toBe(2);
    expect(bizmodel('nope').code).toBe(2);
    expect(bizmodel('check', SHOP).code).toBe(0);
    expect(bizmodel('exec', SHOP, 'scenario-publish-product').code).toBe(0);
    const notProject = bizmodel('version', 'list', join(SHOP, 'catalog'));
    expect(notProject.code).toBe(1);
    expect(notProject.err).toContain('not a project folder');
  });
});
