/**
 * The agent loop: one person's message → up to `maxRounds` rounds of (provider reply → tool calls
 * → tool results) → an answer, a question for the person, or a stop at the round limit. Tool
 * errors go back to the model as data and are reported in the turn result; provider errors end
 * the turn with a plain message (the key is never in it). The loop itself never runs business
 * logic and never writes files: the tools do, through the command layer and the workspace.
 */
import { AgentError } from './errors.js';
import { catalogIndex, readManifest } from './files.js';
import { systemPrompt } from './prompt.js';
import type { ChatMessage, ChatProvider } from './provider.js';
import { explainRule, searchModel, type Selection } from './read.js';
import { ASK_USER, runTool, toolsFor, toolSpec, type Tool } from './tools.js';
import type { AgentWorkspace, ChangeSet, Explanation, ObjectLabel } from './workspace.js';

export interface SessionOptions {
  /** `build`: every tool; `ask`: Q&A, read tools only. Default `build`. */
  readonly mode?: 'build' | 'ask';
  /** Most provider round trips per turn (default 12 in build mode, 6 in ask mode). */
  readonly maxRounds?: number;
  /** Asks the person to confirm an explained change set. Without it, apply_changes is refused. */
  readonly confirm?: (e: Explanation) => Promise<boolean>;
  /** The module or process the person is looking at. */
  readonly selection?: Selection;
  /** Progress events (tool names and outcomes; never arguments' secrets, never the key). */
  readonly onEvent?: (e: AgentEvent) => void;
  readonly signal?: AbortSignal;
}

export type AgentEvent =
  | { readonly type: 'round'; readonly round: number }
  | {
      readonly type: 'tool';
      readonly name: string;
      readonly ok: boolean;
      readonly code?: string;
      /** The refusal, when the tool failed (so a terminal can print it as it happens). */
      readonly message?: string;
      /** The change set the tool made, if any. */
      readonly change?: ChangeSet;
    }
  | { readonly type: 'done'; readonly kind: TurnResult['kind']; readonly rounds: number };

export interface ToolCallRecord {
  readonly round: number;
  readonly name: string;
  readonly input: unknown;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { readonly code: string; readonly message: string };
}

export interface Citation {
  readonly id: string;
  readonly name: string;
  readonly label: ObjectLabel;
}

export interface TurnResult {
  /** `answer`: a reply; `question`: the agent asks the person; `limit`: stopped at maxRounds; `error`: the provider failed; `no-provider`: none configured. */
  readonly kind: 'answer' | 'question' | 'limit' | 'error' | 'no-provider';
  readonly text: string;
  readonly question?: { readonly question: string; readonly missing: readonly string[]; readonly options: readonly string[] };
  /** Change sets made in this turn (applied or staged). */
  readonly changes: readonly ChangeSet[];
  readonly toolCalls: readonly ToolCallRecord[];
  readonly toolErrors: readonly ToolCallRecord[];
  /** Model ids the reply names, with their labels. */
  readonly citations: readonly Citation[];
  /** Id-like names in the reply that are not in the model. */
  readonly unknownIds: readonly string[];
  readonly rounds: number;
}

const MAX_RESULT = 16_000;

function resultText(value: unknown): string {
  const text = JSON.stringify(value) ?? 'null';
  return text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}… (truncated; ask for a smaller slice)` : text;
}

const ID_LIKE = /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g;
const TYPE_PREFIX = /^(module|entity|state-machine|rule|process-binding|process|scenario|assumption|decision)-/;
const TYPE_NAMES = new Set(['state-machine', 'process-binding']);

/** Ids named in `text` that are model objects (with labels), and id-like names that are not. */
export function citationsOf(ws: AgentWorkspace, text: string): { citations: Citation[]; unknownIds: string[] } {
  const files = ws.view();
  const known = new Map<string, string>();
  for (const [id, path] of catalogIndex(files)) {
    try {
      known.set(id, String((JSON.parse(files[path]!) as { name?: unknown }).name ?? id));
    } catch {
      known.set(id, id);
    }
  }
  for (const p of readManifest(files).processes) known.set(p.id, p.name);
  const citations: Citation[] = [];
  const unknownIds: string[] = [];
  for (const m of new Set(text.match(ID_LIKE) ?? [])) {
    if (known.has(m)) citations.push({ id: m, name: known.get(m)!, label: ws.label(m).label });
    else if (TYPE_PREFIX.test(m) && !TYPE_NAMES.has(m)) unknownIds.push(m);
  }
  return { citations, unknownIds };
}

export class AgentSession {
  readonly ws: AgentWorkspace;
  readonly provider: ChatProvider | null;
  readonly mode: 'build' | 'ask';
  readonly maxRounds: number;
  /** The conversation so far (the system prompt is rebuilt each turn from the current model). */
  readonly messages: ChatMessage[] = [];
  private readonly options: SessionOptions;
  private readonly tools: Tool[];

  constructor(ws: AgentWorkspace, provider: ChatProvider | null, options: SessionOptions = {}) {
    this.ws = ws;
    this.provider = provider;
    this.options = options;
    this.mode = options.mode ?? 'build';
    this.maxRounds = Math.max(1, Math.min(options.maxRounds ?? (this.mode === 'build' ? 12 : 6), 50));
    this.tools = toolsFor(this.mode);
  }

  private emit(e: AgentEvent): void {
    try {
      this.options.onEvent?.(e);
    } catch {
      /* a listener's failure is not the turn's */
    }
  }

  async send(text: string): Promise<TurnResult> {
    const changes: ChangeSet[] = [];
    const toolCalls: ToolCallRecord[] = [];
    const finish = (kind: TurnResult['kind'], reply: string, rounds: number, question?: TurnResult['question']): TurnResult => {
      const { citations, unknownIds } = citationsOf(this.ws, reply);
      this.emit({ type: 'done', kind, rounds });
      return { kind, text: reply, ...(question === undefined ? {} : { question }), changes, toolCalls, toolErrors: toolCalls.filter((t) => !t.ok), citations, unknownIds, rounds };
    };
    if (this.provider === null) {
      const offline = this.mode === 'ask' ? await offlineAnswer(this.ws, text) : '';
      return finish('no-provider', `No AI provider is configured, so the assistant cannot ${this.mode === 'ask' ? 'answer in its own words' : 'change the model'}. Set a provider URL and model (an OpenAI-compatible endpoint such as a local Ollama or LM Studio works; no paid service is needed). Everything else works without one.${offline === '' ? '' : `\n\n${offline}`}`, 0);
    }
    this.ws.request = text;
    this.messages.push({ role: 'user', content: text });
    const specs = this.tools.map(toolSpec);
    for (let round = 1; round <= this.maxRounds; round++) {
      this.emit({ type: 'round', round });
      const system = await systemPrompt(this.ws, this.mode, this.options.selection);
      let reply;
      try {
        reply = await this.provider.complete({ messages: [{ role: 'system', content: system }, ...this.messages], tools: specs }, this.options.signal === undefined ? {} : { signal: this.options.signal });
      } catch (e) {
        const message = e instanceof AgentError ? e.message : `the provider failed: ${(e as Error).message}`;
        return finish('error', message, round);
      }
      this.messages.push({
        role: 'assistant',
        content: reply.content,
        ...(reply.toolCalls.length === 0 ? {} : { tool_calls: reply.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments } })) }),
      });
      if (reply.toolCalls.length === 0) return finish('answer', reply.content ?? '', round);
      let asked: TurnResult['question'] | undefined;
      for (const call of reply.toolCalls) {
        let input: unknown;
        let record: ToolCallRecord;
        try {
          try {
            input = call.arguments.trim() === '' ? {} : JSON.parse(call.arguments);
          } catch {
            throw new AgentError('E-INPUT', `the arguments of ${call.name} are not valid JSON`);
          }
          const result = await runTool(this.tools, { ws: this.ws, confirm: this.options.confirm }, call.name, input);
          record = { round, name: call.name, input, ok: true, result };
          if (call.name === ASK_USER) {
            const i = input as { question: string; missing?: string[]; options?: string[] };
            asked = { question: i.question, missing: i.missing ?? [], options: i.options ?? [] };
          }
          if (isChangeSet(result)) changes.push(result);
        } catch (e) {
          const error = e instanceof AgentError ? { code: e.code, message: e.message } : { code: 'E-TOOL', message: (e as Error).message ?? String(e) };
          record = { round, name: call.name, input, ok: false, error };
        }
        toolCalls.push(record);
        this.emit({
          type: 'tool',
          name: call.name,
          ok: record.ok,
          ...(record.error === undefined ? {} : { code: record.error.code, message: record.error.message }),
          ...(record.ok && isChangeSet(record.result) ? { change: record.result } : {}),
        });
        this.messages.push({ role: 'tool', tool_call_id: call.id, content: resultText(record.ok ? { ok: true, result: record.result } : { ok: false, error: record.error }) });
      }
      if (asked !== undefined) return finish('question', reply.content !== null && reply.content.trim() !== '' ? reply.content : asked.question, round, asked);
    }
    return finish('limit', `I stopped after ${this.maxRounds} rounds of tool calls without finishing. What was done so far is in the change sets; ask me to continue, or narrow the request.`, this.maxRounds);
  }
}

function isChangeSet(v: unknown): v is ChangeSet {
  return v !== null && typeof v === 'object' && 'command' in v && 'files' in v && 'validation' in v;
}

/** Without a provider: what the model itself says about the question (search hits, rule reasons), labelled. */
export async function offlineAnswer(ws: AgentWorkspace, question: string): Promise<string> {
  const hits = await searchModel(ws, question, 8);
  if (hits.length === 0) return 'The model has nothing that matches these words.';
  const lines = ['What the model says (matching objects, with how firm each is):'];
  for (const h of hits) {
    lines.push(`- [${h.id}] ${h.name} (${h.type}, ${h.label}): ${h.match}`);
    if (h.type === 'rule') {
      const r = (await explainRule(ws, h.id)) as { why: string | null };
      lines.push(`  why: ${r.why ?? 'the model records no rationale'}`);
    }
  }
  return lines.join('\n');
}
