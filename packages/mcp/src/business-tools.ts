/**
 * Business-model tools for coding agents (Bizmodel EXT-12), on the same server as the process
 * tools. They read a version 3 project folder (`lila-project.json`, `processes/`, `catalog/`)
 * through `@bizmodel/exec`: structure, modules, the executable view of processes, entities and
 * relationships, state machines, rules, contracts, cross-module dependencies, scenarios with
 * expected outcomes, validation, a feature slice, simulation, and structured changes to a draft.
 *
 * Writes only target drafts: `apply_model_change` goes through the approval guard
 * (`DEFAULT_APPROVAL_CHECKS` of `@bizmodel/exec/node`, plus whatever `createServer` is given) and
 * refuses any approved folder or file before writing anything.
 */
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';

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
  proposeChange,
  rulesView,
  RunSetupError,
  scenariosView,
  stateMachinesView,
  UnknownIdError,
  validateProject,
  type BusinessModel,
  type RunInput,
} from '@bizmodel/exec';
import { applyDraftChange, DEFAULT_APPROVAL_CHECKS, loadBusinessProject, readProjectFiles, type ApprovalCheck } from '@bizmodel/exec/node';
import type { McpServer, CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';

export interface BusinessToolOptions {
  /** Extra approval checks (Phase 4 versions store); the built-in ones always run first. */
  readonly approvalChecks?: readonly ApprovalCheck[] | undefined;
}

const project = z.string().min(1).describe('Path to a version 3 project folder (lila-project.json + processes/ + catalog/), relative to the cwd of the server process.');
const id = z.string().min(1).max(200);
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

async function open(path: string): Promise<{ dir: string; model: BusinessModel }> {
  const dir = resolve(path);
  let s;
  try {
    s = await stat(dir);
  } catch {
    throw new Error(`no project folder at ${dir}`);
  }
  if (!s.isDirectory()) throw new Error(`${dir} is not a folder: these tools read a version 3 project folder (lila-project.json, processes/, catalog/), not a .lila file`);
  const model = await loadBusinessProject(dir);
  if (model.problems.some((p) => p.code === 'E-MANIFEST' && p.path === 'lila-project.json')) {
    throw new Error(`${dir} is not a business project: ${model.problems.find((p) => p.path === 'lila-project.json')!.message}`);
  }
  return { dir, model };
}

/** Runs a tool body; known failures (unknown ids, setup errors, bad folders) come back as `isError`. */
function guarded<A>(tool: string, body: (args: A) => Promise<unknown>): (args: A) => Promise<CallToolResult> {
  return async (args) => {
    try {
      return json(await body(args));
    } catch (e) {
      if (e instanceof UnknownIdError || e instanceof RunSetupError) return fail(tool, `${e instanceof RunSetupError ? `${e.code}: ` : ''}${e.message}`);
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
  const checks = [...DEFAULT_APPROVAL_CHECKS, ...(options.approvalChecks ?? [])];

  server.registerTool(
    'get_model_structure',
    {
      title: 'Business model structure',
      description:
        'Reads a business project folder and returns its structure: name, modules (with declared dependencies), processes ' +
        '(id, slug, name, owning module, binding), object counts, and load problems. Writes nothing.',
      inputSchema: z.object({ project, locale }),
      annotations: readOnly,
    },
    guarded('get_model_structure', async ({ project: p }: { project: string }) => modelStructure((await open(p)).model)),
  );

  server.registerTool(
    'get_module',
    {
      title: 'Business module',
      description: 'One module: the module object, its processes, the ids of the objects it owns by type, and its declared and actual cross-module dependencies. Writes nothing.',
      inputSchema: z.object({ project, module: id.describe('Module id (module-…).'), locale }),
      annotations: readOnly,
    },
    guarded('get_module', async ({ project: p, module }: { project: string; module: string }) => moduleView((await open(p)).model, module)),
  );

  server.registerTool(
    'get_executable_process',
    {
      title: 'Executable process',
      description:
        'The executable view of one process: every step (BPMN element) with its type, lane and binding (actions, call, fail, ' +
        'transaction), the outgoing flows with their condition rules, the decisions (gateways) with their options, the contract ' +
        'and the processes it calls. Writes nothing.',
      inputSchema: z.object({ project, process: id.describe('Process id (the manifest’s processes[].id, e.g. process-reserve-stock).'), locale }),
      annotations: readOnly,
    },
    guarded('get_executable_process', async ({ project: p, process }: { project: string; process: string }) => executableProcess((await open(p)).model, process)),
  );

  server.registerTool(
    'get_entities',
    {
      title: 'Entities and relationships',
      description: 'Entities (fields, business id, validations, state machine) and the relationships between them (reference fields with onDelete), optionally of one module or one entity. Writes nothing.',
      inputSchema: z.object({ project, module: id.optional(), entity: id.optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_entities', async ({ project: p, module, entity }: { project: string; module?: string | undefined; entity?: string | undefined }) =>
      entitiesView((await open(p)).model, { module, entity }),
    ),
  );

  server.registerTool(
    'get_state_machines',
    {
      title: 'State machines',
      description: 'State machines (states, initial, terminal, transitions with guards and actions), optionally of one module or one entity. Writes nothing.',
      inputSchema: z.object({ project, module: id.optional(), entity: id.optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_state_machines', async ({ project: p, module, entity }: { project: string; module?: string | undefined; entity?: string | undefined }) => ({
      stateMachines: stateMachinesView((await open(p)).model, { module, entity }),
    })),
  );

  server.registerTool(
    'get_rules',
    {
      title: 'Business rules',
      description: 'Rules (kind, expression, explanation, rationale, scoped entity) with the ids of the objects that use each one, optionally of one module or kind. Writes nothing.',
      inputSchema: z.object({ project, module: id.optional(), kind: z.enum(['validation', 'calculation', 'condition', 'invariant']).optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_rules', async ({ project: p, module, kind }: { project: string; module?: string | undefined; kind?: string | undefined }) => ({
      rules: rulesView((await open(p)).model, { module, kind }),
    })),
  );

  server.registerTool(
    'get_process_contracts',
    {
      title: 'Process contracts',
      description: 'Per process: its contract (inputs and outputs with types), transaction flag, and the call activities that call it with their input/output mappings. Writes nothing.',
      inputSchema: z.object({ project, process: id.optional(), locale }),
      annotations: readOnly,
    },
    guarded('get_process_contracts', async ({ project: p, process }: { project: string; process?: string | undefined }) => ({
      contracts: processContracts((await open(p)).model, process),
    })),
  );

  server.registerTool(
    'get_module_dependencies',
    {
      title: 'Cross-module dependencies',
      description:
        'Per module: declared dependencies, the modules its objects actually reference (each reference with the object and field), and the modules that use it; ' +
        'plus every reference to a module that is not declared (directly or transitively). Writes nothing.',
      inputSchema: z.object({ project, locale }),
      annotations: readOnly,
    },
    guarded('get_module_dependencies', async ({ project: p }: { project: string }) => moduleDependencies((await open(p)).model)),
  );

  server.registerTool(
    'get_business_scenarios',
    {
      title: 'Scenarios and expected outcomes',
      description:
        'Stored scenarios (initial records, inputs, simulated answers, expected outcome / failure code / visited / case / store), filtered by process, module or id. ' +
        'With `acceptance: true` also the acceptance cases derived from them (expected decisions, transitions, data changes, outputs), as `bizmodel export-contract` writes them. Writes nothing.',
      inputSchema: z.object({ project, process: id.optional(), module: id.optional(), scenario: id.optional(), acceptance: z.boolean().optional(), locale }),
      annotations: readOnly,
    },
    guarded(
      'get_business_scenarios',
      async (a: { project: string; process?: string | undefined; module?: string | undefined; scenario?: string | undefined; acceptance?: boolean | undefined }) => {
        const { model } = await open(a.project);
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
      inputSchema: z.object({ project, explore: z.boolean().optional(), locale }),
      annotations: readOnly,
    },
    guarded('validate_model', async ({ project: p, explore }: { project: string; explore?: boolean | undefined }) =>
      validateProject((await open(p)).model, { explore: explore ?? true, projectPath: p }),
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
      inputSchema: z.object({ project, id: id.describe('Process id, or an entity, state machine, rule or process binding id.'), locale }),
      annotations: readOnly,
    },
    guarded('get_feature_slice', async ({ project: p, id: root }: { project: string; id: string }) => featureSlice((await open(p)).model, root)),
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
        const { model } = await open(a.project);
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
        'Applies structured operations to catalog objects of the project in memory, all or none, validates the result and returns each object ' +
        'before and after, the issues the change introduces and resolves, and whether it is accepted (well formed and no new error). Writes nothing; ' +
        'apply it with apply_model_change.',
      inputSchema: z.object({ project, operations, explore: z.boolean().optional().describe('Default true: also run the bounded exploration.'), locale }),
      annotations: readOnly,
    },
    guarded('propose_model_change', async ({ project: p, operations: ops, explore }: { project: string; operations: unknown; explore?: boolean | undefined }) => {
      const { dir } = await open(p);
      const { files: _files, ...proposal } = await proposeChange(await readProjectFiles(dir), ops, explore === undefined ? {} : { explore });
      return proposal;
    }),
  );

  server.registerTool(
    'apply_model_change',
    {
      title: 'Apply a model change to a draft',
      description:
        'The same as propose_model_change, then, when accepted, writes the changed objects to catalog/<type>/<id>.json of the draft folder ' +
        '(deleted ones are removed). Writes only drafts: an approved version (a folder inside versions/approved/, or a read-only file) is ' +
        'refused before anything is written (`refusedBy`). A refused or invalid change writes nothing.',
      inputSchema: z.object({ project, operations, explore: z.boolean().optional().describe('Default true: also run the bounded exploration.'), locale }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    guarded('apply_model_change', async ({ project: p, operations: ops, explore }: { project: string; operations: unknown; explore?: boolean | undefined }) => {
      const { dir } = await open(p);
      return applyDraftChange(dir, ops, { checks, ...(explore === undefined ? {} : { explore }) });
    }),
  );
}
