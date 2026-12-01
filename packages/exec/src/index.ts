/**
 * `@bizmodel/exec`: the public API (stable; documented in README.md). Browser-safe: nothing here
 * imports `node:*`. The folder reader and the CLI live in `@bizmodel/exec/node`.
 */
export { loadBusinessProject, type BusinessModel, type ProcessInfo, type ProjectFiles } from './project.js';
export { createRun, scenarioInput, RunSetupError, DEFAULT_MAX_STEPS, MAX_INSTANCES, type Run, type RunInput, type RunOptions, type ScenarioMessage } from './run.js';
export type { CaseGraph, CaseNode, CaseNodeType } from './graph.js';
export { setActivityMarker, setEventTrigger, type ActivityMarker } from './markers.js';
export { DEFAULT_START, formatTime, parseDateTime, parseDuration } from './clock.js';
export { checkScenario, type ScenarioCheck } from './scenario.js';
export { validateProject, type Issue, type IssueLocation, type Severity, type ValidateOptions, type ValidationReport } from './validate.js';
export type {
  CaseChange,
  Decision,
  Failure,
  InvariantViolation,
  RunResult,
  SimulatedExternalCall,
  SimulatedHumanInput,
  StepKind,
  TraceElement,
  TraceFrame,
  TraceMessage,
  TraceStep,
} from './trace.js';
export type { ChangeEntry, StoreSnapshot, Outcome, Json } from '@bizmodel/model';
export {
  UnknownIdError,
  entitiesView,
  executableProcess,
  featureSlice,
  moduleDependencies,
  moduleView,
  modelStructure,
  processContracts,
  rulesView,
  scenariosView,
  stateMachinesView,
  type EntitiesView,
  type ExecutableProcess,
  type ExecutableStep,
  type FeatureSlice,
  type ModelStructure,
  type ModuleDependencies,
  type ModuleView,
  type ProcessContractView,
} from './agent/views.js';
export { objectReferences, type Reference } from './agent/refs.js';
export { ChangeOperationSchema, ChangeSetSchema, proposeChange, type ChangeOperation, type ObjectChange, type ProposedChange } from './agent/changes.js';
export {
  AcceptanceCaseSchema,
  ActualResultSchema,
  CHECKS,
  CONFORMANCE_FORMAT,
  compareCase,
  deriveAcceptanceCases,
  storeChanges,
  type AcceptanceCase,
  type ActualResult,
  type CaseComparison,
  type Check,
} from './contract/acceptance.js';
export { buildContract, ContractBundleSchema, CONTRACT_FORMAT, type ContractBundle, type ExportedContract } from './contract/bundle.js';
export { canonicalJson, canonicalHash } from './contract/canonical.js';
