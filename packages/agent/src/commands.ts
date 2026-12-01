/**
 * The command layer (EXT-01, ADR-0007): the only way the agent changes a model. Each command is
 * typed (zod), validates its input against the current model (ids exist, kinds match, expressions
 * parse, outlines build, edit operations apply), writes catalog objects / BPMN / manifest through
 * the existing model, engine and collab functions, and returns a structured change set. The
 * workspace decides whether it applies at once (working model) or is staged (draft from an
 * approved version), and refuses approved targets.
 *
 * Commands never run business logic: scenario results in a change set come from `checkScenario`.
 */
import { z } from 'zod';
import { checkScenario, RunSetupError, setActivityMarker, setEventTrigger, type BusinessModel } from '@bizmodel/exec';
import {
  ContractSchema,
  DateTimeText,
  DurationText,
  ElementBindingSchema,
  expressionRefs,
  ExpressionError,
  Expression,
  FieldSchema,
  FlowBindingSchema,
  FUNCTIONS,
  ID_PATTERN,
  Id,
  isModelType,
  Key,
  LocalId,
  MODEL_FORMAT,
  MODEL_SCHEMAS,
  newObjectId,
  OUTCOMES,
  parseExpression,
  RULE_KINDS,
  serializeCatalogObject,
  TransitionSchema,
  type ModelType,
} from '@bizmodel/model';
import { parseBpmn } from '@lila-modeler/engine/bpmn';
import { OutlineError, OutlineSchema, outlineToBpmn } from '@lila-modeler/engine/outline';
import { EditError, editBpmn, EditOperationsSchema, type CallTarget } from '@lila-modeler/engine/edit';
import { AgentError, parseInput } from './errors.js';
import { bpmnPath, catalogIndex, jsonText, MANIFEST, readManifest, readRaw, type FileEdit, type Files } from './files.js';
import { ASSUMPTION_STATUSES, AssumptionSchema, DECISION_STATUSES, DecisionSchema } from './notes.js';
import type { AgentWorkspace, ChangeSet } from './workspace.js';

export interface CommandContext {
  readonly files: Files;
  readonly model: BusinessModel;
  /** The person's request, recorded as provenance. */
  readonly request: string | undefined;
}

export interface CommandOutput {
  readonly edits: FileEdit[];
  readonly summary: string;
  readonly objects: string[];
  readonly details?: unknown;
  /** Runs on the model after the change (e.g. the deterministic check of a written scenario). */
  readonly inspect?: (after: BusinessModel) => unknown;
}

export interface Command<S extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly schema: S;
  run(ctx: CommandContext, input: z.output<S>): Promise<CommandOutput>;
}

function command<S extends z.ZodType>(c: Command<S>): Command<S> {
  return c;
}

/* ------------------------------------------------------------------ helpers */

const Text = z.string().min(1).max(4000);
const Name = z.string().trim().min(1).max(200);
const JsonValue = z.json();

function catalogFile(type: string, id: string): string {
  return `catalog/${type}/${id}.json`;
}

interface Found {
  readonly path: string;
  readonly type: string;
  readonly raw: Record<string, unknown>;
}

function find(ctx: CommandContext, id: string): Found | undefined {
  const path = catalogIndex(ctx.files).get(id);
  if (path === undefined) return undefined;
  const raw = readRaw(ctx.files, path);
  if (raw === undefined) return undefined;
  return { path, type: path.split('/')[1]!, raw };
}

function processIds(ctx: CommandContext): Set<string> {
  return new Set(readManifest(ctx.files).processes.map((p) => p.id));
}

/** The id for a new or existing object of `type`: given (checked) or fresh. */
function chooseId(ctx: CommandContext, type: string, given: string | undefined): { id: string; existing: Found | undefined } {
  if (given !== undefined) {
    if (!ID_PATTERN.test(given) || !given.startsWith(`${type}-`)) throw new AgentError('E-INPUT', `id ${JSON.stringify(given).slice(0, 80)} must look like ${type}-<letters, digits, ->`);
    const existing = find(ctx, given);
    if (existing !== undefined && existing.type !== type) throw new AgentError('E-INPUT', `${given} is already a ${existing.type}, not a ${type}`);
    if (existing === undefined && processIds(ctx).has(given)) throw new AgentError('E-INPUT', `${given} is already a process id`);
    return { id: given, existing };
  }
  return { id: newObjectId(type), existing: undefined };
}

function requireKind(ctx: CommandContext, id: string, type: ModelType, what: string): void {
  const o = ctx.model.catalog.get(id);
  if (o === undefined) throw new AgentError('E-INPUT', `${what} ${id} does not exist`);
  if (o.type !== type) throw new AgentError('E-INPUT', `${what} ${id} is a ${o.type}, not a ${type}`);
}

function requireProcess(ctx: CommandContext, id: string, what = 'process'): void {
  if (!processIds(ctx).has(id)) throw new AgentError('E-INPUT', `${what} ${id} does not exist (processes: ${[...processIds(ctx)].join(', ') || 'none'})`);
}

/** Envelope fields, revision bump and provenance; then a full schema check. */
function finish(ctx: CommandContext, type: string, raw: Record<string, unknown>, existing: Found | undefined): FileEdit {
  const prevRevision = typeof existing?.raw['revision'] === 'number' ? (existing.raw['revision'] as number) : 0;
  raw['revision'] = prevRevision + 1;
  raw['modelFormat'] = MODEL_FORMAT;
  if (ctx.request !== undefined && ctx.request.trim() !== '') raw['provenance'] = { by: 'assistant', request: ctx.request.trim().slice(0, 300) };
  const schema = isModelType(type) ? MODEL_SCHEMAS[type] : type === 'assumption' ? AssumptionSchema : type === 'decision' ? DecisionSchema : undefined;
  if (schema === undefined) throw new AgentError('E-INPUT', `unknown object type ${type}`);
  const r = (schema as z.ZodType).safeParse(raw);
  if (!r.success) {
    throw new AgentError('E-INPUT', `the ${type} would not be valid: ${r.error.issues.slice(0, 6).map((i) => `${i.path.join('.') || '(object)'}: ${i.message}`).join('; ')}`);
  }
  // Without the revision bump the change set would show a change where there is none.
  if (existing !== undefined) {
    const original = readRaw(ctx.files, existing.path) ?? {};
    const before = { ...original, revision: 0, provenance: null };
    const after = { ...raw, revision: 0, provenance: null };
    if (JSON.stringify(before) === JSON.stringify(after)) return { path: existing.path, text: ctx.files[existing.path]! };
  }
  return { path: catalogFile(type, raw['id'] as string), text: serializeCatalogObject(raw) };
}

/** A new object's raw JSON with the envelope first. */
function fresh(type: string, id: string, name: string, rest: Record<string, unknown>): Record<string, unknown> {
  return { type, id, name, revision: 1, modelFormat: MODEL_FORMAT, ...rest };
}

function setIf(raw: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) raw[key] = value;
}

const EXPRESSION_NAMES: ReadonlySet<string> = new Set(['case', 'record', 'it', 'result', 'message']);

/** Checks an expression parses and that every `@id` it names is a rule or an entity of the model. */
function checkExpression(ctx: CommandContext, expr: string, where: string, extra: ReadonlySet<string> = new Set()): void {
  let ast;
  try {
    ast = parseExpression(expr);
  } catch (e) {
    if (e instanceof ExpressionError) throw new AgentError('E-INPUT', `${where}: ${e.code}: ${e.message}`);
    throw e;
  }
  const refs = expressionRefs(ast);
  for (const fn of refs.functions) if (!FUNCTIONS.includes(fn)) throw new AgentError('E-INPUT', `${where}: unknown function ${fn} (functions: ${FUNCTIONS.join(', ')})`);
  for (const name of refs.names) if (!EXPRESSION_NAMES.has(name)) throw new AgentError('E-INPUT', `${where}: unknown name ${name} (names: case, record, it, result, message)`);
  for (const id of refs.ids) {
    const o = ctx.model.catalog.get(id);
    if (extra.has(id)) continue;
    if (o === undefined) throw new AgentError('E-INPUT', `${where}: @${id} does not exist`);
    if (o.type !== 'rule' && o.type !== 'entity') throw new AgentError('E-INPUT', `${where}: @${id} is a ${o.type}; expressions name rules and entities`);
  }
}

function moduleOrThrow(ctx: CommandContext, module: string | undefined, existing: Found | undefined, what: string): string {
  const current = existing?.raw['module'] as string | undefined;
  if (module !== undefined && current !== undefined && module !== current) throw new AgentError('E-INPUT', `${what} belongs to ${current}; moving objects between modules is not supported`);
  const m = module ?? current;
  if (m === undefined) throw new AgentError('E-INPUT', `${what}: name its module`);
  requireKind(ctx, m, 'module', 'module');
  return m;
}

function mergeByKey<T extends Record<string, unknown>>(current: readonly T[], given: readonly T[] | undefined, remove: readonly string[] | undefined, key: string): T[] {
  let out = [...current];
  for (const g of given ?? []) {
    const i = out.findIndex((c) => c[key] === g[key]);
    if (i === -1) out.push(g);
    else out[i] = g;
  }
  if (remove !== undefined) out = out.filter((c) => !remove.includes(c[key] as string));
  return out;
}

function addUnique(current: readonly string[], add: readonly string[] | undefined, remove?: readonly string[]): string[] {
  const out = [...current];
  for (const a of add ?? []) if (!out.includes(a)) out.push(a);
  return remove === undefined ? out : out.filter((x) => !remove.includes(x));
}

interface ElementInfo {
  id: string;
  name: string;
  type: string;
}
interface FlowInfo {
  id: string;
  from: string;
  to: string;
  name: string;
  default: boolean;
}

/** Elements and the flows out of gateways (the ones a binding can give conditions), from the BPMN. */
async function describeBpmn(xml: string): Promise<{ elements: ElementInfo[]; gatewayFlows: FlowInfo[] }> {
  const parsed = await parseBpmn(xml);
  const types = parsed.types ?? {};
  const elements = Object.entries(parsed.ir.nodes).map(([id, n]) => ({ id, name: n.name, type: (types[id] ?? n.type).replace(/^bpmn:/, '') }));
  const gateways = new Set(elements.filter((e) => /Gateway$/.test(e.type)).map((e) => e.id));
  const gatewayFlows = Object.entries(parsed.ir.flows)
    .filter(([, f]) => gateways.has(f.from))
    .map(([id, f]) => ({ id, from: f.from, to: f.to, name: f.name, default: f.isDefault }));
  return { elements, gatewayFlows };
}

function slugOf(ctx: CommandContext, idOrSlug: string): string {
  const m = readManifest(ctx.files);
  const p = m.processes.find((x) => x.id === idOrSlug) ?? m.processes.find((x) => x.slug === idOrSlug);
  if (p === undefined) throw new AgentError('E-INPUT', `process ${idOrSlug} does not exist`);
  return p.slug;
}

function callTargets(ctx: CommandContext, self: { slug: string; processId: string; name: string }): Map<string, CallTarget> {
  const out = new Map<string, CallTarget>();
  for (const p of readManifest(ctx.files).processes) {
    const info = ctx.model.processes.get(p.id);
    out.set(p.slug, { processId: info?.bpmnProcessId ?? p.model?.id, name: p.name });
  }
  out.set(self.slug, { processId: self.processId, name: self.name, self: true });
  return out;
}

function engineIssues(e: OutlineError | EditError): string {
  return e.issues
    .slice(0, 8)
    .map((i) => `${'op' in i && i.op !== null ? `op ${i.op} ` : ''}${i.path}: ${i.message}`)
    .join('; ');
}

/* ----------------------------------------------------------------- commands */

const upsertModule = command({
  name: 'upsert_module',
  description: 'Create a module (a business capability, e.g. "Authentication & Users") or extend one: rename, describe, set or add the modules it depends on. Objects of a module may reference only its own and its dependencies\' objects.',
  schema: z.strictObject({
    id: Id.optional().describe('module-<name>. Omit to create one with a fresh id.'),
    name: Name.optional(),
    description: Text.optional(),
    dependencies: z.array(Id).optional().describe('Replaces the dependency list.'),
    addDependencies: z.array(Id).optional().describe('Adds to the dependency list.'),
  }),
  async run(ctx, input) {
    const { id, existing } = chooseId(ctx, 'module', input.id);
    if (existing === undefined && input.name === undefined) throw new AgentError('E-INPUT', 'a new module needs a name');
    for (const d of [...(input.dependencies ?? []), ...(input.addDependencies ?? [])]) {
      if (d === id) throw new AgentError('E-INPUT', 'a module cannot depend on itself');
      requireKind(ctx, d, 'module', 'dependency');
    }
    const raw = existing?.raw ?? fresh('module', id, input.name!, { dependencies: [] });
    setIf(raw, 'name', input.name);
    setIf(raw, 'description', input.description);
    const current = (raw['dependencies'] as string[] | undefined) ?? [];
    raw['dependencies'] = addUnique(input.dependencies ?? current, input.addDependencies);
    return { edits: [finish(ctx, 'module', raw, existing)], summary: `${existing ? 'updated' : 'created'} module ${id}`, objects: [id] };
  },
});

const upsertEntity = command({
  name: 'upsert_entity',
  description:
    'Create an entity (a kind of business record, e.g. User) or extend one: fields are merged by key (same key replaces, new key adds), removeFields drops some. Field types: text, number, decimal (money), boolean, date, enum (with values), reference (with reference.entity). `state` is reserved for the state machine. businessId is a required, unique text field used as the record id.',
  schema: z.strictObject({
    id: Id.optional().describe('entity-<name>.'),
    module: Id.optional().describe('Owning module (required for a new entity).'),
    name: Name.optional(),
    description: Text.optional(),
    businessId: Key.optional(),
    fields: z.array(FieldSchema).optional(),
    removeFields: z.array(Key).optional(),
    validations: z.array(Id).optional().describe('Validation rules checked on every create and update (added).'),
    removeValidations: z.array(Id).optional(),
  }),
  async run(ctx, input) {
    const { id, existing } = chooseId(ctx, 'entity', input.id);
    const module = moduleOrThrow(ctx, input.module, existing, `entity ${id}`);
    if (existing === undefined && (input.name === undefined || input.fields === undefined)) throw new AgentError('E-INPUT', 'a new entity needs a name and fields');
    for (const f of input.fields ?? []) {
      if (f.reference !== undefined && f.reference.entity !== id) requireKind(ctx, f.reference.entity, 'entity', `field ${f.key} references`);
    }
    for (const v of input.validations ?? []) requireKind(ctx, v, 'rule', 'validation');
    const raw = existing?.raw ?? fresh('entity', id, input.name!, { module, fields: [], validations: [] });
    setIf(raw, 'name', input.name);
    setIf(raw, 'description', input.description);
    setIf(raw, 'businessId', input.businessId);
    raw['fields'] = mergeByKey((raw['fields'] as Record<string, unknown>[]) ?? [], input.fields as Record<string, unknown>[] | undefined, input.removeFields, 'key');
    raw['validations'] = addUnique((raw['validations'] as string[] | undefined) ?? [], input.validations, input.removeValidations);
    return { edits: [finish(ctx, 'entity', raw, existing)], summary: `${existing ? 'updated' : 'created'} entity ${id} (${(raw['fields'] as unknown[]).length} fields)`, objects: [id] };
  },
});

const upsertMachine = command({
  name: 'upsert_state_machine',
  description:
    'Create the state machine (lifecycle) of an entity, or extend it: states are added, transitions merged by id (same id replaces), removeTransitions drops some. A transition has id, from (list of states), to, an optional guard rule (condition or validation) and actions ({set, value} field updates). One machine per entity.',
  schema: z.strictObject({
    id: Id.optional().describe('state-machine-<entity name>.'),
    module: Id.optional(),
    entity: Id.optional(),
    name: Name.optional(),
    description: Text.optional(),
    initial: LocalId.optional(),
    states: z.array(LocalId).optional().describe('States to add (for a new machine: all of them).'),
    terminal: z.array(LocalId).optional().describe('Replaces the terminal (final) states.'),
    transitions: z.array(TransitionSchema).optional(),
    removeTransitions: z.array(LocalId).optional(),
  }),
  async run(ctx, input) {
    const { id, existing } = chooseId(ctx, 'state-machine', input.id);
    const module = moduleOrThrow(ctx, input.module, existing, `state machine ${id}`);
    if (existing === undefined && (input.entity === undefined || input.name === undefined || input.initial === undefined || input.states === undefined)) {
      throw new AgentError('E-INPUT', 'a new state machine needs entity, name, initial and states');
    }
    const entity = input.entity ?? (existing!.raw['entity'] as string);
    requireKind(ctx, entity, 'entity', 'entity');
    if (existing !== undefined && input.entity !== undefined && input.entity !== existing.raw['entity']) throw new AgentError('E-INPUT', 'a state machine stays with its entity');
    const other = [...ctx.model.catalog.machines.values()].find((m) => m.entity === entity && m.id !== id);
    if (other !== undefined) throw new AgentError('E-INPUT', `entity ${entity} already has a state machine (${other.id}); extend that one`);
    for (const t of input.transitions ?? []) {
      if (t.guard !== undefined) requireKind(ctx, t.guard, 'rule', `transition ${t.id} guard`);
      for (const a of t.actions) checkExpression(ctx, a.value, `transition ${t.id} action ${a.set}`);
    }
    const raw = existing?.raw ?? fresh('state-machine', id, input.name!, { module, entity, initial: input.initial, states: [], terminal: [], transitions: [] });
    setIf(raw, 'name', input.name);
    setIf(raw, 'description', input.description);
    setIf(raw, 'initial', input.initial);
    raw['states'] = addUnique((raw['states'] as string[]) ?? [], input.states);
    setIf(raw, 'terminal', input.terminal);
    raw['transitions'] = mergeByKey((raw['transitions'] as Record<string, unknown>[]) ?? [], input.transitions as Record<string, unknown>[] | undefined, input.removeTransitions, 'id');
    const states = new Set(raw['states'] as string[]);
    for (const s of [raw['initial'] as string, ...((raw['terminal'] as string[]) ?? [])]) if (!states.has(s)) throw new AgentError('E-INPUT', `state ${s} is not one of the states`);
    for (const t of raw['transitions'] as { id: string; from: string[]; to: string }[]) {
      for (const s of [...t.from, t.to]) if (!states.has(s)) throw new AgentError('E-INPUT', `transition ${t.id}: state ${s} is not one of the states`);
    }
    return { edits: [finish(ctx, 'state-machine', raw, existing)], summary: `${existing ? 'updated' : 'created'} state machine ${id} for ${entity}`, objects: [id] };
  },
});

const upsertRule = command({
  name: 'upsert_rule',
  description:
    'Create or change a rule. kind: validation (must be true or the step fails), condition (a gateway or guard test), calculation (a value), invariant (checked after every step, scoped to an entity\'s records). Expressions use case.<field>, record.<field> (entity-scoped), @rule-<id> and @entity-<id>, lookup(@entity-x, id), exists(), sum(), len(), lower(), trim(), contains(), and/or/not, == != < <= > >=, in [..]. Give explanation (what it says) and rationale (why it exists: the requirement or policy). checkOnSave adds a validation rule to its entity\'s checks on every create/update.',
  schema: z.strictObject({
    id: Id.optional().describe('rule-<name>.'),
    module: Id.optional(),
    name: Name.optional(),
    kind: z.enum(RULE_KINDS).optional(),
    expression: Expression.optional(),
    entity: Id.optional().describe('For validation/invariant rules evaluated per record (record.<field>).'),
    explanation: Text.optional(),
    rationale: Text.optional(),
    checkOnSave: z.boolean().optional(),
  }),
  async run(ctx, input) {
    const { id, existing } = chooseId(ctx, 'rule', input.id);
    const module = moduleOrThrow(ctx, input.module, existing, `rule ${id}`);
    if (existing === undefined && (input.name === undefined || input.kind === undefined || input.expression === undefined)) throw new AgentError('E-INPUT', 'a new rule needs name, kind and expression');
    if (input.entity !== undefined) requireKind(ctx, input.entity, 'entity', 'entity');
    const raw = existing?.raw ?? fresh('rule', id, input.name!, { module, kind: input.kind, expression: input.expression });
    for (const k of ['name', 'kind', 'expression', 'entity', 'explanation', 'rationale'] as const) setIf(raw, k, input[k]);
    checkExpression(ctx, raw['expression'] as string, `rule ${id}`, new Set([id]));
    const edits = [finish(ctx, 'rule', raw, existing)];
    if (input.checkOnSave === true) {
      const entityId = raw['entity'] as string | undefined;
      if (entityId === undefined || raw['kind'] !== 'validation') throw new AgentError('E-INPUT', 'checkOnSave needs a validation rule with an entity');
      const ent = find(ctx, entityId)!;
      const validations = (ent.raw['validations'] as string[] | undefined) ?? [];
      if (!validations.includes(id)) {
        ent.raw['validations'] = [...validations, id];
        edits.push(finish(ctx, 'entity', ent.raw, ent));
      }
    }
    return { edits, summary: `${existing ? 'updated' : 'created'} ${raw['kind'] as string} rule ${id}`, objects: edits.map((e) => e.path.split('/')[2]!.replace(/\.json$/, '')) };
  },
});

const createProcess = command({
  name: 'create_process',
  description:
    'Create a process from an outline (ordered steps; a step id is the BPMN element id used by bindings). Step types: task (default), userTask, serviceTask, businessRuleTask, callActivity, xor/and/or gateways (with branches: {label, to | end, default}), end: true on the last step of a path. calls maps a callActivity step id to the process id it calls. Also creates the process binding (owned by module). Returns the elements and the ids of the flows out of gateways (bind their conditions with bind_process).',
  schema: z.strictObject({
    id: Id.optional().describe('process-<slug>.'),
    module: Id,
    name: Name,
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
    outline: OutlineSchema,
    calls: z.record(z.string().min(1), Id).optional().describe('callActivity step id → called process id.'),
  }),
  async run(ctx, input) {
    requireKind(ctx, input.module, 'module', 'module');
    const slug = input.slug ?? (input.id !== undefined ? input.id.replace(/^process-/, '') : input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60));
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) throw new AgentError('E-INPUT', 'give the process a slug of lowercase letters, digits and -');
    const id = input.id ?? `process-${slug}`;
    if (!ID_PATTERN.test(id) || !id.startsWith('process-')) throw new AgentError('E-INPUT', `process id ${id} must look like process-<slug>`);
    const manifest = readManifest(ctx.files);
    if (manifest.processes.some((p) => p.id === id || p.slug === slug)) throw new AgentError('E-INPUT', `a process with id ${id} or slug ${slug} exists; use edit_process to change it`);
    if (find(ctx, id) !== undefined) throw new AgentError('E-INPUT', `${id} is already a catalog object id`);
    const bindingId = `process-binding-${slug}`;
    if (find(ctx, bindingId) !== undefined) throw new AgentError('E-INPUT', `${bindingId} exists already`);
    const bpmnId = `Process_${slug.split('-').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('')}`;
    let xml: string;
    try {
      xml = (await outlineToBpmn(input.outline, { processId: bpmnId })).xml;
    } catch (e) {
      if (e instanceof OutlineError) throw new AgentError('E-INPUT', `outline: ${engineIssues(e)}`);
      throw e;
    }
    const calls = Object.entries(input.calls ?? {});
    if (calls.length > 0) {
      for (const [, target] of calls) requireProcess(ctx, target, 'called process');
      try {
        const edited = await editBpmn(
          xml,
          calls.map(([step, target]) => ({ op: 'setCalledProcess', id: step, process: slugOf(ctx, target) })),
          { layout: false, callTargets: callTargets(ctx, { slug, processId: bpmnId, name: input.name }) },
        );
        xml = edited.xml;
      } catch (e) {
        if (e instanceof EditError) throw new AgentError('E-INPUT', `calls: ${engineIssues(e)}`);
        throw e;
      }
    }
    manifest.processes.push({ id, slug, name: input.name, model: { id: bpmnId, name: 'model.bpmn', revision: 1 }, scenarioRevisions: {} });
    const binding = fresh('process-binding', bindingId, input.name, { module: input.module, process: id, contract: { inputs: [], outputs: [] }, elements: {}, flows: {} });
    const bpmn = `processes/${slug}/model.bpmn`;
    const info = await describeBpmn(xml);
    return {
      edits: [{ path: MANIFEST, text: jsonText(manifest) }, { path: bpmn, text: xml }, finish(ctx, 'process-binding', binding, undefined)],
      summary: `created process ${id} (${info.elements.length} elements) with binding ${bindingId} in ${input.module}`,
      objects: [id, bindingId],
      details: { process: id, binding: bindingId, bpmnProcessId: bpmnId, ...info },
    };
  },
});

const editProcess = command({
  name: 'edit_process',
  description:
    'Change a process with edit operations (add a step after/between, connect, remove, rename, setType, setCalledProcess {id, process: <process id>}, lanes, annotations). Removing a step or flow also removes its binding entry. Returns the elements and gateway flows after the edit.',
  schema: z.strictObject({
    process: Id,
    operations: EditOperationsSchema,
    layout: z.boolean().optional().describe('Lay the diagram out again (default true).'),
  }),
  async run(ctx, input) {
    requireProcess(ctx, input.process);
    const entry = readManifest(ctx.files).processes.find((p) => p.id === input.process)!;
    const path = bpmnPath(entry);
    const xml = ctx.files[path];
    if (xml === undefined) throw new AgentError('E-STATE', `the BPMN of ${input.process} is missing`);
    const ops = input.operations.map((op) => (op.op === 'setCalledProcess' && op.process !== null ? { ...op, process: slugOf(ctx, op.process) } : op));
    const info = ctx.model.processes.get(input.process);
    let edited;
    try {
      edited = await editBpmn(xml, ops, {
        layout: input.layout ?? true,
        processId: info?.bpmnProcessId,
        callTargets: callTargets(ctx, { slug: entry.slug, processId: info?.bpmnProcessId ?? entry.model.id, name: entry.name }),
      });
    } catch (e) {
      if (e instanceof EditError) throw new AgentError('E-INPUT', `operations: ${engineIssues(e)}`);
      throw e;
    }
    const binding = ctx.model.catalog.bindingOf(input.process);
    const removed = new Set(edited.removed);
    // A removed step or flow takes its binding entry with it, in the same change set.
    const edits: FileEdit[] = [{ path, text: edited.xml }];
    const cleaned: string[] = [];
    const found = binding === undefined ? undefined : find(ctx, binding.id);
    if (found !== undefined) {
      const raw = structuredClone(found.raw);
      for (const key of ['elements', 'flows'] as const) {
        const entries = raw[key];
        if (entries === null || typeof entries !== 'object') continue;
        for (const id of Object.keys(entries)) {
          if (removed.has(id)) {
            delete (entries as Record<string, unknown>)[id];
            cleaned.push(id);
          }
        }
      }
      if (cleaned.length > 0) edits.push(finish(ctx, 'process-binding', raw, found));
    }
    return {
      edits,
      summary: `edited process ${input.process}: ${edited.changes.map((c) => c.message).join('; ')}${cleaned.length === 0 ? '' : `; removed binding entries of ${cleaned.join(', ')}`}`,
      objects: cleaned.length === 0 ? [input.process] : [input.process, binding!.id],
      details: { changes: edited.changes.map((c) => c.message), removed: edited.removed, cleanedBindingEntries: cleaned, notes: edited.notes, ...(await describeBpmn(edited.xml)) },
    };
  },
});

const setMarker = command({
  name: 'set_activity_marker',
  description:
    'Put a loop or multi-instance marker on a task or call activity of a process (or remove it): loop (repeat while a condition rule holds; bind loop.condition and give loopMaximum), sequential or parallel (one instance per item of a case list; bind multiInstance.collection), none.',
  schema: z.strictObject({
    process: Id,
    element: z.string().min(1).max(100),
    marker: z.enum(['none', 'loop', 'sequential', 'parallel']),
    loopMaximum: z.int().min(1).max(10000).optional().describe('loop only: the most iterations.'),
  }),
  async run(ctx, input) {
    requireProcess(ctx, input.process);
    const entry = readManifest(ctx.files).processes.find((p) => p.id === input.process)!;
    const path = bpmnPath(entry);
    const xml = ctx.files[path];
    if (xml === undefined) throw new AgentError('E-STATE', `the BPMN of ${input.process} is missing`);
    if (input.loopMaximum !== undefined && input.marker !== 'loop') throw new AgentError('E-INPUT', 'loopMaximum is only for a loop marker');
    let out: string;
    try {
      out = await setActivityMarker(xml, input.element, input.marker, input.loopMaximum === undefined ? {} : { loopMaximum: input.loopMaximum });
    } catch (e) {
      throw new AgentError('E-INPUT', (e as Error).message);
    }
    const what = input.marker === 'none' ? 'removed the marker of' : `set a ${input.marker}${input.marker === 'loop' ? '' : ' multi-instance'} marker on`;
    return { edits: [{ path, text: out }], summary: `${what} ${input.element} in ${input.process}`, objects: [input.process] };
  },
});

const setTrigger = command({
  name: 'set_event_trigger',
  description:
    'Make a start, end or intermediate event of a process a message event (trigger: message, with the message name: a message start event starts the process when that message is sent; a message end or throw event sends it) or a plain event again (trigger: none). Bind message correlation, payload or outputs with bind_process.',
  schema: z.strictObject({
    process: Id,
    element: z.string().min(1).max(100),
    trigger: z.enum(['none', 'message']),
    message: z.string().min(1).max(200).optional(),
  }),
  async run(ctx, input) {
    requireProcess(ctx, input.process);
    const entry = readManifest(ctx.files).processes.find((p) => p.id === input.process)!;
    const path = bpmnPath(entry);
    const xml = ctx.files[path];
    if (xml === undefined) throw new AgentError('E-STATE', `the BPMN of ${input.process} is missing`);
    let out: string;
    try {
      out = await setEventTrigger(xml, input.element, input.trigger, input.message);
    } catch (e) {
      throw new AgentError('E-INPUT', (e as Error).message);
    }
    const what = input.trigger === 'none' ? `made ${input.element} a plain event` : `made ${input.element} a message event (“${input.message}”)`;
    return { edits: [{ path, text: out }], summary: `${what} in ${input.process}`, objects: [input.process] };
  },
});

const ACTION_REFS = { entity: 'entity', machine: 'state-machine', rule: 'rule' } as const;

const bindProcess = command({
  name: 'bind_process',
  description:
    'Say what a process does when it runs (its binding): per element id, actions (create/read/update/delete a record, transition a state machine, calculate, validate a rule, humanInput, externalCall — simulated, never real — or fail with a code), a call {process, inputs, outputs} on a call activity, transaction: true to roll back on failure; on timer events timer {duration: "P3D"} or {date: <expression>}; on message events, send and receive tasks message {name, correlation, payload | outputs}; on marked activities loop {condition, maximum} or multiInstance {collection, as, output}; per gateway flow id, a condition rule ({condition, negate}); the contract (inputs/outputs). Elements and flows given replace those entries; others stay.',
  schema: z.strictObject({
    process: Id,
    module: Id.optional(),
    contract: ContractSchema.optional(),
    transaction: z.boolean().optional(),
    start: z.string().min(1).optional(),
    elements: z.record(z.string().min(1), ElementBindingSchema).optional(),
    removeElements: z.array(z.string().min(1)).optional(),
    flows: z.record(z.string().min(1), FlowBindingSchema).optional(),
    removeFlows: z.array(z.string().min(1)).optional(),
  }),
  async run(ctx, input) {
    requireProcess(ctx, input.process);
    const proc = ctx.model.processes.get(input.process);
    if (proc === undefined) throw new AgentError('E-STATE', `process ${input.process} could not be read`);
    const current = ctx.model.catalog.bindingOf(input.process);
    const existing = current === undefined ? undefined : find(ctx, current.id);
    for (const [el, b] of Object.entries(input.elements ?? {})) {
      if (proc.graph.nodes[el] === undefined) throw new AgentError('E-INPUT', `${el} is not an element of ${input.process} (elements: ${Object.keys(proc.graph.nodes).join(', ')})`);
      if (b.loop !== undefined) requireKind(ctx, b.loop.condition, 'rule', `${el}: loop condition`);
      for (const x of [b.timer?.date, b.message?.correlation, ...Object.values(b.message?.payload ?? {}), ...Object.values(b.message?.outputs ?? {}), b.multiInstance?.collection, b.multiInstance?.output?.value]) {
        if (x !== undefined) checkExpression(ctx, x, `${el}: timer, message or multi-instance expression`);
      }
      for (const a of b.actions) {
        for (const [k, type] of Object.entries(ACTION_REFS)) {
          const v = (a as Record<string, unknown>)[k];
          if (typeof v === 'string') requireKind(ctx, v, type, `${el}: ${a.kind} ${k}`);
        }
        if (a.kind === 'transition') {
          const m = ctx.model.catalog.machines.get(a.machine)!;
          if (!m.transitions.some((t) => t.id === a.transition)) throw new AgentError('E-INPUT', `${el}: ${a.machine} has no transition ${a.transition} (has: ${m.transitions.map((t) => t.id).join(', ')})`);
        }
        const exprs = [
          ...('values' in a && a.values !== undefined ? Object.values(a.values) : []),
          ...('request' in a && a.request !== undefined ? Object.values(a.request) : []),
          ...('id' in a && typeof a.id === 'string' ? [a.id] : []),
          ...('expression' in a && typeof a.expression === 'string' ? [a.expression] : []),
        ];
        for (const x of exprs) checkExpression(ctx, x, `${el}: ${a.kind}`);
      }
      if (b.call !== undefined) {
        requireProcess(ctx, b.call.process, `${el}: called process`);
        if (!/CallActivity$/.test(proc.types[el] ?? '')) throw new AgentError('E-INPUT', `${el} is not a call activity; only call activities call processes`);
        for (const x of [...Object.values(b.call.inputs), ...Object.values(b.call.outputs)]) checkExpression(ctx, x, `${el}: call mapping`);
      }
    }
    for (const [flow, f] of Object.entries(input.flows ?? {})) {
      const fl = proc.graph.flows[flow];
      if (fl === undefined) throw new AgentError('E-INPUT', `${flow} is not a flow of ${input.process}`);
      if (!/Gateway$/.test(proc.types[fl.from] ?? '')) throw new AgentError('E-INPUT', `${flow} does not leave a gateway; only gateway flows have conditions`);
      requireKind(ctx, f.condition, 'rule', `${flow} condition`);
    }
    const id = current?.id ?? `process-binding-${proc.slug}`;
    const module = moduleOrThrow(ctx, input.module, existing, `binding of ${input.process}`);
    const raw = existing?.raw ?? fresh('process-binding', id, proc.name, { module, process: input.process, contract: { inputs: [], outputs: [] }, elements: {}, flows: {} });
    setIf(raw, 'contract', input.contract);
    setIf(raw, 'transaction', input.transaction);
    setIf(raw, 'start', input.start);
    const elements = { ...((raw['elements'] as Record<string, unknown>) ?? {}), ...(input.elements ?? {}) };
    for (const r of input.removeElements ?? []) delete elements[r];
    const flows = { ...((raw['flows'] as Record<string, unknown>) ?? {}), ...(input.flows ?? {}) };
    for (const r of input.removeFlows ?? []) delete flows[r];
    raw['elements'] = elements;
    raw['flows'] = flows;
    return { edits: [finish(ctx, 'process-binding', raw, existing)], summary: `bound ${input.process}: ${Object.keys(input.elements ?? {}).length} element(s), ${Object.keys(input.flows ?? {}).length} flow(s)`, objects: [id] };
  },
});

const upsertScenario = command({
  name: 'upsert_scenario',
  description:
    'Create or change a scenario: a concrete case of a process with its initial records (initialStore: entity id → records, `state` allowed), inputs, simulated human responses and external responses (by action key, in order), and the expected outcome (completed | failed with failureCode | invariant-violated | step-limit; visited element ids; final case values; store: entity → record id → fields, null = must not exist). The change set reports whether the engine meets the expectation.',
  schema: z.strictObject({
    id: Id.optional().describe('scenario-<name>.'),
    module: Id.optional().describe('Default: the module of the process binding.'),
    process: Id.optional(),
    name: Name.optional(),
    description: Text.optional(),
    initialStore: z.record(Id, z.array(z.record(z.string(), JsonValue))).optional(),
    inputs: z.record(Key, JsonValue).optional(),
    humanResponses: z.record(Key, z.array(z.record(z.string(), JsonValue))).optional(),
    externalResponses: z.record(Key, z.array(JsonValue)).optional(),
    maxSteps: z.int().min(1).max(100000).optional(),
    startAt: DateTimeText.optional().describe('Simulated clock start (UTC), default 2000-01-01T00:00:00Z.'),
    durations: z.record(z.string().min(1), z.array(DurationText)).optional().describe('Task element id → simulated time per visit (ISO durations like P3D).'),
    messages: z
      .array(z.strictObject({ name: z.string().min(1).max(200), at: z.string().optional(), correlation: JsonValue.optional(), payload: z.record(Key, JsonValue).optional() }))
      .optional()
      .describe('Messages that arrive from outside at a moment of the simulated clock (at: a duration after the start or a UTC date-time).'),
    expected: z
      .strictObject({
        outcome: z.enum(OUTCOMES),
        failureCode: z.string().optional(),
        visited: z.array(z.string()).optional(),
        case: z.record(z.string(), JsonValue).optional(),
        store: z.record(Id, z.record(z.string(), z.record(z.string(), JsonValue).nullable())).optional(),
      })
      .optional(),
  }),
  async run(ctx, input) {
    const { id, existing } = chooseId(ctx, 'scenario', input.id);
    const process = input.process ?? (existing?.raw['process'] as string | undefined);
    if (process === undefined || (existing === undefined && input.name === undefined)) throw new AgentError('E-INPUT', 'a new scenario needs a process and a name');
    requireProcess(ctx, process);
    const bindingModule = ctx.model.catalog.bindingOf(process)?.module;
    const module = moduleOrThrow(ctx, input.module ?? (existing === undefined ? bindingModule : undefined), existing, `scenario ${id}`);
    for (const e of Object.keys(input.initialStore ?? {})) requireKind(ctx, e, 'entity', 'initialStore entity');
    for (const e of Object.keys(input.expected?.store ?? {})) requireKind(ctx, e, 'entity', 'expected store entity');
    const raw = existing?.raw ?? fresh('scenario', id, input.name!, { module, process });
    for (const k of ['name', 'description', 'process', 'initialStore', 'inputs', 'humanResponses', 'externalResponses', 'maxSteps', 'startAt', 'durations', 'messages', 'expected'] as const) setIf(raw, k, input[k]);
    return {
      edits: [finish(ctx, 'scenario', raw, existing)],
      summary: `${existing ? 'updated' : 'created'} scenario ${id} of ${process}`,
      objects: [id],
      inspect: (after) => ({ check: scenarioCheck(after, id) }),
    };
  },
});

/** The engine's verdict on one stored scenario, compact. */
export function scenarioCheck(model: BusinessModel, id: string): { passed: boolean; outcome: string; failureCode: string | null; mismatches: readonly string[] } {
  try {
    const c = checkScenario(model, id);
    return { passed: c.passed, outcome: c.result.outcome, failureCode: c.result.failure?.code ?? null, mismatches: c.mismatches.slice(0, 8) };
  } catch (e) {
    const message = e instanceof RunSetupError ? `${e.code}: ${e.message}` : (e as Error).message;
    return { passed: false, outcome: 'setup-error', failureCode: e instanceof RunSetupError ? e.code : null, mismatches: [message] };
  }
}

function checkAbout(ctx: CommandContext, about: readonly string[] | undefined): void {
  for (const a of about ?? []) {
    if (ctx.model.catalog.get(a) === undefined && !processIds(ctx).has(a) && find(ctx, a) === undefined) throw new AgentError('E-INPUT', `about: ${a} does not exist`);
  }
}

const recordAssumption = command({
  name: 'record_assumption',
  description: 'Record (or update) an assumption you made because the requirements did not say, so the person can confirm or reject it later. status: open (default), confirmed, rejected. about: ids of the objects it affects.',
  schema: z.strictObject({
    id: Id.optional().describe('assumption-<name>.'),
    module: Id.optional(),
    name: Name.optional(),
    statement: Text.optional(),
    about: z.array(z.string().min(1).max(100)).optional(),
    status: z.enum(ASSUMPTION_STATUSES).optional(),
  }),
  async run(ctx, input) {
    const { id, existing } = chooseId(ctx, 'assumption', input.id);
    if (existing === undefined && input.statement === undefined) throw new AgentError('E-INPUT', 'a new assumption needs a statement');
    if (input.module !== undefined) requireKind(ctx, input.module, 'module', 'module');
    checkAbout(ctx, input.about);
    const raw = existing?.raw ?? fresh('assumption', id, input.name ?? input.statement!.slice(0, 80), { statement: input.statement, status: 'open', about: [] });
    for (const k of ['module', 'name', 'statement', 'about', 'status'] as const) setIf(raw, k, input[k]);
    return { edits: [finish(ctx, 'assumption', raw, existing)], summary: `${existing ? 'updated' : 'recorded'} assumption ${id} (${raw['status'] as string})`, objects: [id] };
  },
});

const recordDecision = command({
  name: 'record_decision',
  description: 'Record an open decision (a question the requirements leave open, with options), or resolve one (status: resolved + resolution). about: ids of the objects it affects.',
  schema: z.strictObject({
    id: Id.optional().describe('decision-<name>.'),
    module: Id.optional(),
    name: Name.optional(),
    question: Text.optional(),
    options: z.array(z.string().min(1).max(500)).optional(),
    about: z.array(z.string().min(1).max(100)).optional(),
    status: z.enum(DECISION_STATUSES).optional(),
    resolution: Text.optional(),
  }),
  async run(ctx, input) {
    const { id, existing } = chooseId(ctx, 'decision', input.id);
    if (existing === undefined && input.question === undefined) throw new AgentError('E-INPUT', 'a new decision needs its question');
    if (input.module !== undefined) requireKind(ctx, input.module, 'module', 'module');
    checkAbout(ctx, input.about);
    const raw = existing?.raw ?? fresh('decision', id, input.name ?? input.question!.slice(0, 80), { question: input.question, options: [], status: 'open', about: [] });
    for (const k of ['module', 'name', 'question', 'options', 'about', 'status', 'resolution'] as const) setIf(raw, k, input[k]);
    return { edits: [finish(ctx, 'decision', raw, existing)], summary: `${existing ? 'updated' : 'recorded'} decision ${id} (${raw['status'] as string})`, objects: [id] };
  },
});

const removeObject = command({
  name: 'remove_object',
  description: 'Remove a catalog object (entity, rule, state machine, binding, scenario, assumption, decision, module) by id. Whatever still references it is reported as introduced validation errors.',
  schema: z.strictObject({ id: Id }),
  async run(ctx, input) {
    const f = find(ctx, input.id);
    if (f === undefined) throw new AgentError('E-INPUT', `${input.id} is not a catalog object (processes are changed with edit_process)`);
    return { edits: [{ path: f.path, text: null }], summary: `removed ${f.type} ${input.id}`, objects: [input.id] };
  },
});

export const COMMANDS: readonly Command[] = [
  upsertModule,
  upsertEntity,
  upsertMachine,
  upsertRule,
  createProcess,
  editProcess,
  setMarker,
  setTrigger,
  bindProcess,
  upsertScenario,
  recordAssumption,
  recordDecision,
  removeObject,
] as unknown as readonly Command[];

export const COMMAND_NAMES: ReadonlySet<string> = new Set(COMMANDS.map((c) => c.name));

/** Runs one command against a workspace: validate input, build the edits, apply or stage them. */
export async function runCommand(ws: AgentWorkspace, name: string, input: unknown): Promise<ChangeSet> {
  const c = COMMANDS.find((x) => x.name === name);
  if (c === undefined) throw new AgentError('E-UNKNOWN-TOOL', `no command ${name}`);
  if (ws.kind === 'readonly') return ws.change(name, { edits: [], summary: '', objects: [] });
  const parsed = parseInput(c.schema, input, name);
  const ctx: CommandContext = { files: ws.view(), model: await ws.model(), request: ws.request };
  const out = await c.run(ctx, parsed);
  return ws.change(name, out);
}
