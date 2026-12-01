/**
 * Regression tests for the independent validation report (docs/platform/VALIDATION.md, Dec 2026),
 * through the real `bizmodel` binary. Needs `dist/` (the root `pretest` builds it).
 * - Gap 2: a long operator chain under the length limit used to stop `check` and `exec` with
 *   "Maximum call stack size exceeded"; it is now an `E-EXPR-LIMIT` issue.
 * - Gap 4: a `.lila` archive used to fail with a raw `ENOTDIR`; every command now says what it reads.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanup, copyProject } from './helpers.js';

const bin = fileURLToPath(new URL('../bin/bizmodel.js', import.meta.url));
const lila = fileURLToPath(new URL('../../../examples/pedido.lila', import.meta.url));

afterAll(cleanup);

function bizmodel(...args: string[]): { code: number; out: string; err: string } {
  const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, BIZMODEL_USER: 'cli-user', BIZMODEL_API_KEY: '' }, input: '' });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

describe('validation gap 2: long operator chains', () => {
  it('check and exec report E-EXPR-LIMIT instead of overflowing the stack', { timeout: 60_000 }, () => {
    const shop = copyProject();
    const file = join(shop, 'catalog/rule/rule-quantity-positive.json');
    const rule = JSON.parse(readFileSync(file, 'utf8')) as { expression: string };
    rule.expression = `case.quantity > 0 and ${Array.from({ length: 1981 }, () => '1').join('+')} > 0`;
    expect(rule.expression.length).toBe(3987);
    writeFileSync(file, JSON.stringify(rule, null, 2));

    const check = bizmodel('check', shop);
    expect(check.err).not.toMatch(/call stack/i);
    expect(check.code).toBe(1);
    expect(check.out).toMatch(/ERROR E-EXPR-LIMIT \[object=rule-quantity-positive path=expression\]/);
    expect(check.out).toMatch(/more than 128 operators in one chain or nesting/);

    const exec = bizmodel('exec', shop, 'scenario-reserve-stock');
    expect(exec.err).not.toMatch(/call stack/i);
    expect(`${exec.out}${exec.err}`).toMatch(/E-EXPR-LIMIT/);
  });
});

describe('validation gap 4: a .lila archive', () => {
  it('every command says it reads a project folder, never a raw ENOTDIR', () => {
    for (const args of [['check', lila], ['exec', lila, 'scenario-x'], ['version', 'list', lila], ['impact', lila], ['ask', lila, 'Why?']]) {
      const r = bizmodel(...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).not.toMatch(/ENOTDIR|scandir/);
      expect(r.err, args.join(' ')).toMatch(/is a \.lila archive; bizmodel reads a version 3 project folder/);
    }
    const missing = bizmodel('check', '/nonexistent/project');
    expect(missing.err).toMatch(/no project folder at \/nonexistent\/project/);
    expect(missing.err).not.toMatch(/ENOENT/);
  });
});
