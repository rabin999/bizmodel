// LIVE smoke test against a real OpenAI-compatible provider (a local Ollama or LM Studio is
// enough). Skipped unless LIVE=1 and BIZMODEL_PROVIDER_URL + BIZMODEL_MODEL (or OPENAI_*) are set.
// It asserts the model, not the text: the change must go through the command layer and validate.
import { describe, expect, it } from 'vitest';
import { AgentSession, OpenAICompatibleProvider, settingsFromEnv } from '../src/index.js';
import { approvedWorkspace, shopFiles, workingWorkspace } from './helpers.js';

const settings = settingsFromEnv(process.env);
const live = process.env['LIVE'] === '1' && settings !== null;

describe.skipIf(!live)('live provider', () => {
  it('creates a module and an entity through the commands', { timeout: 1_800_000 }, async () => {
    const ws = workingWorkspace();
    const s = new AgentSession(ws, new OpenAICompatibleProvider(settings!, { timeoutMs: 600_000 }), { maxRounds: 8 });
    const t = await s.send('Create a module with id module-auth named "Authentication & Users", and in it an entity with id entity-user named User, businessId userId, with fields userId (text, required, unique) and email (text, required, unique). Use the tools; do not ask questions.');
    expect(['answer', 'limit'], t.text).toContain(t.kind);
    const model = await ws.model();
    expect(model.catalog.modules.has('module-auth')).toBe(true);
    expect(model.catalog.entities.get('entity-user')?.fields.find((f) => f.key === 'email')?.unique).toBe(true);
  });

  it('answers a question about the shop citing real ids', { timeout: 300_000 }, async () => {
    const { ws } = approvedWorkspace(await shopFiles());
    const t = await new AgentSession(ws, new OpenAICompatibleProvider(settings!), { mode: 'ask' }).send('Why can stock never go negative? Cite the rule id.');
    expect(t.kind).toBe('answer');
    expect(t.citations.map((c) => c.id)).toContain('rule-stock-never-negative');
  });
});
