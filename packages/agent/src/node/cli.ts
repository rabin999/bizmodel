/**
 * `bizmodel ask <project> "<question>"` and `bizmodel chat <project>` (stdin, one message per
 * line). The provider comes from `--provider-url` / `--model` or the environment
 * (`BIZMODEL_PROVIDER_URL`, `BIZMODEL_MODEL`, `BIZMODEL_API_KEY`; or `OPENAI_BASE_URL`,
 * `OPENAI_MODEL`, `OPENAI_API_KEY`). The key is read only from the environment and never printed.
 * Without a provider, `ask` says so and prints what the model itself says; `chat` says so and stops.
 */
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { AgentError } from '../errors.js';
import { explanationText, toolLine, turnText } from '../format.js';
import { OpenAICompatibleProvider, settingsFromEnv, type ChatProvider } from '../provider.js';
import { AgentSession, type AgentEvent } from '../session.js';
import type { Explanation } from '../workspace.js';
import { openProjectWorkspace } from './store.js';

export const USAGE = `usage:
  bizmodel ask <project> "<question>" [--target <ref>] [--provider-url <url>] [--model <name>] [--max-rounds <n>] [--json]
  bizmodel chat <project> [--target <ref>] [--provider-url <url>] [--model <name>] [--max-rounds <n>] [--yes]
The key, if the provider needs one, is read from BIZMODEL_API_KEY (or OPENAI_API_KEY) only.
<ref>: main (default), v<N>, latest or a draft id. chat reads one message per line from stdin; --yes confirms change sets without asking.`;

const VALUE = new Set(['--target', '--provider-url', '--model', '--max-rounds', '--user']);
const BOOL = new Set(['--json', '--yes']);

export interface CliDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** A provider to use instead of the configured one (tests). */
  readonly provider?: ChatProvider | null;
  readonly input?: AsyncIterable<string>;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
}

class UsageError extends Error {}

function parse(argv: readonly string[]): { positional: string[]; flags: Map<string, string>; bools: Set<string> } {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (VALUE.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new UsageError(`${a} needs a value`);
      flags.set(a, v);
    } else if (BOOL.has(a)) bools.add(a);
    else if (a === '--api-key') throw new UsageError('the key is not taken as a flag (it would stay in the shell history); set BIZMODEL_API_KEY');
    else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
    else positional.push(a);
  }
  return { positional, flags, bools };
}

async function* stdinLines(): AsyncIterable<string> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  for await (const line of rl) yield line;
}

export async function main(argv: readonly string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
  try {
    const [command, ...rest] = argv;
    if (command !== 'ask' && command !== 'chat') throw new UsageError('unknown command');
    const p = parse(rest);
    const project = p.positional[0];
    if (project === undefined) throw new UsageError('name the project folder');
    if (command === 'ask' && p.positional.length !== 2) throw new UsageError('ask takes the project and one question (quote it)');
    if (command === 'chat' && p.positional.length !== 1) throw new UsageError('chat takes the project only; messages come from stdin');
    const maxRounds = p.flags.has('--max-rounds') ? Number(p.flags.get('--max-rounds')) : undefined;
    if (maxRounds !== undefined && (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 50)) throw new UsageError('--max-rounds is a whole number from 1 to 50');
    let provider: ChatProvider | null;
    if (deps.provider !== undefined) provider = deps.provider;
    else {
      const settings = settingsFromEnv(deps.env ?? process.env, { url: p.flags.get('--provider-url'), model: p.flags.get('--model') });
      provider = settings === null ? null : new OpenAICompatibleProvider(settings);
    }
    const ws = await openProjectWorkspace(resolve(project), { ...(p.flags.has('--target') ? { target: p.flags.get('--target')! } : {}), ...(p.flags.has('--user') ? { user: p.flags.get('--user')! } : {}) });

    if (command === 'ask') {
      const session = new AgentSession(ws, provider, { mode: 'ask', ...(maxRounds === undefined ? {} : { maxRounds }) });
      const turn = await session.send(p.positional[1]!);
      if (p.bools.has('--json')) out(JSON.stringify({ kind: turn.kind, text: turn.text, citations: turn.citations, unknownIds: turn.unknownIds, question: turn.question ?? null, toolErrors: turn.toolErrors.map((t) => ({ name: t.name, error: t.error })), rounds: turn.rounds }, null, 2));
      else for (const l of turnText(turn)) out(l);
      return turn.kind === 'answer' || turn.kind === 'question' || turn.kind === 'no-provider' ? 0 : 1;
    }

    if (provider === null) {
      err('bizmodel: no AI provider is configured: set BIZMODEL_PROVIDER_URL and BIZMODEL_MODEL (or pass --provider-url and --model); an OpenAI-compatible local server such as Ollama or LM Studio works, no paid service is needed.');
      return 1;
    }
    const input = (deps.input ?? stdinLines())[Symbol.asyncIterator]();
    const next = async (): Promise<string | undefined> => {
      const r = await input.next();
      return r.done === true ? undefined : r.value;
    };
    const confirm = async (e: Explanation): Promise<boolean> => {
      for (const l of explanationText(e)) out(l);
      if (p.bools.has('--yes')) {
        out('Apply these changes to the draft? yes (--yes)');
        return true;
      }
      out('Apply these changes to the draft? [y/N]');
      const answer = (await next())?.trim().toLowerCase();
      return answer === 'y' || answer === 'yes';
    };
    // Change and refusal lines are printed as each tool finishes, so they come before the
    // confirmation prompt of a later apply_changes, in the order they happened.
    const onEvent = (e: AgentEvent): void => {
      if (e.type !== 'tool') return;
      const line = toolLine(e.name, e.change, e.ok ? undefined : { code: e.code, message: e.message });
      if (line !== undefined) out(line);
    };
    const session = new AgentSession(ws, provider, { mode: 'build', confirm, onEvent, ...(maxRounds === undefined ? {} : { maxRounds }) });
    out(`Working on ${ws.ref} (${ws.kind}${ws.baseline === undefined ? '' : `, approved baseline ${ws.baseline.ref}`}) with ${provider.label}. One message per line; an empty line or end of input stops.`);
    for (;;) {
      const line = await next();
      if (line === undefined || line.trim() === '') break;
      const turn = await session.send(line);
      for (const l of turnText(turn, { streamed: true })) out(l);
      if (turn.kind === 'error') return 1;
    }
    if (ws.kind === 'draft') out(`Draft: ${ws.ref}${ws.status().staged > 0 ? ` (${ws.status().staged} staged file(s) not applied)` : ''}`);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      err(`bizmodel: ${e.message}\n${USAGE}`);
      return 2;
    }
    if (e instanceof AgentError) {
      err(`bizmodel: ${e.code}: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
