/**
 * Business-model tools for coding agents (Bizmodel EXT-12), on the same server as the process
 * tools. They read a version 3 project folder (`lila-project.json`, `processes/`, `catalog/`)
 * through `@bizmodel/exec`: structure, modules, the executable view of processes, entities and
 * relationships, state machines, rules, contracts, cross-module dependencies, scenarios with
 * expected outcomes, validation, a feature slice, simulation, and structured changes to a draft.
 *
 * Versions come from the versions store (`@bizmodel/collab`, ADR-0006): every read tool takes
 * `ref` (`main`, an approved version `v<N>` / `latest`, or a draft id), and an approved version
 * is read only after its content hash matches its record. Writes only ever reach a draft:
 * `apply_model_change` writes through `Repository.writeDraftFile`, which refuses the main model
 * and approved versions (`E-IMMUTABLE`) and drafts under review (`E-STATE`).
 */
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

import {
  buildContract,
  checkScenario,
  createRun,
  entitiesView,
  executableProcess,
  featureSlice,
  moduleDependencies,
  modelStructure,
  moduleView,
  processContracts,
  rulesView,
  RunSetupError,
  scenariosView,
  stateMachinesView,
  UnknownIdError,
  validateProject,
  type BusinessModel,
  type RunInput,
} from '@bizmodel/exec';
import { loadBusinessProject } from '@bizmodel/exec/node';
import { applyModelChange, CollabError, locate, proposeModelChange, Repository, type Actor } from '@bizmodel/collab/node';
import type { McpServer, CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';

export interface BusinessToolOptions {
  /** Who edits drafts through these tools (default: `BIZMODEL_USER`, else `mcp-agent`; role editor, which cannot approve). */
  readonly actor?: Actor | undefined;
}

const project = z.string().min(1).describe('Path to a version 3 project folder (lila-project.json + processes/ + catalog/), relative to the cwd of the server process.');
const id = z.string().min(1).max(200);
const ref = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe('Which model: main (the project folder; the default), an approved version (v<N> or latest; its content hash is checked first) or a draft id (draft-…).');
const operations = z
  .unknown()
  .describe(
    'In order, all or none. Each one of: {op:"create", object:{type, id, name, module, …the object’s fields}} (revision defaults to 1); ' +
      '{op:"replace", object, baseRevision?} (the whole object; its revision becomes the stored one + 1); ' +
      '{op:"update", id, set?:{field: value}, unset?:[field], baseRevision?} (top-level fields; type, id, revision and modelFormat cannot be set); ' +
      '{op:"delete", id, baseRevision?}. baseRevision refuses the operation when the stored object has another revision. ' +
      'E.g. [{"op":"update","id":"rule-quantity-positive","set":{"expression":"case.quantity > 0 and case.quantity <= 100"},"baseRevision":1}].',
  );

function json(payload: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: false };
}

function fail(tool: string, message: string): CallToolResult {
  return { content: [{ type: 'text', text: `${tool}: ${message}` }], isError: true };
}

async function folder(path: string): Promise<string> {
  const dir = resolve(path);
  let s;
  try {
    s = await stat(dir);
  } catch {
    throw new Error(`no project folder at ${dir}`);
  }
  if (!s.isDirectory()) throw new Error(`${dir} is not a folder: these tools read a version 3 project folder (lila-project.json, processes/, catalog/), not a .lila file`);
  await insideRoot(dir);
  return dir;
}

/**
 * Optional confinement (validation finding, Dec 2026): with `BIZMODEL_MCP_ROOT` set, business
 * projects must lie inside that folder (symbolic links resolved). Unset, any folder the server
 * process can read is allowed, as before; that suits a local stdio server.
 */
async function insideRoot(dir: string): Promise<void> {
  const root = process.env['BIZMODEL_MCP_ROOT'];
  if (root === undefined || root.trim() === '') return;
  const [realRoot, realDir] = await Promise.all([realpath(resolve(root)), realpath(dir)]);
  const rel = relative(realRoot, realDir);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return;
  throw new Error(`${dir} is outside the allowed project root (BIZMODEL_MCP_ROOT=${realRoot})`);
}

async function repository(path: string): Promise<Repository> {
  return Repository.open((await locate(await folder(path))).root);
}

/** The model of `ref` (default: the folder itself, as it is on disk). */
async function open(path: string, at?: string): Promise<{ dir: string; model: BusinessModel; ref: string }> {
  if (at !== undefined) {
    const repo = await repository(path);
    const t = await repo.target(at);
    return { dir: t.dir, model: await repo.model(t), ref: t.ref };
  }
  const dir = await folder(path);
  const model = await loadBusinessProject(dir);
  if (model.problems.some((p) => p.code === 'E-MANIFEST' && p.path === 'lila-project.json')) {
    throw new Error(`${dir} is not a business project: ${model.problems.find((p) => p.path === 'lila-project.json')!.message}`);
  }
  return { dir, model, ref: 'main' };
}

/** Runs a tool body; known failures (unknown ids, setup errors, bad folders) come back as `isError`. */
function guarded<A>(tool: string, body: (args: A) => Promise<unknown>): (args: A) => Promise<CallToolResult> {
  return async (args) => {
    try {
      return json(await body(args));
    } catch (e) {
      if (e instanceof UnknownIdError || e instanceof RunSetupError || e instanceof CollabError) {
        return fail(tool, `${e instanceof UnknownIdError ? '' : `${e.code}: `}${e.message}`);
      }
      return fail(tool, e instanceof Error ? e.message : String(e));
    }
  };
}

const readOnly = { readOnlyHint: true } as const;

/** Every tool of this server takes `locale`; the business engine has only English texts so far. */
const locale = z
  .enum(['en', 'es'])
  .optional()
  .describe('Accepted like on every tool of this server; the business-model answers are in English for now (the engine has no Spanish texts yet).');

export function registerBusinessTools(server: McpServer, options: BusinessToolOptions = {}): void {
  const envUser = process.env['BIZMODEL_USER'];
  const actor: Actor = options.actor ?? { name: envUser !== undefined && envUser.trim() !== '' ? envUser.trim().slice(0, 100) : 'mcp-agent', role: 'editor' };

  server.registerTool(
    'get_model_structure',
    {
      title: 'Business model structure',
      description:
        'Reads a business project folder and returns its structure: name, modules (with declared dependencies), processes ' +
        '(id, slug, name, owning module, binding), object counts, and load problems. Writes nothing.',
      inputSchema: z.object({ project, ref, locale }),
      annotations: readOnly,
    },
    guarded('get_model_structure', async ({ ref: at, project: p }: { ref?: string | undefined; project: string }) => modelStructure((await open(p, at)).model)),
  );

  server.registerTool(
    'get_module',
    {
      title: 'Business module',
      description: 'One module: the module object, its processes, the ids of the objects it owns by type, and its declared and actual cross-module dependencies. Writes nothing.',
      inputSchema: z.object({ project, ref, module: id.describe('Module id (module-…).'), locale }),
      annotations: readOnly,
    },
    guarded('get_module', async ({ ref: at, project: p, module }: { ref?: string | undefined; project: string; module: string }) => moduleView((await open(p, at)).model, module)),
  );

  server.registerTool(
    'get_executable_process',
    {
      title: 'Executable process',
      description:
        'The executable view of one process: every step (BPMN element) with its type, lane and binding (actions, call, fail, ' +
        'transaction), the outgoing flows with their condition rules, the decisions (gateways) with their options, the contract ' +
        'and the processes it calls. Writes nothing.',
      inputSchema: z.object({ project, ref, process: id.describe('Process id (the manifest’s processes[].id, e.g. process-reserve-stock).'), locale }),
      annotations: readOnly,
    },
    guarded('get_executable_process', async ({ ref: at, project: p, process }: { ref?: string | undefined; project: string; process: string }) => executableProcess((await open(p, at)).model, process)),
  );

  server.registerTool(
    'get_entities',
    {
      title: 'Entities and relationships',
      description: 'Entities (fields, business id, validations, state machine) and the relationships between them (reference fields with onDelete), optionally of one module or one entity. Writes nothing.',
      inputSchema: z.object({ project, ref, module: id.optional(), entity: id.optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_entities', async ({ ref: at, project: p, module, entity }: { ref?: string | undefined; project: string; module?: string | undefined; entity?: string | undefined }) =>
      entitiesView((await open(p, at)).model, { module, entity }),
    ),
  );

  server.registerTool(
    'get_state_machines',
    {
      title: 'State machines',
      description: 'State machines (states, initial, terminal, transitions with guards and actions), optionally of one module or one entity. Writes nothing.',
      inputSchema: z.object({ project, ref, module: id.optional(), entity: id.optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_state_machines', async ({ ref: at, project: p, module, entity }: { ref?: string | undefined; project: string; module?: string | undefined; entity?: string | undefined }) => ({
      stateMachines: stateMachinesView((await open(p, at)).model, { module, entity }),
    })),
  );

  server.registerTool(
    'get_rules',
    {
      title: 'Business rules',
      description: 'Rules (kind, expression, explanation, rationale, scoped entity) with the ids of the objects that use each one, optionally of one module or kind. Writes nothing.',
      inputSchema: z.object({ project, ref, module: id.optional(), kind: z.enum(['validation', 'calculation', 'condition', 'invariant']).optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_rules', async ({ ref: at, project: p, module, kind }: { ref?: string | undefined; project: string; module?: string | undefined; kind?: string | undefined }) => ({
      rules: rulesView((await open(p, at)).model, { module, kind }),
    })),
  );

  server.registerTool(
    'get_process_contracts',
    {
      title: 'Process contracts',
      description: 'Per process: its contract (inputs and outputs with types), transaction flag, and the call activities that call it with their input/output mappings. Writes nothing.',
      inputSchema: z.object({ project, ref, process: id.optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_process_contracts', async ({ ref: at, project: p, process }: { ref?: string | undefined; project: string; process?: string | undefined }) => ({
      contracts: processContracts((await open(p, at)).model, process),
    })),
  );

  server.registerTool(
    'get_module_dependencies',
    {
      title: 'Cross-module dependencies',
      description:
        'Per module: declared dependencies, the modules its objects actually reference (each reference with the object and field), and the modules that use it; ' +
        'plus every reference to a module that is not declared (directly or transitively). Writes nothing.',
      inputSchema: z.object({ project, ref, locale }),
      annotations: readOnly,
    },
    guarded('get_module_dependencies', async ({ ref: at, project: p }: { ref?: string | undefined; project: string }) => moduleDependencies((await open(p, at)).model)),
  );

  server.registerTool(
    'get_business_scenarios',
    {
      title: 'Scenarios and expected outcomes',
      description:
        'Stored scenarios (initial records, inputs, simulated answers, expected outcome / failure code / visited / case / store), filtered by process, module or id. ' +
        'With `acceptance: true` also the acceptance cases derived from them (expected decisions, transitions, data changes, outputs), as `bizmodel export-contract` writes them. Writes nothing.',
      inputSchema: z.object({ project, ref, process: id.optional(), module: id.optional(), scenario: id.optional(), acceptance: z.boolean().optional(), locale }),
      annotations: readOnly,
    },
    guarded(
      'get_business_scenarios',
      async (a: { ref?: string | undefined; project: string; process?: string | undefined; module?: string | undefined; scenario?: string | undefined; acceptance?: boolean | undefined }) => {
        const { model } = await open(a.project, a.ref);
        const scenarios = scenariosView(model, { process: a.process, module: a.module, scenario: a.scenario });
        if (a.acceptance !== true) return { scenarios };
        const { cases, bundle } = await buildContract(model);
        const ids = new Set(scenarios.map((s) => s.id));
        return {
          scenarios,
          acceptanceCases: cases.filter((k) => ids.has(k.id)),
          skipped: bundle.scenarios.filter((s) => ids.has(s.id) && s.skipped !== null).map((s) => ({ scenario: s.id, reason: s.skipped })),
        };
      },
    ),
  );

  server.registerTool(
    'validate_model',
    {
      title: 'Validate business model',
      description:
        'Semantic validation of the project (references, expressions, rules, machines, modules, gateways, contracts) and, unless `explore: false`, ' +
        'a bounded exploration (stored scenarios + boundary inputs). Each issue: code, severity, location, what, affected behaviour, how to reproduce, fix. ' +
        'The exploration is bounded, never exhaustive (`bounded.label`). Writes nothing.',
      inputSchema: z.object({ project, ref, explore: z.boolean().optional(), locale }),
      annotations: readOnly,
    },
    guarded('validate_model', async ({ ref: at, project: p, explore }: { ref?: string | undefined; project: string; explore?: boolean | undefined }) =>
      validateProject((await open(p, at)).model, { explore: explore ?? true, projectPath: p }),
    ),
  );

  server.registerTool(
    'get_feature_slice',
    {
      title: 'Feature slice',
      description:
        'One process (or entity, state machine, rule, process binding) plus exactly its transitive dependencies and nothing else: ' +
        'executable views of the process and every process it calls, their bindings and contracts, the entities, state machines and rules they use ' +
        '(an entity brings its referenced entities, validations, machine and scoped invariants; a rule brings what its expression names). ' +
        '`reasons` says which id pulled each object in. Writes nothing.',
      inputSchema: z.object({ project, ref, id: id.describe('Process id, or an entity, state machine, rule or process binding id.'), locale }),
      annotations: readOnly,
    },
    guarded('get_feature_slice', async ({ ref: at, project: p, id: root }: { ref?: string | undefined; project: string; id: string }) => featureSlice((await open(p, at)).model, root)),
  );

  server.registerTool(
    'simulate_business_case',
    {
      title: 'Simulate a business case',
      description:
        'Runs one case with the deterministic engine and returns the result with its step-by-step trace (decisions and why, data and state changes, ' +
        'simulated human input and external calls, never performed). Either a stored `scenario` (also compared with its expectation) or an ad-hoc case: ' +
        '`process` with `inputs`, `initialStore`, `humanResponses`, `externalResponses`, `maxSteps`. `trace: false` leaves the trace out. Writes nothing.',
      inputSchema: z.object({
        project,
        ref,
        scenario: id.optional(),
        process: id.optional(),
        inputs: z.record(z.string(), z.json()).optional(),
        initialStore: z.record(z.string(), z.array(z.record(z.string(), z.json()))).optional(),
        humanResponses: z.record(z.string(), z.array(z.record(z.string(), z.json()))).optional(),
        externalResponses: z.record(z.string(), z.array(z.json())).optional(),
        maxSteps: z.int().min(1).max(100000).optional(),
        trace: z.boolean().optional(),
        locale,
      }),
      annotations: readOnly,
    },
    guarded(
      'simulate_business_case',
      async (a: {
        ref?: string | undefined;
        project: string;
        scenario?: string | undefined;
        process?: string | undefined;
        inputs?: Record<string, z.core.util.JSONType> | undefined;
        initialStore?: Record<string, Record<string, z.core.util.JSONType>[]> | undefined;
        humanResponses?: Record<string, Record<string, z.core.util.JSONType>[]> | undefined;
        externalResponses?: Record<string, z.core.util.JSONType[]> | undefined;
        maxSteps?: number | undefined;
        trace?: boolean | undefined;
      }) => {
        if ((a.scenario === undefined) === (a.process === undefined)) throw new Error('give exactly one of `scenario` or `process`');
        const adHoc = a.inputs !== undefined || a.initialStore !== undefined || a.humanResponses !== undefined || a.externalResponses !== undefined;
        if (a.scenario !== undefined && adHoc) throw new Error('`inputs`, `initialStore`, `humanResponses` and `externalResponses` are for an ad-hoc case (`process`), not a stored scenario');
        const { model } = await open(a.project, a.ref);
        const opts = a.maxSteps === undefined ? {} : { maxSteps: a.maxSteps };
        let result;
        let expectation: { passed: boolean; mismatches: readonly string[] } | null = null;
        if (a.scenario !== undefined) {
          if (!model.catalog.scenarios.has(a.scenario)) throw new UnknownIdError('scenario', a.scenario, [...model.catalog.scenarios.keys()]);
          const check = checkScenario(model, a.scenario, opts);
          result = check.result;
          expectation = { passed: check.passed, mismatches: check.mismatches };
        } else {
          if (!model.processes.has(a.process!)) throw new UnknownIdError('process', a.process!, [...model.processes.keys()]);
          const input: RunInput = {
            process: a.process!,
            inputs: a.inputs ?? {},
            initialStore: a.initialStore ?? {},
            humanResponses: a.humanResponses ?? {},
            externalResponses: a.externalResponses ?? {},
          };
          result = createRun(model, input, opts).runToEnd();
        }
        const { trace, ...rest } = result;
        return { ...rest, ...(a.trace === false ? {} : { trace }), expectation };
      },
    ),
  );

  server.registerTool(
    'propose_model_change',
    {
      title: 'Propose a model change',
      description:
        'Applies structured operations to catalog objects of a model (`ref`: main by default, an approved version or a draft) in memory, all or none, ' +
        'validates the result and returns each object before and after, the issues the change introduces and resolves, and whether it is accepted ' +
        '(well formed and no new error). Writes nothing; apply it to a draft with apply_model_change.',
      inputSchema: z.object({ project, ref, operations, explore: z.boolean().optional().describe('Default true: also run the bounded exploration.'), locale }),
      annotations: readOnly,
    },
    guarded('propose_model_change', async ({ project: p, ref: at, operations: ops, explore }: { project: string; ref?: string | undefined; operations: unknown; explore?: boolean | undefined }) => {
      const { files: _files, ...proposal } = await proposeModelChange(await repository(p), at ?? 'main', ops, explore === undefined ? {} : { explore });
      return proposal;
    }),
  );

  server.registerTool(
    'apply_model_change',
    {
      title: 'Apply a model change to a draft',
      description:
        'The same as propose_model_change on draft `draft`, then, when accepted, writes the changed objects into that draft ' +
        '(versions/drafts/<draft>/catalog/…; deleted ones are removed) through the versions store. Writes only drafts: the main model and approved versions ' +
        'never change (E-IMMUTABLE), and a draft under review is refused (E-STATE); a refused or invalid change writes nothing. Create a draft with create_model_draft.',
      inputSchema: z.object({
        project,
        draft: id.describe('The draft id (draft-…), from create_model_draft or list_model_versions.'),
        operations,
        explore: z.boolean().optional().describe('Default true: also run the bounded exploration.'),
        locale,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    guarded('apply_model_change', async ({ project: p, draft, operations: ops, explore }: { project: string; draft: string; operations: unknown; explore?: boolean | undefined }) =>
      applyModelChange(await repository(p), actor, draft, ops, explore === undefined ? {} : { explore }),
    ),
  );

  server.registerTool(
    'create_model_draft',
    {
      title: 'Create a model draft',
      description:
        'Creates a draft (an editable copy) from an approved version (`from`: v<N>, default latest) in the versions store and returns its state ' +
        '(id, base version, hash, path). Drafts are where model changes go; approving them is a person’s job, not a tool’s.',
      inputSchema: z.object({ project, from: id.optional(), title: z.string().max(200).optional(), locale }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    guarded('create_model_draft', async ({ project: p, from, title }: { project: string; from?: string | undefined; title?: string | undefined }) =>
      (await repository(p)).createDraft(actor, { ...(from === undefined ? {} : { from }), ...(title === undefined ? {} : { title }) }),
    ),
  );

  server.registerTool(
    'list_model_versions',
    {
      title: 'Model versions',
      description:
        'The versions store of a project: the main model (status, hash, which version it matches), every approved version (number, content hash, ' +
        'parent, approver and time, whether its files are intact) and every draft (base version, status, hash). Writes nothing.',
      inputSchema: z.object({ project, locale }),
      annotations: readOnly,
    },
    guarded('list_model_versions', async ({ project: p }: { project: string }) => (await repository(p)).listVersions()),
  );

  server.registerTool(
    'get_model_version',
    {
      title: 'Approved model version',
      description:
        'One approved version, by `version` (v<N> or latest) or by its content `hash`: its approval record and the model itself (modules, entities, ' +
        'state machines, rules, bindings, scenarios, processes), read only after its content hash is checked. Read its other views with `ref` on the ' +
        'read tools (get_feature_slice, get_executable_process, …). Writes nothing.',
      inputSchema: z.object({ project, version: id.optional(), hash: z.string().regex(/^[0-9a-f]{64}$/).optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_model_version', async ({ project: p, version, hash }: { project: string; version?: string | undefined; hash?: string | undefined }) => {
      if ((version === undefined) === (hash === undefined)) throw new Error('give exactly one of `version` or `hash`');
      const repo = await repository(p);
      let v = version;
      if (hash !== undefined) {
        const found = (await repo.listVersions()).versions.find((x) => x.hash === hash);
        if (found === undefined) throw new CollabError('E-NOT-FOUND', `no approved version has the hash ${hash}`);
        v = found.version;
      }
      const state = await repo.status(v!);
      const record = (await repo.listVersions()).versions.find((x) => x.version === state.ref)!;
      const t = await repo.target(state.ref);
      const { bundle } = await buildContract(await repo.model(t), { source: `approved version ${t.ref} (content hash ${t.hash})` });
      return { version: t.ref, hash: t.hash, record, model: bundle.model, problems: bundle.problems };
    }),
  );

  server.registerTool(
    'diff_model_versions',
    {
      title: 'Changes between versions',
      description:
        'What changed between two models (`from`, `to`: main, v<N>, latest or a draft id), by stable id: catalog objects added, removed and ' +
        'modified (with the fields), processes and their BPMN elements. Writes nothing.',
      inputSchema: z.object({ project, from: id, to: id, locale }),
      annotations: readOnly,
    },
    guarded('diff_model_versions', async ({ project: p, from, to }: { project: string; from: string; to: string }) => (await repository(p)).diff(from, to)),
  );

  server.registerTool(
    'get_change_impact',
    {
      title: 'Impact of a change',
      description:
        'The impact of `target` (a draft, main or a version) against `against` (default: its base version): the diff, and the modules, processes, ' +
        'rules, entities and scenarios it affects with the reason. With `regression: true` also re-runs the scenarios of the approved version on ' +
        'the target and lists what now behaves differently (`all: true` runs every scenario, not only the affected ones). Writes nothing.',
      inputSchema: z.object({ project, target: id, against: id.optional(), regression: z.boolean().optional(), all: z.boolean().optional(), locale }),
      annotations: readOnly,
    },
    guarded(
      'get_change_impact',
      async ({ project: p, target, against, regression, all }: { project: string; target: string; against?: string | undefined; regression?: boolean | undefined; all?: boolean | undefined }) => {
        const repo = await repository(p);
        const impact = await repo.impact(target, against);
        if (regression !== true) return { impact };
        const regress = await repo.regress(target, { ...(against === undefined ? {} : { against }), ...(all === undefined ? {} : { all }) });
        return { impact, regression: regress };
      },
    ),
  );
}
