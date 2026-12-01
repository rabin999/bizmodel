// `bizmodel ask` and `bizmodel chat`: no provider (said plainly), the key never a flag, a chat that
// writes the working model of a new project, and a chat on an approved project that drafts,
// explains and asks before applying. Also through the `bizmodel` binary of @bizmodel/collab.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Repository } from '@bizmodel/collab/node';
import { main as collabMain } from '@bizmodel/collab/node';
import { emptyProject, FakeProvider } from '../src/index.js';
import { main } from '../src/node/index.js';
import { cleanup, copyShop, tempProject } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
afterAll(cleanup);

function capture(): { out: string[]; err: string[]; deps: { out: (l: string) => void; err: (l: string) => void } } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, deps: { out: (l) => out.push(l), err: (l) => err.push(l) } };
}

async function* lines(...l: string[]): AsyncIterable<string> {
  for (const x of l) yield x;
}

describe('bizmodel ask / chat', () => {
  it('ask without a provider says so plainly and prints what the model holds, labelled', async () => {
    const c = capture();
    const code = await main(['ask', copyShop(), 'Why does the stock never negative rule exist?'], { ...c.deps, env: {} });
    expect(code).toBe(0);
    const text = c.out.join('\n');
    expect(text).toMatch(/No AI provider is configured/);
    expect(text).toMatch(/\[rule-stock-never-negative\] Stock never negative \(rule, draft\)/);
    expect(text).toMatch(/Sources: rule-stock-never-negative \(draft\)/);
  });

  it('chat without a provider stops with a plain message; the key is never a flag; usage errors exit 2', async () => {
    const c = capture();
    expect(await main(['chat', copyShop()], { ...c.deps, env: {} })).toBe(1);
    expect(c.err.join('\n')).toMatch(/no AI provider is configured/);
    expect(await main(['ask', copyShop(), 'q', '--api-key', 'sk-x'], c.deps)).toBe(2);
    expect(c.err.join('\n')).toMatch(/not taken as a flag/);
    expect(await main(['ask', copyShop()], c.deps)).toBe(2);
    expect(await main(['chat', copyShop(), '--max-rounds', '0'], c.deps)).toBe(2);
    expect(await main(['ask', '/nonexistent/project', 'q'], { ...c.deps, env: {} })).toBe(1);
  });

  it('chat on a new project writes the working model folder', async () => {
    const dir = tempProject(emptyProject('New shop'));
    const provider = new FakeProvider([{ toolCalls: [{ name: 'upsert_module', arguments: { id: 'module-auth', name: 'Authentication & Users' } }] }, { content: 'Created [module-auth].' }]);
    const c = capture();
    expect(await main(['chat', dir], { ...c.deps, provider, input: lines('Create the users module.', '') })).toBe(0);
    expect(c.out[0]).toMatch(/Working on main \(working\)/);
    expect(c.out).toContain('  · applied: created module module-auth');
    expect(JSON.parse(readFileSync(join(dir, 'catalog', 'module', 'module-auth.json'), 'utf8'))).toMatchObject({ id: 'module-auth', revision: 1 });
  });

  it('chat on an approved project drafts, shows the explanation, and applies only after "y"', async () => {
    const dir = copyShop();
    const repo = await Repository.open(dir);
    await repo.setStatus({ name: 'o', role: 'owner' }, 'main', 'under-review');
    await repo.approve({ name: 'r', role: 'reviewer' }, 'main', (await repo.target('main')).hash);
    const script = () => [
      { toolCalls: [{ name: 'create_draft', arguments: { title: 'Explain rule' } }] },
      { toolCalls: [{ name: 'upsert_rule', arguments: { id: 'rule-quantity-positive', rationale: 'A reservation of 0 units makes no sense.' } }] },
      { toolCalls: [{ name: 'explain_changes', arguments: {} }] },
      { toolCalls: [{ name: 'apply_changes', arguments: {} }] },
      { content: 'Done.' },
    ];
    const no = capture();
    expect(await main(['chat', dir], { ...no.deps, provider: new FakeProvider(script()), input: lines('Record why the quantity rule exists.', 'n', '') })).toBe(0);
    expect(no.out.join('\n')).toMatch(/Proposed change to draft-/);
    expect(no.out.join('\n')).toMatch(/Approved scenarios re-run/);
    expect(no.out.join('\n')).toMatch(/apply_changes: E-NOT-CONFIRMED/);
    // Validation gap 6: the staged line comes before the prompt, the refusal after the answer.
    const staged = no.out.findIndex((l) => /^ {2}· staged: /.test(l));
    const prompt = no.out.indexOf('Apply these changes to the draft? [y/N]');
    const refusal = no.out.findIndex((l) => /apply_changes: E-NOT-CONFIRMED/.test(l));
    expect(staged).toBeGreaterThan(0);
    expect(staged).toBeLessThan(prompt);
    expect(refusal).toBeGreaterThan(prompt);
    expect(no.out.filter((l) => /^ {2}· staged: /.test(l))).toHaveLength(1);
    const yes = capture();
    expect(await main(['chat', dir], { ...yes.deps, provider: new FakeProvider(script()), input: lines('Record why the quantity rule exists.', 'y', '') })).toBe(0);
    // Two drafts: the first (answered "n") kept the approved rule; the second has the change.
    const drafts = (await repo.listVersions()).drafts;
    const rationales = drafts.map((d) => (JSON.parse(readFileSync(join(d.path!, 'catalog', 'rule', 'rule-quantity-positive.json'), 'utf8')) as { rationale?: string }).rationale ?? null);
    expect(rationales.sort()).toEqual(['A reservation of 0 units makes no sense.', null]);
    expect(JSON.parse(readFileSync(join(dir, 'catalog', 'rule', 'rule-quantity-positive.json'), 'utf8')).rationale).toBeUndefined();
    expect((await repo.listVersions()).versions[0]!.intact).toBe(true);
  });

  it('runs as `bizmodel ask` from the collab binary', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const saved = { ...process.env };
    for (const k of ['BIZMODEL_PROVIDER_URL', 'BIZMODEL_MODEL', 'OPENAI_BASE_URL', 'OPENAI_MODEL']) delete process.env[k];
    try {
      expect(await collabMain(['ask', copyShop(), 'stock'])).toBe(0);
      expect(write.mock.calls.map((c) => String(c[0])).join('')).toMatch(/No AI provider is configured/);
    } finally {
      process.env = saved;
      write.mockRestore();
    }
    expect(existsSync(join(copyShop(), 'versions'))).toBe(false);
  });
});
