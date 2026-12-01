/**
 * The LLM provider interface: chat completions with tool calling, in the OpenAI-compatible wire
 * format (OpenAI, OpenRouter, Ollama, LM Studio, vLLM all speak it). The settings have the same
 * shape as the workspace assistant's (`apps/web/src/workspace/assistant/provider.ts`):
 * `{ baseUrl, model, apiKey }`. No provider is required: without one the agent says so and the
 * rest of the product works.
 *
 * The key is held in a private field, sent only as a bearer header to the configured URL, and
 * removed from every error message; `toJSON` and logs never show it.
 */
import { AgentError } from './errors.js';

export interface ProviderSettings {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  /** The raw JSON text of the arguments (as the provider sent it). */
  readonly arguments: string;
}

export type ChatMessage =
  | { readonly role: 'system' | 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string | null; readonly tool_calls?: readonly { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { readonly role: 'tool'; readonly tool_call_id: string; readonly content: string };

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  /** JSON Schema of the arguments. */
  readonly parameters: Record<string, unknown>;
}

export interface ChatRequest {
  readonly messages: readonly ChatMessage[];
  readonly tools: readonly ToolSpec[];
}

export interface ChatResponse {
  readonly content: string | null;
  readonly toolCalls: readonly ToolCall[];
}

export interface ChatProvider {
  /** For messages: host and model, never the key. */
  readonly label: string;
  complete(request: ChatRequest, options?: { signal?: AbortSignal }): Promise<ChatResponse>;
}

export function isConfigured(s: Partial<ProviderSettings> | null | undefined): s is ProviderSettings {
  return s !== null && s !== undefined && typeof s.baseUrl === 'string' && s.baseUrl.trim() !== '' && typeof s.model === 'string' && s.model.trim() !== '';
}

export function chatUrl(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}/chat/completions`;
}

/** Replaces every occurrence of `secret` (and its bearer form) in `text`. */
export function redact(text: string, secret: string): string {
  const s = secret.trim();
  if (s.length < 4) return text;
  return text.split(s).join('***');
}

export class OpenAICompatibleProvider implements ChatProvider {
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly #key: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(settings: ProviderSettings, options: { fetch?: typeof fetch; timeoutMs?: number } = {}) {
    if (!isConfigured(settings)) throw new AgentError('E-INPUT', 'a provider needs a base URL and a model');
    let host = settings.baseUrl.trim();
    try {
      host = new URL(host).host;
    } catch {
      throw new AgentError('E-INPUT', 'the provider base URL is not a URL');
    }
    this.baseUrl = settings.baseUrl.trim();
    this.model = settings.model.trim();
    this.#key = settings.apiKey.trim();
    // Bound: a browser refuses `fetch` called as a method of another object ("Illegal invocation").
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#timeoutMs = options.timeoutMs ?? 120_000;
    this.label = `${host} · ${this.model}`;
  }

  toJSON(): Record<string, string> {
    return { baseUrl: this.baseUrl, model: this.model, apiKey: this.#key === '' ? '' : '***' };
  }

  private fail(message: string, status?: number): never {
    throw new AgentError('E-PROVIDER', redact(`${this.label}: ${message}`, this.#key), status === undefined ? undefined : { status });
  }

  async complete(request: ChatRequest, options: { signal?: AbortSignal } = {}): Promise<ChatResponse> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.#key !== '') headers['Authorization'] = `Bearer ${this.#key}`;
    const body = {
      model: this.model,
      messages: request.messages,
      temperature: 0,
      ...(request.tools.length === 0
        ? {}
        : { tools: request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: 'auto' }),
    };
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
    let response: Response;
    try {
      response = await this.#fetch(chatUrl(this.baseUrl), { method: 'POST', headers, body: JSON.stringify(body), signal });
    } catch (error) {
      this.fail(`request failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (!response.ok) {
      const message = (json as { error?: { message?: string } } | null)?.error?.message ?? (text.slice(0, 300) || response.statusText);
      this.fail(`HTTP ${response.status}: ${message}`, response.status);
    }
    const message = (json as { choices?: { message?: { content?: unknown; tool_calls?: unknown } }[] } | null)?.choices?.[0]?.message;
    if (message === undefined || message === null) this.fail(`unexpected reply: ${text.slice(0, 200)}`);
    const calls = Array.isArray(message.tool_calls) ? (message.tool_calls as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[]) : [];
    const toolCalls: ToolCall[] = calls
      .filter((c) => typeof c.function?.name === 'string')
      .map((c, i) => ({
        id: typeof c.id === 'string' && c.id !== '' ? c.id : `call_${i}`,
        name: c.function!.name as string,
        arguments: typeof c.function!.arguments === 'string' ? (c.function!.arguments as string) : JSON.stringify(c.function!.arguments ?? {}),
      }));
    return { content: typeof message.content === 'string' ? message.content : null, toolCalls };
  }
}

/**
 * Provider settings from flags and the environment: `--provider-url` / `BIZMODEL_PROVIDER_URL`
 * (else `OPENAI_BASE_URL`), `--model` / `BIZMODEL_MODEL` (else `OPENAI_MODEL`), and the key only
 * from `BIZMODEL_API_KEY` (else `OPENAI_API_KEY`), never from a flag (it would stay in the shell
 * history). Returns null when no provider is configured.
 */
export function settingsFromEnv(env: Readonly<Record<string, string | undefined>>, flags: { url?: string | undefined; model?: string | undefined } = {}): ProviderSettings | null {
  const baseUrl = flags.url ?? env['BIZMODEL_PROVIDER_URL'] ?? env['OPENAI_BASE_URL'] ?? '';
  const model = flags.model ?? env['BIZMODEL_MODEL'] ?? env['OPENAI_MODEL'] ?? '';
  const apiKey = env['BIZMODEL_API_KEY'] ?? env['OPENAI_API_KEY'] ?? '';
  const s = { baseUrl, model, apiKey };
  return isConfigured(s) ? s : null;
}

export interface FakeReply {
  readonly content?: string | null;
  readonly toolCalls?: readonly { readonly name: string; readonly arguments: unknown; readonly id?: string }[];
}

export type FakeStep = FakeReply | ((request: ChatRequest) => FakeReply);

/**
 * A deterministic provider for tests and demos: it replays scripted replies (tool calls or text)
 * in order and records every request it was sent. Running out of script is an error.
 */
export class FakeProvider implements ChatProvider {
  readonly label = 'fake · scripted';
  readonly requests: ChatRequest[] = [];
  private readonly steps: FakeStep[];
  private n = 0;

  constructor(steps: readonly FakeStep[]) {
    this.steps = [...steps];
  }

  get remaining(): number {
    return this.steps.length;
  }

  /** Adds more scripted replies (e.g. for the next turn of a conversation). */
  push(...steps: FakeStep[]): void {
    this.steps.push(...steps);
  }

  async complete(request: ChatRequest): Promise<ChatResponse> {
    this.requests.push(structuredClone(request));
    const step = this.steps.shift();
    if (step === undefined) throw new AgentError('E-PROVIDER', 'fake provider: the script has no more replies');
    const reply = typeof step === 'function' ? step(request) : step;
    return {
      content: reply.content ?? null,
      toolCalls: (reply.toolCalls ?? []).map((c) => ({ id: c.id ?? `call_${++this.n}`, name: c.name, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments) })),
    };
  }
}
