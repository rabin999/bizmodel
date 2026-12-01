/**
 * The assistant's AI provider settings: any OpenAI-compatible chat endpoint (OpenAI, OpenRouter,
 * Ollama, LM Studio, vLLM…). The settings, the key included, are kept only in this browser's
 * `localStorage`; nothing is sent anywhere except to the provider the user typed, when they ask.
 * The assistant itself calls it through `@bizmodel/agent`'s `OpenAICompatibleProvider` (tools);
 * `chat` below is a plain completion kept for simple callers.
 */
export interface ProviderSettings {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export const PROVIDER_KEY = 'bizmodel.assistant.provider';

/** Well-known OpenAI-compatible base URLs, offered as one-click fills. */
export const PRESETS = [
  { id: 'openai', baseUrl: 'https://api.openai.com/v1' },
  { id: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'ollama', baseUrl: 'http://localhost:11434/v1' },
  { id: 'lmstudio', baseUrl: 'http://localhost:1234/v1' },
] as const;
export type PresetId = (typeof PRESETS)[number]['id'];

export function isConfigured(s: ProviderSettings | null): s is ProviderSettings {
  return s !== null && s.baseUrl.trim() !== '' && s.model.trim() !== '';
}

export function loadSettings(): ProviderSettings | null {
  try {
    const raw = localStorage.getItem(PROVIDER_KEY);
    if (raw === null) return null;
    const v = JSON.parse(raw) as Partial<ProviderSettings>;
    if (typeof v.baseUrl !== 'string' || typeof v.model !== 'string') return null;
    return { baseUrl: v.baseUrl, model: v.model, apiKey: typeof v.apiKey === 'string' ? v.apiKey : '' };
  } catch {
    return null;
  }
}

/** `false` when the browser refuses to store it (private mode); the settings then last this visit only. */
export function saveSettings(s: ProviderSettings): boolean {
  try { localStorage.setItem(PROVIDER_KEY, JSON.stringify(s)); return true; } catch { return false; }
}

export function clearSettings(): void {
  try { localStorage.removeItem(PROVIDER_KEY); } catch { /* nothing stored */ }
}

export function chatUrl(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}/chat/completions`;
}

export class ChatError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ChatError';
  }
}

/** One chat completion. Throws `ChatError` with the provider's own message when it fails. */
export async function chat(
  settings: ProviderSettings,
  messages: readonly ChatMessage[],
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<string> {
  const doFetch = options.fetch ?? fetch;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.apiKey.trim() !== '') headers['Authorization'] = `Bearer ${settings.apiKey.trim()}`;
  let response: Response;
  try {
    response = await doFetch(chatUrl(settings.baseUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: settings.model.trim(), messages }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    throw new ChatError(error instanceof Error ? error.message : String(error));
  }
  const text = await response.text();
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  if (!response.ok) {
    const message = (body as { error?: { message?: string } } | null)?.error?.message ?? (text.slice(0, 300) || response.statusText);
    throw new ChatError(message, response.status);
  }
  const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new ChatError(text.slice(0, 300));
  return content;
}
