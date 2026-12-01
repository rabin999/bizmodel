# ADR-0005 — Workspace shell: one React Flow diagram, one design system, one data adapter

Status: accepted (Phase 3 UI, 1 Dec 2026).

**Context.** The upstream web app (`App.tsx`, 3,580 lines) is a specialist BPMN and discrete-event
simulation UI: dense, with its own brand. The product needs a calm workspace that business and
technical people both read (EXT-15), a single-case simulation experience (EXT-06, UI part), and an
assistant panel (EXT-01, panel only). The business engine (`packages/model`, `packages/exec`) is
being built in parallel and is not merged.

**Decision.**

1. **A new shell is the default.** `apps/web/src/workspace/` holds a new shell: the project tree on
   the left, the selected item's views in the centre, the assistant on the right. It has three
   modes (Build, Simulate, Review) and a Business / Technical toggle. `main.tsx` mounts it on the
   web. The upstream editor and phone viewer are not deleted or restyled. They load lazily under
   `?advanced`, labelled "Advanced (operational simulation)" because the DES lives there. The
   desktop app keeps the upstream editor until its native menus are wired to the new shell.
2. **One diagram for everyone: React Flow** (`@xyflow/react` 12, MIT), laid out with dagre
   (`@dagrejs/dagre`, MIT). Process flows (built from the engine's parsed BPMN IR), entity
   relationships, state machines and module dependencies all use the same `Graph` component. The
   Business and Technical views draw the **same** diagram of the **same** model. The toggle only
   changes detail: Technical adds stable ids, BPMN element types and rule expressions. React Flow's
   attribution is hidden since 1 Dec 2026 (owner request, MIT allows it; credited in
   THIRD_PARTY_LICENSES.md and on the welcome screen), see ADR-0009.
3. **BPMN stays the stored format.** Edits in Build mode go through the engine's structured edit
   operations (`@lila-modeler/engine/edit`: rename, add a step after, connect, remove, and the flow
   label as the condition). They apply all or none and the process is laid out again. There is no
   free-form drawing and no second editor to maintain. Import, export and the Advanced editor keep
   reading and writing the same `.bpmn`.
4. **One design system.** `workspace/workspace.css` defines tokens on `.ws` (type scale, spacing,
   radii, neutral colours, one accent). Light and dark are two themes of those tokens
   (`data-theme`), not two designs. The stylesheet is scoped to the shell, so the Advanced route
   keeps its own.
5. **One data adapter.** Components read only `workspace/data` (`types.ts` + `adapter.ts`). The
   types mirror the engine's planned API: `loadBusinessProject(files)`,
   `validateProject(project) → Issue[]`, and `createRun(project, scenario)` with `step()`,
   `runToEnd()`, `trace: TraceStep[]` and a store snapshot. Today the adapter wires the project
   store, processes, BPMN parse, structural validation and edit operations for real.
   `INSTALLED_ENGINE` is `null`, so entities, rules, state machines and business simulation show
   honest empty states, never fixture data. Tests inject a scripted engine through the
   `WorkspaceData` seam.
6. **Assistant panel.** It is a plain chat with any OpenAI-compatible endpoint (OpenAI,
   OpenRouter, Ollama, LM Studio). The base URL, model and key are kept only in the browser's
   `localStorage`. The panel says plainly that it cannot read or change the model yet. Agent tools
   are later Phase 3 work.
7. **Branding.** The shell uses its own name and mark (ADR-0003). The pre-React splash and the page
   title now say Bizmodel.

**Engine wiring (integration, 1 Dec 2026).** `INSTALLED_ENGINE` is `@bizmodel/exec` through
`workspace/data/engine.ts`. That file maps the engine's model, issues, trace and store snapshot
to the view types:
- process ids become slugs, and IR element ids become the original BPMN ids;
- a store change becomes field-level before → after;
- a transition becomes "Pending → Active".

`businessFilesOf(doc)` hands the engine the manifest, every process's current BPMN (Build edits
included) and the `catalog/` files. The upstream `.lila` reader only takes versions 1 and 2, so
`apps/web/src/projectV3.ts` reads a v3 archive as its v2 part and keeps the v3 manifest and
catalog beside it. These are kept in memory and in `localStorage`, so a restored session keeps
them. A save writes the archive back as v3 with the catalog byte for byte. Validation shows the
upstream structural checks (in the active language) plus the engine's own findings, under the
engine's "bounded, not exhaustive" label. The business examples (`examples/poc-business/shop`,
`broken-inventory`) are bundled into the welcome screen.

**Consequences.**
- Trace frames are matched to processes by slug or by BPMN process id; trace element ids are mapped
  to the original BPMN ids so the diagram highlight lines up.
- A v3 project opened from a folder is not supported in the browser (the browser store opens files
  only); the desktop app still opens the old editor, so its folder projects do not reach the shell.
- Build edits change only BPMN; catalog objects (bindings, rules…) are not edited in the shell yet,
  and a deleted step can leave a binding pointing at it (the validation then reports it).
- The bpmn.io watermark requirement now applies only where bpmn-js renders (the Advanced route),
  and it is still visible there.
- The engine's `add` operation failed on a process with no elements. A one-line fix with a
  regression test (`packages/engine/test/bpmn/edit-empty-process.test.ts`) makes a new empty
  process editable.
- Upstream dev scripts that drive the old editor (`tools/check-pwa.mjs`, `e2e-lila.mjs`,
  `e2e-replay.mjs`, `capture-screenshots.mjs`) now open `?advanced`.
