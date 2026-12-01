// EXT-14: questions answered from retrieved model slices, citing ids, each fact labelled approved,
// draft, assumption or unresolved; why a rule exists; an entity's lifecycle; the replay of an
// approved scenario; and the answer without any provider.
import { beforeAll, describe, expect, it } from 'vitest';
import { AgentSession, featureSliceTool, getObject, moduleSlice, explainLifecycle, explainRule, FakeProvider, offlineAnswer, replayScenario, runCommand, searchModel, type AgentWorkspace } from '../src/index.js';
import { approvedWorkspace, shopFiles } from './helpers.js';

let ws: AgentWorkspace;

beforeAll(async () => {
  ({ ws } = approvedWorkspace(await shopFiles()));
  await ws.createDraft('Q&A fixture');
  await runCommand(ws, 'upsert_rule', { id: 'rule-quantity-positive', expression: 'case.quantity >= 1' });
  await runCommand(ws, 'upsert_scenario', { id: 'scenario-reserve-stock', name: 'Reserve two of three units' });
  await runCommand(ws, 'record_assumption', { id: 'assumption-no-backorders', statement: 'Customers never wait for stock (no backorders).', about: ['rule-stock-sufficient'] });
  await runCommand(ws, 'upsert_rule', { id: 'rule-reservation-limit', module: 'module-inventory', name: 'At most 10 units', kind: 'validation', expression: 'case.quantity <= 10', explanation: 'One reservation holds at most 10 units.' });
  await runCommand(ws, 'record_assumption', { id: 'assumption-limit-ten', statement: 'The limit is 10 units per reservation.', about: ['rule-reservation-limit'] });
  await runCommand(ws, 'record_decision', { id: 'decision-reservation-expiry', question: 'Do held reservations expire?', options: ['after 24 h', 'never'], about: ['entity-reservation'] });
});

describe('labels', () => {
  it('approved when identical to the approved version; draft when changed; assumption and unresolved from open notes', () => {
    expect(ws.label('rule-stock-never-negative').label).toBe('approved');
    expect(ws.label('process-reserve-stock').label).toBe('approved');
    expect(ws.label('rule-quantity-positive').label).toBe('draft');
    expect(ws.label('rule-reservation-limit')).toEqual({ label: 'assumption', openNotes: ['assumption-limit-ten'] });
    // An approved object stays approved when a draft adds an assumption about it; the note is listed.
    expect(ws.label('rule-stock-sufficient')).toEqual({ label: 'approved', openNotes: ['assumption-no-backorders'] });
    expect(ws.label('assumption-no-backorders').label).toBe('assumption');
    expect(ws.label('decision-reservation-expiry').label).toBe('unresolved');
    expect(ws.label('entity-reservation')).toEqual({ label: 'approved', openNotes: ['decision-reservation-expiry'] });
  });
});

describe('explanations', () => {
  it('why a rule exists: rationale, provenance, users, label', async () => {
    const r = (await explainRule(ws, 'rule-stock-never-negative')) as Record<string, unknown>;
    expect(r).toMatchObject({ id: 'rule-stock-never-negative', label: 'approved', kind: 'invariant', why: 'Owner requirement: inventory can never go negative.', says: 'Available and reserved stock are never below 0.' });
    const changed = (await explainRule(ws, 'rule-quantity-positive')) as Record<string, unknown>;
    expect(changed['label']).toBe('draft');
    expect(changed['gap']).toMatch(/no rationale/);
    expect((changed['usedBy'] as { id: string }[]).map((u) => u.id)).toContain('process-binding-reserve-stock');
    const assumed = (await explainRule(ws, 'rule-stock-sufficient')) as { notes: { id: string; status: string }[] };
    expect(assumed.notes).toEqual([{ id: 'assumption-no-backorders', type: 'assumption', status: 'open', text: 'Customers never wait for stock (no backorders).' }]);
    await expect(explainRule(ws, 'rule-nope')).rejects.toMatchObject({ code: 'E-NOT-FOUND' });
  });

  it('an entity lifecycle from its state machine, with the processes that perform each transition', async () => {
    const l = (await explainLifecycle(ws, 'entity-user')) as { machine: string; initial: string; transitions: { id: string; guard: { rule: string } | null; performedBy: string[] }[]; states: { state: string; terminal: boolean }[] };
    expect(l.machine).toBe('state-machine-user');
    expect(l.initial).toBe('pending');
    expect(l.states.find((s) => s.state === 'closed')!.terminal).toBe(true);
    const activate = l.transitions.find((t) => t.id === 'activate')!;
    expect(activate.guard!.rule).toBe('rule-email-verified');
    expect(activate.performedBy).toEqual(['process-register#activate']);
    expect(l.transitions.find((t) => t.id === 'reinstate')!.performedBy).toEqual([]);
  });

  it('replays an approved scenario on the approved version, even when the draft changed it', async () => {
    const r = (await replayScenario(ws, 'scenario-reserve-stock')) as Record<string, unknown>;
    expect(r).toMatchObject({ scenario: 'scenario-reserve-stock', name: 'Reserve within available stock', ranOn: 'approved version v1', label: 'approved', outcome: 'completed', passed: true });
    expect(r['note']).toMatch(/differs in the current draft/);
    expect((r['trace'] as string[]).some((l) => /Enough stock\?/.test(l))).toBe(true);
  });

  it('slices reuse the exec read views, labelled', async () => {
    const p = (await getObject(ws, 'process-reserve-stock')) as { label: string; process: { decisions: { id: string }[]; module: string } };
    expect(p.label).toBe('approved');
    expect(p.process.module).toBe('module-inventory');
    expect(p.process.decisions.map((d) => d.id)).toEqual(['enough']);
    const f = (await featureSliceTool(ws, 'process-create-product')) as { processes: { id: string }[]; labels: Record<string, string> };
    expect(f.processes.map((x) => x.id)).toEqual(['process-create-product', 'process-authorize-seller']);
    expect(f.labels['rule-user-can-sell']).toBe('approved');
    const m = (await moduleSlice(ws, 'module-inventory')) as { objects: { id: string; label: string }[]; notes: unknown[] };
    expect(m.objects.find((o) => o.id === 'rule-quantity-positive')!.label).toBe('draft');
    await expect(featureSliceTool(ws, 'module-auth')).rejects.toMatchObject({ code: 'E-NOT-FOUND' });
  });

  it('search finds objects by words, with labels', async () => {
    const hits = await searchModel(ws, 'Why can stock never be negative?');
    expect(hits[0]).toMatchObject({ id: 'rule-stock-never-negative', label: 'approved' });
  });
});

describe('Q&A through the loop', () => {
  it('answers from retrieved slices, cites ids with their labels and flags ids that are not in the model', async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ name: 'search_model', arguments: { query: 'reservation stock' } }, { name: 'explain_rule', arguments: { rule: 'rule-stock-sufficient' } }] },
      (req) => {
        // Retrieved slices came back as tool results, with labels.
        const tools = req.messages.filter((m) => m.role === 'tool').map((m) => (m as { content: string }).content);
        expect(tools.join(' ')).toContain('"label":"assumption"');
        return {
          content:
            'A reservation above the available stock is rejected [rule-stock-sufficient] (assumption: no backorders, [assumption-no-backorders]). Stock never goes negative [rule-stock-never-negative]. A limit of 10 units is proposed [rule-reservation-limit]. The minimum quantity rule [rule-quantity-positive] was changed in this draft. Whether reservations expire is open [decision-reservation-expiry]. See also [rule-made-up].',
        };
      },
    ]);
    const t = await new AgentSession(ws, provider, { mode: 'ask' }).send('What happens when someone reserves more than is in stock?');
    expect(t.kind).toBe('answer');
    expect(t.citations.map((c) => [c.id, c.label])).toEqual([
      ['rule-stock-sufficient', 'approved'],
      ['assumption-no-backorders', 'assumption'],
      ['rule-stock-never-negative', 'approved'],
      ['rule-reservation-limit', 'assumption'],
      ['rule-quantity-positive', 'draft'],
      ['decision-reservation-expiry', 'unresolved'],
    ]);
    expect(t.unknownIds).toEqual(['rule-made-up']);
    // The ask prompt tells the model to cite and label; the target is a draft from v1.
    expect(provider.requests[0]!.messages[0]!.content).toMatch(/Cite the id of every object/);
  });

  it('without a provider, ask still says what the model holds, labelled, and says no provider is set', async () => {
    const t = await new AgentSession(ws, null, { mode: 'ask' }).send('Why does the stock never negative rule exist?');
    expect(t.kind).toBe('no-provider');
    expect(t.text).toMatch(/No AI provider is configured/);
    expect(t.text).toMatch(/\[rule-stock-never-negative\] Stock never negative \(rule, approved\)/);
    expect(t.text).toMatch(/why: Owner requirement: inventory can never go negative\./);
    expect(await offlineAnswer(ws, 'zzzz qqqq')).toMatch(/nothing that matches/);
  });
});
