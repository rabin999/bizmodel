// The agent loop with the scripted provider: clarification questions, bounded rounds, tool errors
// surfaced to the model and to the caller, provider failures, no provider, and the ask mode's
// read-only tool set.
import { describe, expect, it } from 'vitest';
import { AgentSession, FakeProvider, toolsFor, type ChatRequest } from '../src/index.js';
import { approvedWorkspace, shopFiles, workingWorkspace } from './helpers.js';

const toolMessages = (r: ChatRequest) => r.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse((m as { content: string }).content) as { ok: boolean; error?: { code: string; message: string }; result?: unknown });

describe('agent loop', () => {
  it('asks a clarification question when the requirements are incomplete, and continues with the answer', async () => {
    const ws = workingWorkspace();
    const provider = new FakeProvider([
      { toolCalls: [{ name: 'ask_user', arguments: { question: 'Which roles may sell?', missing: ['selling roles'], options: ['sellers', 'sellers and admins'] } }] },
      { toolCalls: [{ name: 'upsert_module', arguments: { id: 'module-auth', name: 'Auth' } }] },
      { content: 'Done: [module-auth].' },
    ]);
    const s = new AgentSession(ws, provider);
    const q = await s.send('Model the users.');
    expect(q).toMatchObject({ kind: 'question', question: { question: 'Which roles may sell?', missing: ['selling roles'], options: ['sellers', 'sellers and admins'] }, rounds: 1 });
    expect(q.changes).toEqual([]);
    const a = await s.send('Sellers and admins.');
    expect(a.kind).toBe('answer');
    expect(a.changes.map((c) => c.summary)).toEqual(['created module module-auth']);
    expect(a.citations).toEqual([{ id: 'module-auth', name: 'Auth', label: 'draft' }]);
    // The conversation carries the question, the answer and the tool results (OpenAI wire shape).
    const last = provider.requests.at(-1)!;
    expect(last.messages[0]!.role).toBe('system');
    expect(last.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user', 'assistant', 'tool']);
    expect(last.tools.map((t) => t.name)).toContain('upsert_entity');
  });

  it('stops after maxRounds and says so', async () => {
    const ws = workingWorkspace();
    const loop = () => ({ toolCalls: [{ name: 'get_model_summary', arguments: {} }] });
    const provider = new FakeProvider([loop, loop, loop, loop]);
    const s = new AgentSession(ws, provider, { maxRounds: 3 });
    const t = await s.send('Keep reading.');
    expect(t.kind).toBe('limit');
    expect(t.rounds).toBe(3);
    expect(t.text).toMatch(/stopped after 3 rounds/);
    expect(provider.requests).toHaveLength(3);
    expect(provider.remaining).toBe(1);
  });

  it('returns tool errors to the model as data and reports them in the turn', async () => {
    const ws = workingWorkspace();
    const provider = new FakeProvider([
      {
        toolCalls: [
          { name: 'upsert_entity', arguments: { id: 'entity-user', module: 'module-nope', name: 'User', fields: [{ key: 'a', type: 'text' }] } },
          { name: 'no_such_tool', arguments: {} },
          { name: 'upsert_module', arguments: '{"id": "module-auth", "name": ' },
          { name: 'get_object', arguments: { id: 'entity-nope' } },
        ],
      },
      (req) => {
        const results = toolMessages(req);
        expect(results.map((r) => r.ok)).toEqual([false, false, false, false]);
        return { content: `I could not: ${results.map((r) => r.error!.code).join(', ')}` };
      },
    ]);
    const t = await new AgentSession(ws, provider).send('Make a user entity.');
    expect(t.kind).toBe('answer');
    expect(t.toolErrors.map((e) => [e.name, e.error!.code])).toEqual([
      ['upsert_entity', 'E-INPUT'],
      ['no_such_tool', 'E-UNKNOWN-TOOL'],
      ['upsert_module', 'E-INPUT'],
      ['get_object', 'E-NOT-FOUND'],
    ]);
    expect(t.toolErrors[0]!.error!.message).toMatch(/module-nope does not exist/);
    expect(t.toolErrors[2]!.error!.message).toMatch(/not valid JSON/);
    expect(t.text).toBe('I could not: E-INPUT, E-UNKNOWN-TOOL, E-INPUT, E-NOT-FOUND');
    expect(ws.log).toEqual([]);
  });

  it('a provider failure ends the turn with a plain message; no provider says so', async () => {
    const ws = workingWorkspace();
    const t = await new AgentSession(ws, new FakeProvider([])).send('Hello');
    expect(t).toMatchObject({ kind: 'error', text: expect.stringMatching(/no more replies/) });
    const none = await new AgentSession(ws, null).send('Hello');
    expect(none.kind).toBe('no-provider');
    expect(none.text).toMatch(/No AI provider is configured/);
    expect(none.text).toMatch(/no paid service is needed/);
  });

  it('ask mode offers only read tools; a write attempt is refused as an unknown tool', async () => {
    const names = toolsFor('ask').map((t) => t.name);
    expect(names).toContain('explain_rule');
    expect(names).toContain('ask_user');
    for (const w of ['upsert_rule', 'create_draft', 'apply_changes', 'remove_object']) expect(names).not.toContain(w);
    const { ws } = approvedWorkspace(await shopFiles());
    const provider = new FakeProvider([{ toolCalls: [{ name: 'remove_object', arguments: { id: 'rule-user-active' } }] }, { content: 'ok' }]);
    const t = await new AgentSession(ws, provider, { mode: 'ask' }).send('Delete the rule.');
    expect(t.toolErrors.map((e) => e.error!.code)).toEqual(['E-UNKNOWN-TOOL']);
    expect(provider.requests[0]!.tools.map((x) => x.name)).toEqual(names);
  });

  it('every tool has a JSON Schema for the provider', () => {
    for (const t of toolsFor('build')) expect(t.description.length).toBeGreaterThan(10);
    const provider = new FakeProvider([{ content: 'hi' }]);
    return new AgentSession(workingWorkspace(), provider).send('hi').then(() => {
      for (const spec of provider.requests[0]!.tools) {
        expect(spec.parameters['type']).toBe('object');
        expect(spec.parameters['$schema']).toBeUndefined();
      }
      const outline = provider.requests[0]!.tools.find((x) => x.name === 'create_process')!.parameters as { properties: Record<string, unknown> };
      expect(Object.keys(outline.properties)).toEqual(expect.arrayContaining(['module', 'name', 'outline', 'calls']));
    });
  });
});
