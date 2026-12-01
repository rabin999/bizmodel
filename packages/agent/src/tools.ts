/**
 * The agent's tools: the model commands (write), read tools over the model and the deterministic
 * engine, and the session tools (draft, explain, apply, ask the person). Each tool has a zod input
 * schema, from which the JSON Schema sent to the provider is generated; every call is validated
 * again here, whatever the provider sent.
 */
import { z } from 'zod';
import { Id, Key } from '@bizmodel/model';
import { COMMANDS, runCommand } from './commands.js';
import { AgentError, parseInput } from './errors.js';
import { checkAllScenarios, explainLifecycle, explainRule, featureSliceTool, findGaps, getObject, impactTool, moduleSlice, replayScenario, searchModel, simulate, summarizeModel, validateTool } from './read.js';
import type { ToolSpec } from './provider.js';
import type { AgentWorkspace, Explanation } from './workspace.js';

export type ToolKind = 'write' | 'read' | 'session';

export interface ToolContext {
  readonly ws: AgentWorkspace;
  /** Asks the person to confirm an explained change set (apply_changes). */
  readonly confirm?: ((e: Explanation) => Promise<boolean>) | undefined;
}

export interface Tool {
  readonly name: string;
  readonly kind: ToolKind;
  readonly description: string;
  readonly schema: z.ZodType;
  run(ctx: ToolContext, input: unknown): Promise<unknown>;
}

const JsonRecord = z.record(z.string(), z.json());

function read<S extends z.ZodType>(name: string, description: string, schema: S, run: (ctx: ToolContext, input: z.output<S>) => Promise<unknown>): Tool {
  return { name, kind: 'read', description, schema, run: (ctx, input) => run(ctx, input as z.output<S>) };
}

function session<S extends z.ZodType>(name: string, description: string, schema: S, run: (ctx: ToolContext, input: z.output<S>) => Promise<unknown>): Tool {
  return { name, kind: 'session', description, schema, run: (ctx, input) => run(ctx, input as z.output<S>) };
}

const Empty = z.strictObject({});

export const ASK_USER = 'ask_user';

const READ_TOOLS: Tool[] = [
  read('get_model_summary', 'Compact summary of the model: modules, entities (fields, machines), rules, processes, scenarios, open notes, each with its label.', z.strictObject({ module: Id.optional() }), (c, i) => summarizeModel(c.ws, i.module === undefined ? {} : { module: i.module })),
  read('get_object', 'One object (or process: its elements and flows) in full, with its label (approved, draft, assumption, unresolved).', z.strictObject({ id: z.string().min(1).max(100) }), (c, i) => getObject(c.ws, i.id)),
  read('get_module_slice', 'One module: its processes, every object in full, its dependencies and cross-module uses.', z.strictObject({ module: Id }), (c, i) => moduleSlice(c.ws, i.module)),
  read('get_feature_slice', 'One process, entity, state machine, rule or binding plus exactly what it depends on, transitively (executable process views, entities, machines, rules, contracts).', z.strictObject({ id: z.string().min(1).max(100) }), (c, i) => featureSliceTool(c.ws, i.id)),
  read('search_model', 'Find objects by words (ids, names, explanations, rationales, notes).', z.strictObject({ query: z.string().min(1).max(500) }), (c, i) => searchModel(c.ws, i.query)),
  read('validate', 'Validate the model: issues with where, what and a suggested fix. explore: true also runs the scenarios and bounded input variants (slower; never exhaustive).', z.strictObject({ explore: z.boolean().optional() }), (c, i) => validateTool(c.ws, i.explore ?? false)),
  read('find_gaps', 'What the model leaves open: gateways without a default branch, processes without scenarios, validations no scenario makes fail, untested branches, unused transitions, failing scenarios, open decisions and assumptions.', Empty, (c) => findGaps(c.ws)),
  read(
    'simulate',
    'Run a stored scenario, or an ad-hoc case of a process, through the deterministic engine; returns the outcome and the trace. Never compute business results yourself: use this.',
    z.strictObject({
      scenario: Id.optional(),
      process: Id.optional(),
      inputs: z.record(Key, z.json()).optional(),
      initialStore: z.record(Id, z.array(JsonRecord)).optional(),
      humanResponses: z.record(Key, z.array(JsonRecord)).optional(),
      externalResponses: z.record(Key, z.array(z.json())).optional(),
      maxSteps: z.int().min(1).max(10000).optional(),
    }),
    (c, i) => simulate(c.ws, i as never),
  ),
  read('check_scenarios', 'Run every scenario and report which meet their expectation.', Empty, (c) => checkAllScenarios(c.ws)),
  read('impact', 'Impact of the current content against the approved version: changed objects, affected modules and processes, broken references.', Empty, (c) => impactTool(c.ws)),
  read('explain_rule', 'Why a rule exists: what it says, its rationale and provenance, who uses it, open notes about it, and its label.', z.strictObject({ rule: Id }), (c, i) => explainRule(c.ws, i.rule)),
  read('explain_lifecycle', 'The lifecycle of an entity from its state machine: states, transitions, guards, and the processes that perform each transition.', z.strictObject({ entity: Id }), (c, i) => explainLifecycle(c.ws, i.entity)),
  read('replay_scenario', 'Replay a scenario; when it is approved, on the approved version. Returns the trace summary and the outcome.', z.strictObject({ scenario: Id }), (c, i) => replayScenario(c.ws, i.scenario)),
];

const SESSION_TOOLS: Tool[] = [
  session('create_draft', 'Open a draft from the approved version. Required before any change when the target is approved.', z.strictObject({ title: z.string().max(200).optional() }), (c, i) => c.ws.createDraft(i.title ?? '')),
  session('explain_changes', 'Explain the staged change set against the approved version: the diff, the impact (modules, processes) and the regression of the approved scenarios. Required before apply_changes; show it to the person.', Empty, (c) => c.ws.explain()),
  session('apply_changes', 'Write the explained change set into the draft. The person is asked to confirm; refused if the changes moved since they were explained.', Empty, (c) => c.ws.apply(c.confirm)),
  session('discard_changes', 'Drop the staged change set.', Empty, async (c) => c.ws.discard()),
  session(
    ASK_USER,
    'Ask the person a question when the requirements are incomplete or a decision is theirs (ends your turn; the answer comes as their next message). List what is missing.',
    z.strictObject({ question: z.string().min(1).max(2000), missing: z.array(z.string().min(1).max(500)).optional(), options: z.array(z.string().min(1).max(500)).optional() }),
    async (_c, i) => ({ asked: i.question }),
  ),
];

const WRITE_TOOLS: Tool[] = COMMANDS.map((c) => ({
  name: c.name,
  kind: 'write' as const,
  description: c.description,
  schema: c.schema,
  run: (ctx: ToolContext, input: unknown) => runCommand(ctx.ws, c.name, input),
}));

export const ALL_TOOLS: readonly Tool[] = [...WRITE_TOOLS, ...READ_TOOLS, ...SESSION_TOOLS];

/** The tools offered in a mode: `build` all of them; `ask` (Q&A) only reading and asking. */
export function toolsFor(mode: 'build' | 'ask'): Tool[] {
  return ALL_TOOLS.filter((t) => mode === 'build' || t.kind === 'read' || t.name === ASK_USER);
}

const specs = new Map<string, ToolSpec>();

/**
 * Keeps the JSON Schema small enough for local models with short contexts: descriptions are kept
 * on the arguments themselves (depth ≤ 2) and dropped deeper (the engine's outline and edit
 * schemas describe every nested field); the input is validated in full by zod anyway.
 */
function compact(node: unknown, depth: number): unknown {
  if (Array.isArray(node)) return node.map((n) => compact(n, depth));
  if (node === null || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'description' && depth > 2) continue;
    out[k] = compact(v, k === 'properties' || k === 'items' || k === 'anyOf' || k === 'oneOf' ? depth + 1 : depth);
  }
  return out;
}

export function toolSpec(t: Tool): ToolSpec {
  let s = specs.get(t.name);
  if (s === undefined) {
    const schema = compact(z.toJSONSchema(t.schema, { io: 'input', unrepresentable: 'any' }), 0) as Record<string, unknown>;
    delete schema['$schema'];
    s = { name: t.name, description: t.description, parameters: schema };
    specs.set(t.name, s);
  }
  return s;
}

/** Runs one tool call (arguments already JSON-parsed); the input is validated against the tool's schema. */
export async function runTool(tools: readonly Tool[], ctx: ToolContext, name: string, input: unknown): Promise<unknown> {
  const t = tools.find((x) => x.name === name);
  if (t === undefined) throw new AgentError('E-UNKNOWN-TOOL', `no tool ${name} here (tools: ${tools.map((x) => x.name).join(', ')})`);
  if (t.kind !== 'write') parseInput(t.schema, input, name);
  return t.run(ctx, t.kind === 'write' ? input : parseInput(t.schema, input, name));
}
