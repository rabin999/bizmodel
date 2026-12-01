# ADR-0009 — Wiring the agent, review and editors into the workspace

Status: accepted (final UI pass, 1 Dec 2026). Completes the UI parts of EXT-01, EXT-09, EXT-10,
EXT-11, EXT-14 and EXT-15 on top of ADR-0005 (shell), ADR-0006 (versions and approvals) and
ADR-0008 (agent).

**Context.** The agent core, the collab repository and the server were built and tested on their
own; the shell still edited BPMN directly and its assistant was a plain chat. Business and
technical people must be able to build, simulate, review and approve in the browser, alone on a
laptop or as a team, with one write path and no mocks.

**Decision.**

1. **A business project is its files.** A version 3 project (with a catalog) opens as files
   (`lila-project.json`, `processes/…`, `catalog/…`, and its `versions/…` history). The shell reads
   the files of the revision on screen; the upstream `ProjectDocument` is built only to save
   (`model/files.ts`). Process-only projects (versions 1 and 2) keep the old path unchanged.
2. **One repository implementation, two storages.** `@bizmodel/collab` `ModelRepository` runs over
   a `RepositoryStorage`: `FolderStorage` (CLI, server) or `MemoryStorage` (browser). Local
   single-user mode (`LocalBackend`) keeps the same `versions/` layout inside the project and saves
   it with the `.lila` (`projectV3.ts`); the person is the owner. Team mode (`ServerBackend`) talks
   to `packages/server` on the same origin (login, owner / editor / reviewer); `npm run dev:team`
   runs both behind one Vite origin.
3. **Revisions and the agent workspace.** The revision on screen (main model, a draft, an approved
   version) is an `AgentWorkspace` (`model/backend.ts` `openTarget`, as the CLI's
   `openProjectWorkspace`): a working model before the first approval; read-only main model and
   versions afterwards (refused with `E-IMMUTABLE`, “Start a draft” offered); a draft stages
   changes. Staged changes are applied only through the explanation dialog (diff, impact,
   regression, validation, `explanationText`) — for the person's edits and the assistant's
   `apply_changes` alike.
4. **One write path.** Build editors (rules with live expression checks, entity fields, state
   machine transitions, scenarios, gateway conditions, process steps, new module / process) call
   the agent's command layer (`runCommand`). Removing a step removes its binding entries in the
   same change set (`edit_process`).
5. **The assistant in the browser** is `AgentSession` over the same workspace with an
   OpenAI-compatible provider configured in the browser (local Ollama / LM Studio work); without
   one, questions are answered from the model (offline search, labelled) and everything else works.
6. **Diagrams.** One React Flow style for flows, entities, states and modules: dotted canvas;
   swimlanes for flows (a BPMN lane, else the module that owns the step; a call sits in the module
   it calls); cards with a lane-coloured bar; decisions as small diamonds with condition chips;
   start and end as pills; call activities with an “Open process” badge; corner marks for simulated
   outside calls and human input; dashed default and failure paths. The React Flow attribution is
   hidden at the owner's request (MIT allows it) and credited in THIRD_PARTY_LICENSES.md and on the
   welcome screen. The bpmn.io watermark stays on the Advanced route.

**Consequences.** New UI words live in `workspace/words.ts` (English) like the Review pieces'
`review/strings.ts`; both still have to move into the two catalogs. The server's main model
cannot be edited over HTTP before the first approval (the server rule); upload a project and
approve it first. An empty business project cannot be saved until it has a process (a project
document always has one).
