// Consultant Trade Rewards (the first real-world case), built conversationally: the scripted
// conversation (fake LLM, real commands, real engine) produces exactly the committed example in
// examples/consultant-trade-rewards, which validates with 0 errors and meets every scenario.
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { checkScenario, createRun, loadBusinessProject, validateProject } from '@bizmodel/exec';
import { readProjectFiles } from '@bizmodel/exec/node';
import { AgentSession, FakeProvider, emptyProject, type TurnResult } from '../src/index.js';
import { CTR_TURNS } from './fixtures/ctr-conversation.js';
import { cleanup, play, workingWorkspace } from './helpers.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
afterAll(cleanup);

const EXAMPLE = join(import.meta.dirname, '../../../examples/consultant-trade-rewards');
let built: Record<string, string> = {};
let turns: TurnResult[] = [];

describe('Consultant Trade Rewards through the agent', () => {
  it('records the open questions first, then builds the model with no failed tool call', async () => {
    const ws = workingWorkspace(emptyProject('Consultant Trade Rewards'));
    const provider = new FakeProvider([]);
    turns = await play(new AgentSession(ws, provider), provider, CTR_TURNS);
    built = { ...ws.view() };
    expect(turns[0]!.kind).toBe('question');
    expect(turns.flatMap((t) => t.toolErrors)).toEqual([]);
    const checks = turns.flatMap((t) => t.changes).filter((c) => c.command === 'upsert_scenario');
    expect(checks).toHaveLength(12);
    for (const c of checks) expect((c.details as { check: { passed: boolean } }).check, c.summary).toMatchObject({ passed: true });
  });

  it('produces exactly the committed example', async () => {
    const committed = await readProjectFiles(EXAMPLE);
    const relevant = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).filter(([p]) => p === 'lila-project.json' || p.startsWith('catalog/') || p.startsWith('processes/')));
    expect(relevant(built)).toEqual(relevant(committed));
  });

  it('bizmodel check: 0 errors, 0 warnings (bounded); every scenario meets its expectation, deterministically', async () => {
    const model = await loadBusinessProject(await readProjectFiles(EXAMPLE));
    expect(model.problems).toEqual([]);
    const report = validateProject(model, { explore: true });
    expect(report.issues).toEqual([]);
    expect(report.bounded.label).toContain('not exhaustive');
    expect([...model.catalog.modules.keys()].sort()).toEqual(['module-accounts', 'module-redemption', 'module-rewards', 'module-sales']);
    expect(model.catalog.scenarios.size).toBe(12);
    for (const id of model.catalog.scenarios.keys()) {
      const check = checkScenario(model, id);
      expect(check.mismatches, id).toEqual([]);
      expect(JSON.stringify(createRun(model, id).runToEnd())).toBe(JSON.stringify(check.result));
    }
  });

  it('keeps what the requirement does not state as open decisions and assumptions', async () => {
    const files = await readProjectFiles(EXAMPLE);
    const decisions = Object.keys(files).filter((p) => p.startsWith('catalog/decision/'));
    const assumptions = Object.keys(files).filter((p) => p.startsWith('catalog/assumption/'));
    expect(decisions.length).toBeGreaterThanOrEqual(10);
    expect(assumptions.length).toBeGreaterThanOrEqual(10);
    for (const p of [...decisions, ...assumptions]) expect(JSON.parse(files[p]!).status, p).toBe('open');
    for (const id of ['decision-points-rate', 'decision-points-rounding', 'decision-points-expiry', 'decision-who-can-reject', 'decision-confirmation-deadline']) {
      expect(files[`catalog/decision/${id}.json`], id).toBeDefined();
    }
    // Every placeholder value is tied to an assumption that says it is one.
    const rate = JSON.parse(files['catalog/rule/rule-points-per-currency-unit.json']!);
    expect(rate.explanation).toContain('PLACEHOLDER');
    expect(JSON.parse(files['catalog/assumption/assumption-points-rate-placeholder.json']!).about).toContain('rule-points-per-currency-unit');
    expect(JSON.parse(files['catalog/assumption/assumption-deadline-placeholder.json']!).statement).toContain('P7D');
  });

  it('the behaviours the requirement asks for', async () => {
    const model = await loadBusinessProject(await readProjectFiles(EXAMPLE));
    const r = (id: string) => checkScenario(model, id).result;
    const confirmed = r('scenario-sale-confirmed');
    // The confirmed sale starts Award points in Rewards by a message; 25000.00 × 0.01 = 250 points.
    expect(confirmed.trace.some((s) => s.frame.process === 'process-award-points' && s.frame.instance === 1)).toBe(true);
    expect(confirmed.store['entity-reward']!['reward-s-100']!['points']).toBe('250');
    expect(confirmed.clock).toEqual({ start: '2026-12-01T09:00:00Z', end: '2026-12-03T09:00:00Z' });
    // The confirmation deadline (placeholder 7 days) rejects an unanswered sale.
    const expired = r('scenario-sale-confirmation-expired');
    expect(expired.trace.find((s) => s.element.id === 'confirmDeadline')!.at).toBe('2026-12-08T09:00:00Z');
    expect(r('scenario-sale-duplicate').failure!.code).toBe('E-STORE-EXISTS');
    expect(r('scenario-redeem-above-balance').store['entity-wallet']!['w-1']!['balance']).toBe('1000');
    expect(r('scenario-redeem-exact-balance').store['entity-wallet']!['w-1']!['balance']).toBe('0');
    const concurrent = r('scenario-redeem-concurrent');
    expect(concurrent.case['outcomes']).toEqual(['paid', 'rejected']);
    expect(concurrent.trace.filter((s) => s.element.id === 'handleEach' && s.kind === 'call').map((s) => s.iteration)).toEqual([1, 2]);
  });
});
