/**
 * The unified business model, `modelFormat: 1`. Every object is a v3 catalog object
 * (`catalog/<type>/<id>.json`, `docs/REPOSITORY_CONTRACT.md` § 2) with the contract's envelope
 * plus its own fields. References are always by stable id; names are labels only.
 *
 * Ownership: every object except `module` names its owning module in `module`. A process belongs
 * to the module of its `process-binding`.
 */
import { z } from 'zod';

export const MODEL_FORMAT = 1 as const;

/** Catalog id grammar (`REPOSITORY_CONTRACT.md` § 2.3). Unique across the whole catalog. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Field, variable and contract names: usable after a `.` in an expression. */
export const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** States and transition ids of a state machine. */
export const LOCAL_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
/** Names that would reach the JavaScript prototype chain if used as keys. */
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export const MAX_EXPRESSION_LENGTH = 4000;

export const Id = z.string().regex(ID_PATTERN, 'must match ^[a-z0-9][a-z0-9-]{0,63}$');
export const Key = z
  .string()
  .regex(KEY_PATTERN, 'must be a name of letters, digits and _ (not starting with a digit)')
  .refine((k) => !FORBIDDEN_KEYS.has(k), 'reserved name');
export const LocalId = z
  .string()
  .regex(LOCAL_ID_PATTERN, 'must be letters, digits, _ or -')
  .refine((k) => !FORBIDDEN_KEYS.has(k), 'reserved name');
export const Expression = z.string().min(1).max(MAX_EXPRESSION_LENGTH);

export const FIELD_TYPES = ['text', 'number', 'decimal', 'boolean', 'date', 'enum', 'reference'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** JSON values as they appear in files. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
const JsonValue: z.ZodType<Json> = z.json();

const envelope = {
  id: Id,
  name: z.string().refine((s) => s.trim().length > 0, 'must not be empty'),
  description: z.string().optional(),
  revision: z.int().min(1),
  attributes: z.array(z.strictObject({ name: z.string(), value: z.string() })).optional(),
  modelFormat: z.literal(MODEL_FORMAT),
};

/* ---------------------------------------------------------------- module */

export const ModuleSchema = z.looseObject({
  type: z.literal('module'),
  ...envelope,
  /** Modules whose objects this module may reference. Must not form a cycle. */
  dependencies: z.array(Id).default([]),
});

/* ---------------------------------------------------------------- entity */

export const ReferenceSchema = z.strictObject({
  entity: Id,
  /** What deleting the referenced record does to records that point at it. Default `restrict`. */
  onDelete: z.enum(['restrict', 'cascade', 'nullify']).default('restrict'),
});

export const FieldSchema = z
  .strictObject({
    key: Key,
    name: z.string().optional(),
    type: z.enum(FIELD_TYPES),
    required: z.boolean().default(false),
    unique: z.boolean().default(false),
    default: JsonValue.optional(),
    /** `enum` only: the allowed values. */
    values: z.array(z.string().min(1)).min(1).optional(),
    /** `reference` only: the target entity and the integrity rule. */
    reference: ReferenceSchema.optional(),
    description: z.string().optional(),
  })
  .superRefine((f, ctx) => {
    if (f.type === 'enum' && f.values === undefined) ctx.addIssue({ code: 'custom', message: 'an enum field needs `values`', path: ['values'] });
    if (f.type !== 'enum' && f.values !== undefined) ctx.addIssue({ code: 'custom', message: '`values` is only for enum fields', path: ['values'] });
    if (f.type === 'reference' && f.reference === undefined) ctx.addIssue({ code: 'custom', message: 'a reference field needs `reference`', path: ['reference'] });
    if (f.type !== 'reference' && f.reference !== undefined) ctx.addIssue({ code: 'custom', message: '`reference` is only for reference fields', path: ['reference'] });
  });

export const EntitySchema = z
  .looseObject({
    type: z.literal('entity'),
    ...envelope,
    module: Id,
    /** The field whose value is the record's business id (its key in the store). Text, required, unique. */
    businessId: Key.optional(),
    fields: z.array(FieldSchema).min(1),
    /** Validation rules (`kind: validation`) checked with `record` on every create and update. */
    validations: z.array(Id).default([]),
  })
  .superRefine((e, ctx) => {
    const seen = new Set<string>();
    e.fields.forEach((f, i) => {
      if (seen.has(f.key)) ctx.addIssue({ code: 'custom', message: `duplicate field key ${f.key}`, path: ['fields', i, 'key'] });
      seen.add(f.key);
      if (f.key === 'state') ctx.addIssue({ code: 'custom', message: '`state` is reserved for the state machine', path: ['fields', i, 'key'] });
    });
    if (e.businessId !== undefined) {
      const field = e.fields.find((f) => f.key === e.businessId);
      if (field === undefined) ctx.addIssue({ code: 'custom', message: `businessId ${e.businessId} is not a field`, path: ['businessId'] });
      else if (field.type !== 'text' || !field.required || !field.unique) {
        ctx.addIssue({ code: 'custom', message: 'the businessId field must be text, required and unique', path: ['businessId'] });
      }
    }
  });

/* ---------------------------------------------------------- state machine */

export const SetActionSchema = z.strictObject({ set: Key, value: Expression });

export const TransitionSchema = z.strictObject({
  id: LocalId,
  name: z.string().optional(),
  from: z.array(LocalId).min(1),
  to: LocalId,
  /** A rule (`condition` or `validation`) that must be true, evaluated with `record` and `case`. */
  guard: Id.optional(),
  /** Field updates applied to the record with the transition. */
  actions: z.array(SetActionSchema).default([]),
});

export const StateMachineSchema = z.looseObject({
  type: z.literal('state-machine'),
  ...envelope,
  module: Id,
  entity: Id,
  initial: LocalId,
  states: z.array(LocalId).min(1),
  terminal: z.array(LocalId).default([]),
  transitions: z.array(TransitionSchema).default([]),
});

/* ------------------------------------------------------------------ rule */

export const RULE_KINDS = ['validation', 'calculation', 'condition', 'invariant'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

export const RuleSchema = z.looseObject({
  type: z.literal('rule'),
  ...envelope,
  module: Id,
  kind: z.enum(RULE_KINDS),
  expression: Expression,
  /**
   * Validation and invariant rules may be scoped to an entity: then they are evaluated once per
   * record with `record` bound to it.
   */
  entity: Id.optional(),
  /** What the rule says, in plain language. Shown when it fails. */
  explanation: z.string().optional(),
  /** Why the rule exists (source, policy). */
  rationale: z.string().optional(),
});

/* ------------------------------------------------------- process binding */

const ContractFieldSchema = z.strictObject({
  name: Key,
  type: z.enum([...FIELD_TYPES, 'any']).default('any'),
  required: z.boolean().default(true),
});

export const ContractSchema = z.strictObject({
  inputs: z.array(ContractFieldSchema).default([]),
  outputs: z.array(ContractFieldSchema).default([]),
});

const ExprMap = z.record(Key, Expression);

export const ActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), entity: Id, values: ExprMap.default({}), as: Key.optional() }),
  z.strictObject({ kind: z.literal('read'), entity: Id, id: Expression, as: Key, required: z.boolean().default(true) }),
  z.strictObject({ kind: z.literal('update'), entity: Id, id: Expression, values: ExprMap }),
  z.strictObject({ kind: z.literal('delete'), entity: Id, id: Expression }),
  z.strictObject({ kind: z.literal('transition'), machine: Id, transition: LocalId, id: Expression }),
  z
    .strictObject({ kind: z.literal('calculate'), rule: Id.optional(), expression: Expression.optional(), as: Key })
    .refine((a) => (a.rule === undefined) !== (a.expression === undefined), 'give exactly one of `rule` or `expression`'),
  z.strictObject({ kind: z.literal('validate'), rule: Id }),
  z.strictObject({
    kind: z.literal('humanInput'),
    key: Key,
    prompt: z.string().optional(),
    fields: z.array(ContractFieldSchema).min(1),
  }),
  z.strictObject({
    kind: z.literal('externalCall'),
    key: Key,
    system: z.string().min(1),
    operation: z.string().min(1),
    request: ExprMap.default({}),
    as: Key.optional(),
  }),
  z.strictObject({ kind: z.literal('fail'), code: z.string().regex(/^[A-Z][A-Z0-9-]{0,63}$/), message: z.string().min(1) }),
]);

export const CallSchema = z.strictObject({
  /** The manifest id of the called process (`processes[].id`). */
  process: Id,
  /** Callee input name → expression over the caller's `case`. */
  inputs: ExprMap.default({}),
  /** Caller variable → expression over the callee's final case, bound as `result`. */
  outputs: ExprMap.default({}),
});

export const ElementBindingSchema = z.strictObject({
  actions: z.array(ActionSchema).default([]),
  /** Call activities: what they call. */
  call: CallSchema.optional(),
  /** On a call activity: the called process runs inside a savepoint, rolled back on failure. */
  transaction: z.boolean().default(false),
  /** On an end event: reaching it fails the process with this business error (an error end). */
  fail: z.strictObject({ code: z.string().regex(/^[A-Z][A-Z0-9-]{0,63}$/), message: z.string().min(1) }).optional(),
});

export const FlowBindingSchema = z.strictObject({
  /** A `condition` rule; the flow is taken when it is true (false with `negate`). */
  condition: Id,
  negate: z.boolean().default(false),
});

export const ProcessBindingSchema = z.looseObject({
  type: z.literal('process-binding'),
  ...envelope,
  module: Id,
  /** The manifest id of the bound process (`processes[].id`). */
  process: Id,
  /** The whole case runs in a savepoint: on failure every change is rolled back. */
  transaction: z.boolean().default(false),
  contract: ContractSchema.default({ inputs: [], outputs: [] }),
  /** Start event to use when the process has several. */
  start: z.string().min(1).optional(),
  /** BPMN element id → what it does. */
  elements: z.record(z.string().min(1), ElementBindingSchema).default({}),
  /** BPMN sequence flow id (out of a gateway) → its condition. */
  flows: z.record(z.string().min(1), FlowBindingSchema).default({}),
});

/* -------------------------------------------------------------- scenario */

export const OUTCOMES = ['completed', 'failed', 'invariant-violated', 'step-limit'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const ScenarioSchema = z.looseObject({
  type: z.literal('scenario'),
  ...envelope,
  module: Id,
  process: Id,
  /** Entity id → records loaded before the run (constraints apply; `state` may be given). */
  initialStore: z.record(Id, z.array(z.record(z.string(), JsonValue))).default({}),
  /** The case data the process starts with. */
  inputs: z.record(Key, JsonValue).default({}),
  /** humanInput key → responses, consumed in order (one per occurrence). */
  humanResponses: z.record(Key, z.array(z.record(z.string(), JsonValue))).default({}),
  /** externalCall key → responses, consumed in order (one per call). */
  externalResponses: z.record(Key, z.array(JsonValue)).default({}),
  maxSteps: z.int().min(1).max(100000).optional(),
  expected: z
    .strictObject({
      outcome: z.enum(OUTCOMES),
      failureCode: z.string().optional(),
      /** Ids of elements the case must have executed (in the top frame or any call). */
      visited: z.array(z.string()).optional(),
      /** Expected case values at the end (top frame). */
      case: z.record(z.string(), JsonValue).optional(),
      /** Entity id → record id → expected fields (`null`: the record must not exist). */
      store: z.record(Id, z.record(z.string(), z.record(z.string(), JsonValue).nullable())).optional(),
    })
    .optional(),
});

/* ---------------------------------------------------------------- types */

export type ModuleObject = z.output<typeof ModuleSchema>;
export type EntityObject = z.output<typeof EntitySchema>;
export type Field = z.output<typeof FieldSchema>;
export type StateMachineObject = z.output<typeof StateMachineSchema>;
export type Transition = z.output<typeof TransitionSchema>;
export type RuleObject = z.output<typeof RuleSchema>;
export type ProcessBindingObject = z.output<typeof ProcessBindingSchema>;
export type ElementBinding = z.output<typeof ElementBindingSchema>;
export type FlowBinding = z.output<typeof FlowBindingSchema>;
export type Action = z.output<typeof ActionSchema>;
export type Contract = z.output<typeof ContractSchema>;
export type ContractField = Contract['inputs'][number];
export type CallBinding = z.output<typeof CallSchema>;
export type ScenarioObject = z.output<typeof ScenarioSchema>;

export type ModelObject =
  | ModuleObject
  | EntityObject
  | StateMachineObject
  | RuleObject
  | ProcessBindingObject
  | ScenarioObject;

export const MODEL_SCHEMAS = {
  module: ModuleSchema,
  entity: EntitySchema,
  'state-machine': StateMachineSchema,
  rule: RuleSchema,
  'process-binding': ProcessBindingSchema,
  scenario: ScenarioSchema,
} as const;

export type ModelType = keyof typeof MODEL_SCHEMAS;
export const MODEL_TYPES = Object.keys(MODEL_SCHEMAS) as ModelType[];

export function isModelType(type: string): type is ModelType {
  return Object.prototype.hasOwnProperty.call(MODEL_SCHEMAS, type);
}
