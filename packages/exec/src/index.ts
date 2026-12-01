/**
 * `@bizmodel/exec`: the public API (stable; documented in README.md). Browser-safe: nothing here
 * imports `node:*`. The folder reader and the CLI live in `@bizmodel/exec/node`.
 */
export { loadBusinessProject, type BusinessModel, type ProcessInfo, type ProjectFiles } from './project.js';
export { createRun, scenarioInput, RunSetupError, DEFAULT_MAX_STEPS, type Run, type RunInput, type RunOptions } from './run.js';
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
  TraceStep,
} from './trace.js';
export type { ChangeEntry, StoreSnapshot, Outcome, Json } from '@bizmodel/model';
