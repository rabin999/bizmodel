/**
 * The portable contract bundle (EXT-12 export for agents without MCP): one canonical JSON file with
 * the model, the derived executable view, the scenarios with their expected outcomes, plus a JSON
 * Schema for it and one acceptance case per scenario. Same model → same bytes. Pure: the CLI writes
 * the files (`bizmodel export-contract`).
 */
import {
  ContractSchema,
  ElementBindingSchema,
  EntitySchema,
  FlowBindingSchema,
  ModuleSchema,
  ProcessBindingSchema,
  RuleSchema,
  ScenarioSchema,
  StateMachineSchema,
} from '@bizmodel/model';
import { z } from 'zod';
import type { BusinessModel } from '../project.js';
import { executableProcess, moduleDependencies, processContracts, processSummary, entitiesView } from '../agent/views.js';
import { AcceptanceCaseSchema, ActualResultSchema, deriveAcceptanceCases, type AcceptanceCase } from './acceptance.js';
import { canonicalHash, canonicalJson } from './canonical.js';

export const CONTRACT_FORMAT = 1 as const;

const FlowView = z.strictObject({ flow: z.string(), name: z.string(), to: z.string(), default: z.boolean(), condition: FlowBindingSchema.nullable() });
const StepView = z.strictObject({
  id: z.string(),
  name: z.string(),
  bpmnType: z.string(),
  kind: z.string(),
  lane: z.string().nullable(),
  attachedTo: z.string().nullable(),
  binding: ElementBindingSchema.nullable(),
  next: z.array(FlowView),
});
export const ExecutableProcessSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  module: z.string().nullable(),
  binding: z.string().nullable(),
  bpmnProcessId: z.string(),
  start: z.string().nullable(),
  transaction: z.boolean(),
  contract: ContractSchema.nullable(),
  steps: z.array(StepView),
  decisions: z.array(z.strictObject({ id: z.string(), name: z.string(), kind: z.string(), options: z.array(FlowView) })),
  calls: z.array(z.string()),
});
const ProcessSummarySchema = z.strictObject({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  module: z.string().nullable(),
  binding: z.string().nullable(),
  file: z.string(),
});
const UseSchema = z.strictObject({ from: z.string(), path: z.string(), to: z.string(), toKind: z.string() });

export const ContractBundleSchema = z.strictObject({
  contractFormat: z.literal(CONTRACT_FORMAT),
  generator: z.literal('bizmodel export-contract'),
  project: z.strictObject({ name: z.string(), manifestVersion: z.int() }),
  source: z.string().nullable().describe('What was exported, when the caller says (e.g. an approved version and its content hash).'),
  modelHash: z.string().describe('SHA-256 of the canonical JSON of { model, executable }.'),
  model: z.strictObject({
    processes: z.array(ProcessSummarySchema),
    modules: z.array(ModuleSchema),
    entities: z.array(EntitySchema),
    stateMachines: z.array(StateMachineSchema),
    rules: z.array(RuleSchema),
    processBindings: z.array(ProcessBindingSchema),
    scenarios: z.array(ScenarioSchema),
  }),
  executable: z.strictObject({
    processes: z.array(ExecutableProcessSchema),
    contracts: z.array(
      z.strictObject({
        process: z.string(),
        name: z.string(),
        module: z.string().nullable(),
        binding: z.string().nullable(),
        transaction: z.boolean(),
        contract: ContractSchema.nullable(),
        callers: z.array(z.strictObject({ process: z.string(), element: z.string(), inputs: z.record(z.string(), z.string()), outputs: z.record(z.string(), z.string()), transaction: z.boolean() })),
      }),
    ),
    relationships: z.array(z.strictObject({ from: z.string(), field: z.string(), to: z.string(), required: z.boolean(), unique: z.boolean(), onDelete: z.enum(['restrict', 'cascade', 'nullify']) })),
    dependencies: z.array(
      z.strictObject({
        id: z.string(),
        name: z.string(),
        declared: z.array(z.string()),
        uses: z.array(z.strictObject({ module: z.string(), declared: z.boolean(), references: z.array(UseSchema) })),
        usedBy: z.array(z.string()),
      }),
    ),
  }),
  scenarios: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      module: z.string(),
      process: z.string(),
      expected: ScenarioSchema.shape.expected,
      acceptanceCase: z.string().nullable().describe('Path of the generated acceptance case, relative to the bundle.'),
      skipped: z.string().nullable().describe('Why no acceptance case was generated.'),
    }),
  ),
  problems: z.array(z.strictObject({ code: z.string(), path: z.string(), message: z.string() })),
});
export type ContractBundle = z.output<typeof ContractBundleSchema>;

function schemaOf(schema: z.ZodType, id: string, title: string): unknown {
  return { ...(z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'output', unrepresentable: 'any' }) as Record<string, unknown>), $id: id, title };
}

/** The files `export-contract` writes, path → canonical text. */
export interface ExportedContract {
  readonly bundle: ContractBundle;
  readonly cases: readonly AcceptanceCase[];
  readonly files: Readonly<Record<string, string>>;
}

export const CONTRACT_FILE = 'contract.json';
export const CONTRACT_SCHEMA_FILE = 'contract.schema.json';
export const CASE_SCHEMA_FILE = 'acceptance-case.schema.json';
export const RESULT_SCHEMA_FILE = 'actual-result.schema.json';

export async function buildContract(model: BusinessModel, options: { source?: string } = {}): Promise<ExportedContract> {
  const c = model.catalog;
  const modelPart = {
    processes: [...model.processes.values()].map((p) => processSummary(model, p)),
    modules: [...c.modules.values()],
    entities: [...c.entities.values()],
    stateMachines: [...c.machines.values()],
    rules: [...c.rules.values()],
    processBindings: [...c.bindings.values()],
    scenarios: [...c.scenarios.values()],
  };
  const executable = {
    processes: [...model.processes.keys()].map((id) => executableProcess(model, id)),
    contracts: processContracts(model),
    relationships: entitiesView(model).relationships,
    dependencies: moduleDependencies(model).modules,
  };
  const modelHash = await canonicalHash({ model: modelPart, executable });
  const { cases, skipped } = deriveAcceptanceCases(model, modelHash);
  const caseIds = new Set(cases.map((k) => k.id));
  const bundle = ContractBundleSchema.parse({
    contractFormat: CONTRACT_FORMAT,
    generator: 'bizmodel export-contract',
    project: { name: model.name, manifestVersion: model.version },
    source: options.source ?? null,
    modelHash,
    model: modelPart,
    executable,
    scenarios: [...c.scenarios.values()].map((s) => ({
      id: s.id,
      name: s.name,
      module: s.module,
      process: s.process,
      expected: s.expected,
      acceptanceCase: caseIds.has(s.id) ? `acceptance/${s.id}.json` : null,
      skipped: skipped.find((k) => k.scenario === s.id)?.reason ?? null,
    })),
    problems: model.problems,
  });
  for (const k of cases) AcceptanceCaseSchema.parse(k);
  const files: Record<string, string> = {
    [CONTRACT_FILE]: canonicalJson(bundle),
    [CONTRACT_SCHEMA_FILE]: canonicalJson(schemaOf(ContractBundleSchema, 'urn:bizmodel:contract:1', 'Bizmodel contract bundle')),
    [CASE_SCHEMA_FILE]: canonicalJson(schemaOf(AcceptanceCaseSchema, 'urn:bizmodel:acceptance-case:1', 'Bizmodel acceptance case')),
    [RESULT_SCHEMA_FILE]: canonicalJson(schemaOf(ActualResultSchema, 'urn:bizmodel:actual-result:1', 'Bizmodel actual result (what an implementation reports)')),
  };
  for (const k of cases) files[`acceptance/${k.id}.json`] = canonicalJson(k);
  return { bundle, cases, files };
}
