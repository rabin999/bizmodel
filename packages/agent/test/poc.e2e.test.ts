// POC step 1 (Phase 3 exit) and steps 8–10 done by the agent: a scripted conversation (fake LLM,
// real commands, real engine) builds the three modules on an empty project; then a new
// requirement extends the approved version in a draft, explained (diff, impact, regression)
// before it is applied, with the approved version unchanged.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { checkScenario, loadBusinessProject, validateProject } from '@bizmodel/exec';
import { readProjectFiles } from '@bizmodel/exec/node';
import { Repository } from '@bizmodel/collab/node';
import { AgentSession, FakeProvider, readNotes, type Explanation, type TurnResult } from '../src/index.js';
import { openProjectWorkspace } from '../src/node/index.js';
import { EXTENSION_TURNS, POC_TURNS } from './fixtures/poc-conversation.js';
import { cleanup, play, tempProject, workingWorkspace } from './helpers.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
afterAll(cleanup);

let pocFiles: Record<string, string> = {};
let turns: TurnResult[] = [];

describe('POC step 1: the agent creates the three modules conversationally', () => {
  it('asks for the missing rules first, then builds Auth, Product and Inventory', async () => {
    const ws = workingWorkspace();
    const provider = new FakeProvider([]);
    const session = new AgentSession(ws, provider);
    turns = await play(session, provider, POC_TURNS);
    pocFiles = { ...ws.view() };

    // Turn 1: requirements incomplete → a question, with what is missing, and two open decisions.
    expect(turns[0]!.kind).toBe('question');
    expect(turns[0]!.question!.missing.length).toBeGreaterThanOrEqual(3);
    expect(turns[0]!.changes.map((c) => c.objects[0])).toEqual(['decision-email-verification', 'decision-overbooking']);
    for (const t of turns.slice(1)) expect(t.kind).toBe('answer');
    // No tool call failed, and no change left a new validation error behind at the end of a turn.
    expect(turns.flatMap((t) => t.toolErrors)).toEqual([]);
    for (const t of turns) for (const c of t.changes) expect(c.staged).toBe(false);
    // Every scenario written was checked by the engine when it was written, and met its expectation.
    const checks = turns.flatMap((t) => t.changes).filter((c) => c.command === 'upsert_scenario');
    expect(checks.length).toBe(24);
    for (const c of checks) expect((c.details as { check: { passed: boolean; mismatches: string[] } }).check, c.summary).toMatchObject({ passed: true });
  });

  it('the resulting project passes validateProject (with exploration) and every scenario passes checkScenario', async () => {
    const model = await loadBusinessProject(pocFiles);
    expect(model.problems).toEqual([]);
    const report = validateProject(model, { explore: true });
    expect(report.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(report.errors).toBe(0);
    expect([...model.catalog.modules.keys()].sort()).toEqual(['module-auth', 'module-inventory', 'module-product']);
    expect(model.processes.size).toBe(10);
    for (const id of model.catalog.scenarios.keys()) expect(checkScenario(model, id).passed, id).toBe(true);
    // Modules reference each other by stable id.
    expect(model.catalog.modules.get('module-product')!.dependencies).toEqual(['module-auth']);
    expect(model.catalog.modules.get('module-inventory')!.dependencies).toEqual(['module-product']);
    expect(model.catalog.entities.get('entity-product')!.fields.find((f) => f.key === 'sellerId')!.reference!.entity).toBe('entity-user');
  });

  it('covers the POC behaviours', async () => {
    const model = await loadBusinessProject(pocFiles);
    const run = (id: string) => checkScenario(model, id).result;
    // email uniqueness
    expect(run('scenario-register-duplicate-email')).toMatchObject({ outcome: 'failed', failure: { code: 'E-CONSTRAINT-UNIQUE' } });
    // pending → active through a simulated email (recorded, never sent)
    const verified = run('scenario-register-verified');
    expect(verified.store['entity-user']!['u4']!['state']).toBe('active');
    expect(verified.trace.flatMap((s) => s.external).map((e) => e.key)).toEqual(['verificationEmail']);
    expect(run('scenario-register-unverified').store['entity-user']!['u4']!['state']).toBe('pending');
    // a suspended user is blocked from products (nested call into Auth fails, draft rolled back)
    expect(run('scenario-create-product-suspended')).toMatchObject({ outcome: 'failed', failure: { code: 'E-VALIDATION-FAILED' } });
    expect(run('scenario-create-product-suspended').store['entity-product'] ?? {}).toEqual({});
    // product create / update / publish / deactivate
    expect(run('scenario-create-product').store['entity-product']!['p1']).toMatchObject({ state: 'draft', sellerId: 'u1' });
    expect(run('scenario-update-product').store['entity-product']!['p1']).toMatchObject({ title: 'Blue mug, large' });
    expect(run('scenario-publish-product').store['entity-product']!['p1']).toMatchObject({ state: 'published' });
    expect(run('scenario-deactivate-product').store['entity-product']!['p1']).toMatchObject({ state: 'deactivated' });
    // stock create / reserve / reject above stock / release
    expect(run('scenario-create-stock').store['entity-stock']!['s1']).toMatchObject({ available: '3', reserved: '0' });
    expect(run('scenario-reserve-stock').store['entity-stock']!['s1']).toMatchObject({ available: '1', reserved: '2' });
    expect(run('scenario-reserve-above-stock')).toMatchObject({ outcome: 'failed', failure: { code: 'E-INSUFFICIENT-STOCK' } });
    expect(run('scenario-release-stock').store['entity-stock']!['s1']).toMatchObject({ available: '3', reserved: '0' });
    // no negative stock: the invariant is in the model and checked after every step
    expect(model.catalog.rules.get('rule-stock-never-negative')).toMatchObject({ kind: 'invariant', entity: 'entity-stock' });
    // decisions resolved, one assumption open; provenance recorded on what the agent wrote
    const notes = readNotes(pocFiles);
    expect(notes.filter((n) => n.type === 'decision').map((n) => n.status)).toEqual(['resolved', 'resolved']);
    expect(notes.filter((n) => n.status === 'open').map((n) => n.id)).toEqual(['assumption-user-id-given']);
    expect(JSON.parse(pocFiles['catalog/rule/rule-user-can-sell.json']!).provenance.request).toMatch(/^Emails are unique/);
  });

  it('the final check turn used the engine (validate, scenarios, gaps) and cited real ids', () => {
    const last = turns.at(-1)!;
    expect(last.toolCalls.map((t) => t.name)).toEqual(['validate', 'check_scenarios', 'find_gaps']);
    expect(last.toolCalls[1]!.result).toMatchObject({ total: 24, passed: 24, failed: 0 });
    const gaps = last.toolCalls[2]!.result as { kind: string; where: string }[];
    expect(gaps.map((g) => `${g.kind} ${g.where}`)).toEqual(['transition-unused state-machine-user / reinstate', 'open-assumption assumption-user-id-given']);
    expect(last.citations.map((c) => [c.id, c.label])).toEqual([
      ['assumption-user-id-given', 'assumption'],
      ['state-machine-user', 'draft'],
    ]);
    expect(last.unknownIds).toEqual([]);
  });
});

describe('POC steps 8–10: the agent extends the approved model', () => {
  it('refuses to touch the approved version, drafts, explains (diff, impact, regression), asks, and applies only when confirmed', async () => {
    const dir = tempProject(pocFiles, 'shop');
    const repo = await Repository.open(dir);
    await repo.setStatus({ name: 'olga', role: 'owner' }, 'main', 'under-review');
    const { hash } = await repo.target('main');
    await repo.approve({ name: 'rita', role: 'reviewer' }, 'main', hash, 'MVP accepted');
    const v1Before = readProjectFiles(join(dir, 'versions', 'approved', 'v1'));

    const ws = await openProjectWorkspace(dir);
    expect(ws.kind).toBe('readonly');
    const shown: Explanation[] = [];
    const provider = new FakeProvider([]);
    const session = new AgentSession(ws, provider, { confirm: async (e) => (shown.push(e), true) });
    const [first] = await play(session, provider, EXTENSION_TURNS.slice(0, 1));

    // Turn 1: the direct write is refused, a draft is made, the change is staged and explained, and
    // because approved scenarios regress the agent asks before going on. Nothing applied yet.
    expect(first!.toolErrors.map((t) => [t.name, t.error!.code])).toEqual([['upsert_rule', 'E-IMMUTABLE']]);
    expect(first!.kind).toBe('question');
    const explained = first!.toolCalls.find((t) => t.name === 'explain_changes')!.result as Explanation;
    expect(explained.against).toBe('v1');
    expect(explained.impact.modules.map((m) => m.id).sort()).toEqual(['module-auth', 'module-inventory', 'module-product']);
    expect(explained.impact.processes.map((p) => p.id)).toContain('process-publish-product');
    expect(explained.impact.processes.map((p) => p.id)).not.toContain('process-register');
    expect(explained.regression.summary.regressions).toBe(2);
    expect(explained.regression.scenarios.filter((s) => s.regression).map((s) => s.scenario).sort()).toEqual(['scenario-authorize-suspended', 'scenario-create-product-suspended']);
    expect(explained.preservesApprovedBehaviour).toBe(false);
    expect(ws.kind).toBe('draft');
    expect(ws.status().staged).toBeGreaterThan(0);
    expect(readFileSync(join(dir, 'versions', 'drafts', ws.ref, 'catalog', 'rule', 'rule-user-can-sell.json'), 'utf8')).toBe(pocFiles['catalog/rule/rule-user-can-sell.json']);

    const [second] = await play(session, provider, EXTENSION_TURNS.slice(1));
    // Turn 2: the person accepts; the expectations are edited on purpose, re-explained, confirmed, applied.
    expect(second!.kind).toBe('answer');
    expect(second!.toolErrors).toEqual([]);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.regression.summary.regressions).toBe(0);
    expect(shown[0]!.regression.scenarios.filter((s) => s.expectationChanged).map((s) => s.scenario).sort()).toEqual(['scenario-authorize-suspended', 'scenario-create-product-suspended']);
    expect(shown[0]!.validation.errors).toBe(0);
    expect(ws.status().staged).toBe(0);

    // The draft on disk has the change; v1 is byte for byte what it was.
    const draftFiles = await readProjectFiles(join(dir, 'versions', 'drafts', ws.ref));
    const draftModel = await loadBusinessProject(draftFiles);
    expect(draftModel.catalog.rules.has('rule-seller-not-suspended')).toBe(true);
    expect(checkScenario(draftModel, 'scenario-publish-suspended-rejected').passed).toBe(true);
    for (const id of draftModel.catalog.scenarios.keys()) expect(checkScenario(draftModel, id).passed, id).toBe(true);
    expect(await readProjectFiles(join(dir, 'versions', 'approved', 'v1'))).toEqual(await v1Before);
    expect((await repo.listVersions()).versions[0]!.intact).toBe(true);
    const impact = await repo.impact(ws.ref);
    expect(impact.modules.map((m) => m.id)).toContain('module-product');
  });
});
