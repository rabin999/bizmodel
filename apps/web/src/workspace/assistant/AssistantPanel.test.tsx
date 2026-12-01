// @vitest-environment jsdom
// The assistant panel: honest without a provider, the settings form, and a plain chat call.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en as T } from '../../strings.en';
import { button, click, mount, settle, submit, type, type Mounted } from '../testing/dom';
import { AssistantPanel } from './AssistantPanel';
import { PROVIDER_KEY } from './provider';

let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; localStorage.clear(); });

describe('assistant panel', () => {
  it('without a provider it says so plainly and sends nothing', async () => {
    const fetch = vi.fn();
    m = await mount(<AssistantPanel context="ctx" onClose={() => {}} fetchImpl={fetch} />);
    expect(m.host.textContent).toContain(T.ws.assistant.noProviderTitle);
    expect(m.host.textContent).toContain(T.ws.assistant.label);
    expect(m.host.querySelector('textarea')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sets up a provider from a preset, stores it only locally, and chats with it', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'An order goes from the counter to the kitchen.' } }] })));
    m = await mount(<AssistantPanel context="The open project is Orders." onClose={() => {}} fetchImpl={fetch} />);
    await click(button(m.host, T.ws.assistant.setUp));
    await click(button(m.host, T.ws.assistant.presetNames.ollama));
    const inputs = m.host.querySelectorAll('.ws-provider input');
    expect((inputs[0] as HTMLInputElement).value).toBe('http://localhost:11434/v1');
    await type(inputs[1], 'llama3.2');
    await submit(m.host.querySelector('.ws-provider'));
    expect(JSON.parse(localStorage.getItem(PROVIDER_KEY)!)).toEqual({ baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', apiKey: '' });

    await type(m.host.querySelector('textarea'), 'How does an order flow?');
    await submit(m.host.querySelector('.ws-composer'));
    await settle(5);
    const body = JSON.parse(((fetch.mock.calls[0] as unknown as [string, RequestInit])[1]).body as string) as { messages: { role: string; content: string }[] };
    expect(body.messages[0]!.role).toBe('system');
    expect(body.messages[0]!.content).toContain('The open project is Orders.');
    expect(body.messages[1]).toEqual({ role: 'user', content: 'How does an order flow?' });
    expect([...m.host.querySelectorAll('.ws-message')].map((e) => e.getAttribute('data-role'))).toEqual(['user', 'assistant']);
    expect(m.host.textContent).toContain('An order goes from the counter to the kitchen.');
  });

  it('shows the provider\'s error instead of an answer', async () => {
    localStorage.setItem(PROVIDER_KEY, JSON.stringify({ baseUrl: 'https://api.openai.com/v1', model: 'gpt', apiKey: 'bad' }));
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Incorrect API key' } }), { status: 401 }));
    m = await mount(<AssistantPanel context="" onClose={() => {}} fetchImpl={fetch} />);
    await type(m.host.querySelector('textarea'), 'Hi');
    await submit(m.host.querySelector('.ws-composer'));
    await settle(5);
    expect(m.host.querySelector('[role="alert"]')?.textContent).toBe(T.ws.assistant.failed('Incorrect API key'));
  });

  it('removes the provider settings', async () => {
    localStorage.setItem(PROVIDER_KEY, JSON.stringify({ baseUrl: 'http://x/v1', model: 'm', apiKey: 'k' }));
    m = await mount(<AssistantPanel context="" onClose={() => {}} />);
    await click(button(m.host, T.ws.assistant.settings));
    await click(button(m.host, T.ws.assistant.remove));
    expect(localStorage.getItem(PROVIDER_KEY)).toBeNull();
    expect(m.host.textContent).toContain(T.ws.assistant.noProviderTitle);
  });
});
