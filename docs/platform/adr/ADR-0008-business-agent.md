# ADR-0008 — The conversational business agent

Status: accepted (Phase 3 items 1–2, 1 Dec 2026). Implements the core of EXT-01 (conversational
agent) and EXT-14 (model Q&A and onboarding). UI wiring is deferred.

**Context.** A person describes requirements in words; the product must turn them into an
executable model (modules, entities, state machines, rules, processes, bindings, scenarios)
without the AI ever running business logic, without paid services being required, and without
any path that changes an approved version. Questions about the model must be answered from the
model, citing object ids, and saying how firm each fact is.

**Decision.**

1. **One package, `packages/agent` (`@bizmodel/agent`)**, browser-safe core plus a Node-only
   entry (`@bizmodel/agent/node`: project-folder store and the `ask` / `chat` CLI). It depends on
   `model`, `exec`, `collab` and the engine's outline/edit modules; nothing depends on it except at
   run time (`bizmodel ask|chat` loads it dynamically from the collab CLI, so there is no build
   cycle).
2. **One command layer** (`commands.ts`): thirteen typed commands (zod; `set_activity_marker` and `set_event_trigger` added with ADR-0010) — `upsert_module`,
   `upsert_entity`, `upsert_state_machine`, `upsert_rule`, `create_process` (outline → BPMN with
   the upstream `outlineToBpmn`, call activities set with `editBpmn setCalledProcess`, manifest
   entry and an empty binding), `edit_process` (upstream edit operations), `set_activity_marker`
   (loop / sequential / parallel marker), `set_event_trigger` (message start, end or throw event),
   `bind_process`
   (actions, gateway flow conditions, call contracts), `upsert_scenario`, `record_assumption`,
   `record_decision`, `remove_object`. Each validates its input against the current model (ids
   exist and have the right kind, expressions parse in the sandboxed language with known names and
   functions only, outlines build, edit operations apply), writes through the model's schemas,
   bumps `revision`, records `provenance` (`{ by: 'assistant', request }`), and returns a
   **change set**: files touched, objects, and the structural validation issues the change
   introduced or fixed. A written scenario is checked by `checkScenario` in the same change set.
   The same commands are the intended write path for the UI and MCP.
3. **The workspace decides where a change goes** (`workspace.ts`). `working` (no approved version
   yet): applied at once. `readonly` (an approved version, or the main model once versions exist):
   every command is refused with `E-IMMUTABLE`; `create_draft` opens a draft from the approved
   baseline. `draft`: commands are **staged**; `explain_changes` computes the diff, impact and
   regression against the approved version with collab's `diffModels`, `analyzeImpact` and
   `regress`; `apply_changes` writes only after that explanation, only for the exact content
   explained (content hash), and only when the person confirms (a host callback; the CLI asks
   y/N). These rules are code, not prompt: a model that obeys injected text cannot bypass them.
   Writes go to a `DraftStore`: in Node the collab `Repository` (`writeDraftFile`, which refuses
   approved versions a second time) or, for a working model, the folder; memory in tests and the
   browser. Edits that would make the project unreadable are refused whole (`E-INVALID-CHANGE`).
4. **Assumptions and open decisions are model objects**: new catalog types
   `catalog/assumption/<id>.json` (`statement`, `status` open/confirmed/rejected, `about`) and
   `catalog/decision/<id>.json` (`question`, `options`, `status` open/resolved, `resolution`,
   `about`). Additive: the v3 reader keeps catalog types it does not interpret (`model.foreign`),
   collab versions and diffs them like any object; the engine ignores them.
5. **Provider interface** (`provider.ts`): OpenAI-compatible chat completions with tool calling
   (OpenAI, OpenRouter, Ollama, LM Studio, vLLM), settings `{ baseUrl, model, apiKey }` — the shape
   of the workspace assistant's settings. Temperature 0. The key is a private field, sent only as
   a bearer header, redacted from every error, hidden from `toJSON`; the CLI reads it only from
   the environment (`BIZMODEL_API_KEY` / `OPENAI_API_KEY`), never from a flag. `FakeProvider`
   replays scripted tool calls for deterministic tests and demos. No provider: the agent says so;
   `ask` still prints what the model holds (search hits with labels, rule rationales).
6. **The loop** (`session.ts`): system prompt = rules + target + a compact model summary and
   validation issues as a JSON data block (untrusted text; its end marker is neutralized inside the
   data); tools = commands + read tools (`get_model_summary`, `get_object`, `get_module_slice`,
   `get_feature_slice`, `search_model`, `validate`, `find_gaps`, `simulate`, `check_scenarios`,
   `impact`, `explain_rule`, `explain_lifecycle`, `replay_scenario`) + session tools
   (`create_draft`, `explain_changes`, `apply_changes`, `discard_changes`, `ask_user`). Bounded
   rounds (default 12, at most 50). Tool errors return to the model as `{ ok: false, error }` and are
   listed in the turn result. `ask_user` ends the turn with a question (what is missing, options).
   `ask` mode offers read tools only. The read views reuse `@bizmodel/exec`'s coding-agent views
   (`executableProcess`, `moduleView`, `featureSlice`).
7. **Gaps** (`find_gaps`): from `validateProject` (gateways without default or with uncovered
   outcomes, unbound processes) plus: processes without scenarios, processes that can fail (a
   validation, guard, entity check or fail action) with no scenario expecting failure, gateway
   branches no scenario takes, transitions no process performs, failing scenarios, open notes.
8. **Q&A labels** (EXT-14): every object a read tool returns, and every id the answer names, gets
   one label — `approved` (byte-identical to the approved baseline; a process by manifest entry and
   BPMN), `unresolved` (an open decision, or a non-approved object an open decision is about),
   `assumption` (likewise for open assumptions), else `draft`. An approved object keeps `approved`
   and lists the open notes about it. The turn result lists citations (ids in the answer that are
   in the model, with labels) and `unknownIds` (id-like names that are not). `replay_scenario` runs
   an approved scenario on the approved version.

**Consequences.** The agent can build and extend models end to end with any local
OpenAI-compatible model or none at all, and its mistakes are caught by the same validation and
engine as a person's. Approval stays a human act (ADR-0006). Not done: streaming replies; per-tool
cost control; UI wiring of the chat panel (it needs a `DraftStore` over the server/browser
project, the `confirm` callback as a dialog showing `explanationText`, and change sets rendered
as cards); multi-object merges inside one command; the agent does not approve or merge.
