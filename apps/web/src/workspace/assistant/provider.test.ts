// @vitest-environment jsdom
// The OpenAI-compatible chat call and the locally stored provider settings.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chat, chatUrl, ChatError, clearSettings, isConfigured, loadSettings, PROVIDER_KEY, saveSettings } from './provider';

const SETTINGS = { baseUrl: 'http://localhost:11434/v1/', model: 'llama3', apiKey: '' };

afterEach(() => localStorage.clear());

describe('assistant provider', () => {
  it('builds the chat completions URL from any base URL', () => {
    expect(chatUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/chat/completions');
    expect(chatUrl(' http://localhost:1234/v1// ')).toBe('http://localhost:1234/v1/chat/completions');
  });

  it('keeps the settings only in this browser, and reads bad data as none', () => {
    expect(loadSettings()).toBeNull();
    expect(saveSettings({ ...SETTINGS, apiKey: 'sk-test' })).toBe(true);
    expect(loadSettings()).toEqual({ ...SETTINGS, apiKey: 'sk-test' });
    localStorage.setItem(PROVIDER_KEY, '{oops');
    expect(loadSettings()).toBeNull();
    localStorage.setItem(PROVIDER_KEY, JSON.stringify({ baseUrl: 1 }));
    expect(loadSettings()).toBeNull();
    clearSettings();
    expect(localStorage.getItem(PROVIDER_KEY)).toBeNull();
    expect(isConfigured(null)).toBe(false);
    expect(isConfigured({ baseUrl: 'x', model: ' ', apiKey: '' })).toBe(false);
  });

  it('posts the messages and returns the reply; the key goes as a bearer token only when set', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Hello' } }] }), { status: 200 }));
    expect(await chat(SETTINGS, [{ role: 'user', content: 'Hi' }], { fetch })).toBe('Hello');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    expect(JSON.parse(init.body as string)).toEqual({ model: 'llama3', messages: [{ role: 'user', content: 'Hi' }] });
    expect((init.headers as Record<string, string>)['Authorization']).toBeUndefined();
    await chat({ ...SETTINGS, apiKey: 'sk-1' }, [], { fetch });
    expect(((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].headers as Record<string, string>)['Authorization']).toBe('Bearer sk-1');
  });

  it('fails with the provider\'s own message', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 }));
    await expect(chat(SETTINGS, [], { fetch })).rejects.toMatchObject({ message: 'Invalid API key', status: 401 });
    const down = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(chat(SETTINGS, [], { fetch: down })).rejects.toBeInstanceOf(ChatError);
    const odd = vi.fn(async () => new Response('{"choices":[]}', { status: 200 }));
    await expect(chat(SETTINGS, [], { fetch: odd })).rejects.toBeInstanceOf(ChatError);
  });
});
