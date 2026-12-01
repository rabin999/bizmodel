// @vitest-environment jsdom
// The assistant panel with the REAL agent (`@bizmodel/agent`: command layer, workspace, session)
// on the POC shop; the LLM is the scripted FakeProvider, or an OpenAI-compatible provider whose
// fetch is stubbed (to see the wire format, the selection and the errors).
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { readProjectFiles } from '@bizmodel/exec/node';
import { AgentWorkspace, FakeProvider, MemoryDraftStore, type Explanation, type Files } from '@bizmodel/agent';
import { en as T } from '../../strings.en';
import { button, click, mount, settle, submit, type, type Mounted } from '../testing/dom';
import { POC } from '../review/testing';
import { W } from '../words';
import { AssistantPanel, type AssistantContext } from './AssistantPanel';
import { PROVIDER_KEY } from './provider';

vi.setConfig({ testTimeout: 60_000 });

let shop: Files;
beforeAll(async () => { shop = await readProjectFiles(join(POC, 'shop')); });
let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; localStorage.clear(); });

const NONE: AssistantContext = { selection: {}, label: null, objectId: null };

async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for the UI');
    await settle(30);
  }
}

async function send(host: HTMLElement, text: string): Promise<void> {
  const before = host.querySelectorAll('.ws-entry[data-kind="turn"]').length;
  await type(host.querySelector('.ws-composer textarea'), text);
  await submit(host.querySelector('.ws-composer'));
  await until(() => host.querySelectorAll('.ws-entry[data-kind="turn"]').length > before);
}

function panel(ws: AgentWorkspace, extra: Partial<Parameters<typeof AssistantPanel>[0]> = {}): React.JSX.Element {
  return <AssistantPanel ws={ws} targetLabel="Main model" context={NONE} onClose={() => {}} onChanged={() => {}} confirm={async () => false} onNavigate={() => {}} {...extra} />;
}

describe('assistant panel (real agent)', () => {
  it('without a provider it says so plainly, sends nothing, and still answers from the model with labels', async () => {
    const fetch = vi.fn();
    const ws = new AgentWorkspace({ ref: 'main', kind: 'working', files: shop });
    m = await mount(panel(ws, { fetchImpl: fetch }));
    expect(m.host.textContent).toContain(T.ws.assistant.noProviderTitle);
    expect(m.host.textContent).toContain(W.assistant.noProvider);
    await send(m.host, 'stock negative');
    expect(fetch).not.toHaveBeenCalled();
    expect(m.host.textContent).toContain(W.assistant.asking);
    expect(m.host.textContent).toContain('rule-stock-never-negative');
    const chip = m.host.querySelector('.ws-citation[title="rule-stock-never-negative"]');
    expect(chip?.getAttribute('data-label')).toBe('draft');
  });

  it('shows change sets as cards, asks with options, cites with labels, and opens a cited object', async () => {
    const files = { ...shop };
    const store = new MemoryDraftStore({ working: files });
    const ws = new AgentWorkspace({ ref: 'working', kind: 'working', files, store });
    const provider = new FakeProvider([
      { toolCalls: [{ name: 'upsert_rule', arguments: { id: 'rule-gift-wrap', module: 'module-product', name: 'Gift wrap allowed', kind: 'condition', expression: 'case.giftWrap == true', explanation: 'The customer asked for gift wrap.' } }] },
      { toolCalls: [{ name: 'ask_user', arguments: { question: 'Should gift wrap cost extra?', missing: ['the price of gift wrap'], options: ['yes, 2.50', 'no, free'] } }] },
      { content: 'Recorded. [rule-gift-wrap] decides it; [rule-stock-never-negative] is unchanged. [rule-made-up] does not exist.' },
    ]);
    const onNavigate = vi.fn();
    const onChanged = vi.fn();
    m = await mount(panel(ws, { provider, onNavigate, onChanged, context: { selection: { module: 'module-product' }, label: 'Product management', objectId: null } }));
    await send(m.host, 'Customers may ask for gift wrap.');
    const card = m.host.querySelector('.ws-change-card');
    expect(card?.getAttribute('data-state')).toBe('applied');
    expect(card?.textContent).toContain('upsert_rule');
    expect(store.working?.['catalog/rule/rule-gift-wrap.json']).toContain('Gift wrap allowed');
    expect(onChanged).toHaveBeenCalled();
    // The selection went to the agent with the request.
    expect(JSON.stringify(provider.requests[0]!.messages[0])).toContain('module-product');
    // The question, its missing pieces and its options; an option is sent as the answer.
    expect(m.host.querySelector('.ws-question')?.textContent).toContain('the price of gift wrap');
    await click(button(m.host, 'no, free'));
    await until(() => m!.host.querySelectorAll('.ws-citation').length > 0);
    expect(provider.requests.at(-1)!.messages.some((x) => x.role === 'user' && x.content === 'no, free')).toBe(true);
    const chips = [...m.host.querySelectorAll('.ws-citation')];
    expect(chips.map((c) => [c.getAttribute('title'), c.getAttribute('data-label')])).toEqual([['rule-gift-wrap', 'draft'], ['rule-stock-never-negative', 'draft']]);
    expect(m.host.textContent).toContain(`${W.assistant.notInModel}: rule-made-up`);
    await click(chips[0]);
    expect(onNavigate).toHaveBeenCalledWith('rule-gift-wrap');
  });

  it('on an approved version a write is refused (E-IMMUTABLE) and shown; in the draft, apply waits for the explanation dialog', async () => {
    const store = new MemoryDraftStore({ versions: { v1: shop } });
    const ws = new AgentWorkspace({ ref: 'main', kind: 'readonly', files: shop, baseline: { ref: 'v1', files: shop }, store, readonlyReason: 'it is approved' });
    const provider = new FakeProvider([
      { toolCalls: [{ name: 'upsert_rule', arguments: { id: 'rule-stock-never-negative', rationale: 'Policy' } }] },
      { toolCalls: [{ name: 'create_draft', arguments: { title: 'Explain stock' } }] },
      { toolCalls: [{ name: 'upsert_rule', arguments: { id: 'rule-stock-never-negative', rationale: 'Owner policy: never sell what is not there.' } }] },
      { toolCalls: [{ name: 'explain_changes', arguments: {} }] },
      { toolCalls: [{ name: 'apply_changes', arguments: {} }] },
      { content: 'Applied to the draft.' },
    ]);
    const seen: Explanation[] = [];
    const confirm = vi.fn(async (e: Explanation) => { seen.push(e); return true; });
    m = await mount(panel(ws, { provider, confirm }));
    await send(m.host, 'Record why stock can never be negative.');
    expect(m.host.querySelector('.ws-tool-error')?.textContent).toContain('E-IMMUTABLE');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(seen[0]!.against).toBe('v1');
    expect(seen[0]!.changes.map((c) => c.id)).toEqual(['rule-stock-never-negative']);
    expect(ws.kind).toBe('draft');
    expect(store.drafts.get(ws.ref)?.['catalog/rule/rule-stock-never-negative.json']).toContain('Owner policy');
    // The approved version is untouched.
    expect(store.versions.get('v1')).toBe(shop);
  });

  it('a provider error is shown instead of an answer, with the key kept out of it', async () => {
    localStorage.setItem(PROVIDER_KEY, JSON.stringify({ baseUrl: 'https://api.example.com/v1', model: 'gpt', apiKey: 'sk-secret-123' }));
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Incorrect API key sk-secret-123' } }), { status: 401 }));
    const ws = new AgentWorkspace({ ref: 'main', kind: 'working', files: shop });
    m = await mount(panel(ws, { fetchImpl: fetch }));
    await send(m.host, 'Hi');
    const alert = m.host.querySelector('.ws-turn [role="alert"]')?.textContent ?? '';
    expect(alert).toContain('HTTP 401');
    expect(alert).not.toContain('sk-secret-123');
    const body = JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string) as { tools: unknown[]; messages: { role: string }[] };
    expect(body.tools.length).toBeGreaterThan(10);
    expect(body.messages[0]!.role).toBe('system');
  });

  it('sets up a provider from a preset (stored only in this browser) and removes it', async () => {
    const ws = new AgentWorkspace({ ref: 'main', kind: 'working', files: shop });
    m = await mount(panel(ws));
    await click(button(m.host, T.ws.assistant.setUp));
    await click(button(m.host, T.ws.assistant.presetNames.ollama));
    const inputs = m.host.querySelectorAll('.ws-provider input');
    await type(inputs[1], 'qwen3:8b');
    await submit(m.host.querySelector('.ws-provider'));
    expect(JSON.parse(localStorage.getItem(PROVIDER_KEY)!)).toEqual({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:8b', apiKey: '' });
    expect(m.host.querySelector('.ws-assistant-meta')?.textContent).toContain('localhost:11434 · qwen3:8b');
    await click(button(m.host, T.ws.assistant.settings));
    await click(button(m.host, T.ws.assistant.remove));
    expect(localStorage.getItem(PROVIDER_KEY)).toBeNull();
    expect(m.host.textContent).toContain(T.ws.assistant.noProviderTitle);
  });
});
