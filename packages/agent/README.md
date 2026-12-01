# @bizmodel/agent

The conversational business agent (EXT-01) and model Q&A (EXT-14), ADR-0008. The agent proposes;
the deterministic engine runs and validates. Approved versions are never changed.

| Import | Use | `node:*` |
|---|---|---|
| `@bizmodel/agent` | `AgentWorkspace`, `MemoryDraftStore`, `runCommand`, `AgentSession`, `OpenAICompatibleProvider`, `FakeProvider`, read tools, `explanationText` | never |
| `@bizmodel/agent/node` | `openProjectWorkspace(dir, { target })`, `FolderStore`, `RepositoryStore`, the CLI `main` | yes |

```ts
import { AgentSession, AgentWorkspace, emptyProject, OpenAICompatibleProvider } from '@bizmodel/agent';
const ws = new AgentWorkspace({ ref: 'working', kind: 'working', files: emptyProject('Shop') });
const session = new AgentSession(ws, new OpenAICompatibleProvider({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3:8b', apiKey: '' }));
const turn = await session.send('Model user registration with a verification email.');
// turn.kind: answer | question | limit | error | no-provider; turn.changes: change sets; turn.citations
```

## Command line

```
bizmodel ask <project> "<question>" [--target <ref>] [--provider-url <url>] [--model <name>] [--json]
bizmodel chat <project> [--target <ref>] [--provider-url <url>] [--model <name>] [--max-rounds <n>] [--yes]
```

Provider: `--provider-url` / `BIZMODEL_PROVIDER_URL` (or `OPENAI_BASE_URL`), `--model` /
`BIZMODEL_MODEL` (or `OPENAI_MODEL`); the key only from `BIZMODEL_API_KEY` (or `OPENAI_API_KEY`).
Without a provider, `ask` prints what the model holds and says no provider is set; `chat` stops.
With approved versions, `chat` works in a new draft and asks `[y/N]` before applying each
explained change set.

## Demo

`npx tsx packages/agent/scripts/poc-demo.ts [out-dir]` (after `npm run build`) plays the scripted
POC conversation (`test/fixtures/poc-conversation.ts`) and prints the transcript and the result.

Local models: the build tools' schemas are about 12k tokens (the outline and edit-operation
schemas are large). Ollama loads models with a 4096-token context by default, which silently cuts
the request: start it with `OLLAMA_CONTEXT_LENGTH=32768` (or use a model with a larger default)
for `chat`. `ask` needs far less (about 2k tokens of tools).

Tests: `npx vitest run packages/agent`; `LIVE=1 BIZMODEL_PROVIDER_URL=… BIZMODEL_MODEL=…` also
runs the live smoke test.
