/**
 * Semantic validation of a business project. It reuses the upstream structural BPMN validation
 * (already run at load) and adds checks over the unified model, then a BOUNDED exploration: it
 * runs every stored scenario and generated boundary variants of their inputs and reports what
 * breaks. The exploration is never exhaustive, and its results are labelled so.
 */
import {
  canonicalText,
  Decimal,
  expressionRefs,
  ExpressionError,
  FUNCTIONS,
  parseExpression,
  type Ast,
  type Json,
  type ModelObject,
  type RuleKind,
  type ScenarioObject,
} from '@bizmodel/model';
import type { BusinessModel, ProcessInfo } from './project.js';
import { parseDateTime, parseDuration } from './clock.js';
import { DEFAULT_MAX_STEPS, RunSetupError, createRun, scenarioInput, type RunInput } from './run.js';
import { checkScenario } from './scenario.js';
import { findUnsatisfiableRules } from './satisfiable.js';

export type Severity = 'error' | 'warning' | 'info';

export interface IssueLocation {
  /** Catalog object id. */
  readonly object?: string;
  /** Stable process id. */
  readonly process?: string;
  /** BPMN element id. */
  readonly element?: string;
  /** BPMN sequence flow id. */
  readonly flow?: string;
  /** Field path inside the object or file. */
  readonly path?: string;
  /** Project file. */
  readonly file?: string;
}

export interface Issue {
  readonly code: string;
  readonly severity: Severity;
  readonly location: IssueLocation;
  /** What is wrong. */
  readonly message: string;
  /** What behaviour it affects. */
  readonly affected: string;
  /** How to see it happen. */
  readonly reproduce: string;
  /** A suggested fix. */
  readonly fix: string;
}

export interface ValidationReport {
  readonly issues: readonly Issue[];
  readonly errors: number;
  readonly warnings: number;
  /** The exploration is bounded: what it covered. */
  readonly bounded: {
    readonly runs: number;
    readonly scenarios: number;
    readonly variants: number;
    readonly maxSteps: number;
    readonly label: string;
  };
}

export interface ValidateOptions {
  /** Run stored scenarios and boundary variants (default true). */
  readonly explore?: boolean;
  /** Cap on generated variants for the whole project (default 300). */
  readonly maxVariants?: number;
  /** Project path shown in reproduction commands (default `<project>`). */
  readonly projectPath?: string;
}

const NAMES_ALLOWED = new Set(['case', 'record', 'it', 'result', 'message']);

class Checker {
  readonly issues: Issue[] = [];
  constructor(
    private readonly model: BusinessModel,
    private readonly projectPath: string,
  ) {}

  add(code: string, severity: Severity, location: IssueLocation, message: string, affected: string, reproduce: string, fix: string): void {
    this.issues.push({ code, severity, location, message, affected, reproduce, fix });
  }

  private get catalog() {
    return this.model.catalog;
  }

  /** Checks that `from` may reference `target` of `type`; reports and returns false otherwise. */
  ref(from: ModelObject, target: string, type: ModelObject['type'], path: string): boolean {
    const o = this.catalog.get(target);
    const where = { object: from.id, path };
    if (o === undefined) {
      this.add('E-REF-MISSING', 'error', where, `${from.id} refers to ${type} ${target}, which does not exist`, `anything that uses ${path} of ${from.name} fails`, `open catalog/${from.type}/${from.id}.json, field ${path}`, `create the ${type} ${target} or point ${path} at an existing one`);
      return false;
    }
    if (o.type !== type) {
      this.add('E-REF-KIND', 'error', where, `${from.id} expects a ${type} at ${path}, but ${target} is a ${o.type}`, `${path} of ${from.name} cannot be used`, `open catalog/${from.type}/${from.id}.json, field ${path}`, `point ${path} at a ${type}`);
      return false;
    }
    this.dependency(from, target, path);
    return true;
  }

  /** Cross-module references need a declared dependency. */
  dependency(from: ModelObject, target: string, path: string): void {
    const a = this.catalog.moduleOf(from.id);
    const b = this.catalog.moduleOf(target);
    if (a === undefined || b === undefined || a === b) return;
    const mod = this.catalog.modules.get(a);
    if (mod === undefined || this.dependsOn(a, b)) return;
    this.add(
      'E-DEP-UNDECLARED',
      'error',
      { object: from.id, path },
      `${from.id} (module ${a}) uses ${target} of module ${b}, but ${a} does not declare a dependency on ${b}`,
      `module ${a} silently relies on module ${b}; changes to ${b} would not show up as affecting ${a}`,
      `open catalog/module/${a}.json and look at dependencies`,
      `add "${b}" to the dependencies of ${a}, or move the reference`,
    );
  }

  /** Parses and checks an expression's names, functions and ids. */
  expression(from: ModelObject, source: string, path: string): Ast | undefined {
    let ast: Ast;
    try {
      ast = parseExpression(source);
    } catch (e) {
      if (!(e instanceof ExpressionError)) throw e;
      this.add(e.code, 'error', { object: from.id, path }, `expression ${JSON.stringify(source.length > 120 ? `${source.slice(0, 117)}...` : source)} is invalid: ${e.message}`, `the expression cannot be evaluated; the step using it fails`, `open catalog/${from.type}/${from.id}.json, field ${path}`, 'correct the expression (see ADR-0004 for the grammar)');
      return undefined;
    }
    const refs = expressionRefs(ast);
    for (const fn of refs.functions) {
      if (!FUNCTIONS.includes(fn)) {
        this.add('E-EXPR-NAME', 'error', { object: from.id, path }, `unknown function ${fn} in ${JSON.stringify(source)}`, 'the expression fails when evaluated', `open catalog/${from.type}/${from.id}.json, field ${path}`, `use one of: ${FUNCTIONS.join(', ')}`);
      }
    }
    for (const name of refs.names) {
      if (!NAMES_ALLOWED.has(name)) {
        this.add('E-EXPR-NAME', 'error', { object: from.id, path }, `unknown name ${name} in ${JSON.stringify(source)}`, 'the expression fails when evaluated', `open catalog/${from.type}/${from.id}.json, field ${path}`, `read data through case.<field>, record.<field>, it.<field> or result.<field>; refer to rules and entities with @id`);
      }
    }
    for (const id of refs.ids) {
      const o = this.catalog.get(id);
      if (o === undefined || (o.type !== 'rule' && o.type !== 'entity')) {
        this.add('E-REF-MISSING', 'error', { object: from.id, path }, `@${id} in ${JSON.stringify(source)} is not a rule or entity`, 'the expression fails when evaluated', `open catalog/${from.type}/${from.id}.json, field ${path}`, `create ${id} or correct the reference`);
      } else this.dependency(from, id, path);
    }
    return ast;
  }

  /** Does module `a` depend on `b`, directly or through other modules? */
  dependsOn(a: string, b: string): boolean {
    const seen = new Set<string>();
    const work = [a];
    while (work.length > 0) {
      const m = this.catalog.modules.get(work.pop()!);
      if (m === undefined || seen.has(m.id)) continue;
      seen.add(m.id);
      if (m.dependencies.includes(b)) return true;
      work.push(...m.dependencies);
    }
    return false;
  }

  ruleOfKind(from: ModelObject, ruleId: string, kinds: readonly RuleKind[], path: string): void {
    if (!this.ref(from, ruleId, 'rule', path)) return;
    const rule = this.catalog.rules.get(ruleId)!;
    if (!kinds.includes(rule.kind)) {
      this.add('E-RULE-KIND', 'error', { object: from.id, path }, `${path} needs a ${kinds.join(' or ')} rule, but ${ruleId} is a ${rule.kind} rule`, 'the rule is used for something it was not written for', `open catalog/rule/${ruleId}.json`, `change the rule's kind or use another rule`);
    }
  }

  repro(scenario: string): string {
    return `bizmodel exec ${this.projectPath} ${scenario}`;
  }
}

function idPrefixIssues(c: Checker, o: ModelObject): void {
  if (!o.id.startsWith(`${o.type}-`)) {
    c.add('W-ID-PREFIX', 'warning', { object: o.id }, `id ${o.id} does not start with "${o.type}-"`, 'bare ids are harder to read in BPMN, diffs and expressions', `open catalog/${o.type}/${o.id}.json`, `ids are <type>-<suffix>; keep this id (ids never change) or create the object with a new id`);
  }
}

function checkModules(c: Checker, model: BusinessModel): void {
  const modules = model.catalog.modules;
  for (const m of modules.values()) {
    m.dependencies.forEach((d, i) => c.ref(m, d, 'module', `dependencies[${i}]`));
  }
  // Cycles: depth-first search, each cycle reported once (by its smallest member).
  const reported = new Set<string>();
  const visit = (id: string, path: string[]): void => {
    const at = path.indexOf(id);
    if (at >= 0) {
      const cycle = path.slice(at);
      const key = [...cycle].sort().join(',');
      if (!reported.has(key)) {
        reported.add(key);
        c.add('E-MODULE-CYCLE', 'error', { object: cycle[0]! }, `module dependencies form a cycle: ${[...cycle, id].join(' → ')}`, 'modules in a cycle cannot be understood, approved or changed one at a time', `open catalog/module/${cycle[0]}.json and follow dependencies`, 'remove one dependency of the cycle, or merge the modules');
      }
      return;
    }
    const m = modules.get(id);
    if (m === undefined) return;
    for (const d of m.dependencies) visit(d, [...path, id]);
  };
  for (const id of modules.keys()) visit(id, []);
  for (const o of model.catalog.objects()) {
    if (o.type !== 'module') c.ref(o, o.module, 'module', 'module');
  }
}

function checkEntities(c: Checker, model: BusinessModel): void {
  for (const e of model.catalog.entities.values()) {
    e.validations.forEach((r, i) => c.ruleOfKind(e, r, ['validation'], `validations[${i}]`));
    e.fields.forEach((f, i) => {
      if (f.reference !== undefined) c.ref(e, f.reference.entity, 'entity', `fields[${i}].reference.entity`);
      if (f.key === 'id' && f.key !== e.businessId) {
        c.add('E-ENTITY-ID-FIELD', 'error', { object: e.id, path: `fields[${i}]` }, `${e.name} has a field "id" that is not its businessId`, 'records show their key as "id"; this field would hide it', `open catalog/entity/${e.id}.json`, 'rename the field or make it the businessId');
      }
    });
  }
}

function checkMachines(c: Checker, model: BusinessModel): void {
  const byEntity = new Map<string, string[]>();
  for (const m of model.catalog.machines.values()) {
    const file = `catalog/state-machine/${m.id}.json`;
    c.ref(m, m.entity, 'entity', 'entity');
    byEntity.set(m.entity, [...(byEntity.get(m.entity) ?? []), m.id]);
    const states = new Set(m.states);
    const bad = (s: string, path: string): void => {
      if (!states.has(s)) {
        c.add('E-MACHINE-STATE', 'error', { object: m.id, path }, `${m.name}: "${s}" is not one of its states`, 'records can never be in that state; transitions using it never apply', `open ${file}`, `add "${s}" to states or correct ${path}`);
      }
    };
    bad(m.initial, 'initial');
    m.terminal.forEach((s, i) => bad(s, `terminal[${i}]`));
    const ids = new Set<string>();
    m.transitions.forEach((t, i) => {
      if (ids.has(t.id)) c.add('E-MACHINE-DUPLICATE', 'error', { object: m.id, path: `transitions[${i}].id` }, `${m.name}: transition id ${t.id} is used twice`, 'a process referring to it cannot tell which one it means', `open ${file}`, 'give each transition its own id');
      ids.add(t.id);
      t.from.forEach((s, j) => bad(s, `transitions[${i}].from[${j}]`));
      bad(t.to, `transitions[${i}].to`);
      for (const s of t.from) {
        if (m.terminal.includes(s)) {
          c.add('E-MACHINE-TERMINAL', 'error', { object: m.id, path: `transitions[${i}].from` }, `${m.name}: transition ${t.id} leaves "${s}", which is a final state`, 'a final state would not be final', `open ${file}`, `remove "${s}" from from, or make it a non-final state`);
        }
      }
      if (t.guard !== undefined) c.ruleOfKind(m, t.guard, ['condition', 'validation'], `transitions[${i}].guard`);
      const entity = model.catalog.entities.get(m.entity);
      t.actions.forEach((a, j) => {
        if (entity !== undefined && !entity.fields.some((f) => f.key === a.set)) {
          c.add('E-REF-MISSING', 'error', { object: m.id, path: `transitions[${i}].actions[${j}].set` }, `${m.name}: transition ${t.id} sets ${a.set}, which ${entity.name} does not have`, 'the transition always fails', `open ${file}`, `add the field ${a.set} to ${entity.name} or correct the action`);
        }
        c.expression(m, a.value, `transitions[${i}].actions[${j}].value`);
      });
    });
    // Reachability from the initial state.
    const reach = new Set([m.initial]);
    for (let changed = true; changed; ) {
      changed = false;
      for (const t of m.transitions) {
        if (t.from.some((s) => reach.has(s)) && !reach.has(t.to)) {
          reach.add(t.to);
          changed = true;
        }
      }
    }
    for (const s of m.states) {
      if (!reach.has(s)) {
        c.add('W-MACHINE-UNREACHABLE', 'warning', { object: m.id, path: 'states' }, `${m.name}: state "${s}" cannot be reached from "${m.initial}"`, `no record ever gets into "${s}" through a process`, `open ${file}`, `add a transition into "${s}" or remove the state`);
      }
      if (!m.terminal.includes(s) && !m.transitions.some((t) => t.from.includes(s))) {
        c.add('W-MACHINE-DEAD-END', 'warning', { object: m.id, path: 'states' }, `${m.name}: state "${s}" is not final but has no way out`, `records in "${s}" are stuck`, `open ${file}`, `add a transition out of "${s}" or list it in terminal`);
      }
    }
  }
  for (const [entity, ids] of byEntity) {
    if (ids.length > 1) {
      c.add('E-MACHINE-DUPLICATE', 'error', { object: ids[1]! }, `entity ${entity} has more than one state machine: ${ids.join(', ')}`, `only ${ids[0]} is used`, `look at the entity field of ${ids.join(', ')}`, 'keep one state machine per entity');
    }
  }
}

function checkRules(c: Checker, model: BusinessModel): void {
  const asts = new Map<string, Ast>();
  for (const r of model.catalog.rules.values()) {
    const ast = c.expression(r, r.expression, 'expression');
    if (ast !== undefined) asts.set(r.id, ast);
    if (r.entity !== undefined) {
      c.ref(r, r.entity, 'entity', 'entity');
      if (r.kind !== 'invariant' && r.kind !== 'validation') {
        c.add('W-RULE-ENTITY', 'warning', { object: r.id, path: 'entity' }, `${r.name}: only validation and invariant rules are checked per record`, 'the entity scope is ignored', `open catalog/rule/${r.id}.json`, 'remove entity or change the kind');
      }
    }
    if (r.kind === 'invariant' && r.entity === undefined && ast !== undefined && expressionRefs(ast).names.includes('record')) {
      c.add('E-RULE-SCOPE', 'error', { object: r.id, path: 'expression' }, `invariant ${r.name} reads record but has no entity`, 'the invariant cannot be evaluated', `open catalog/rule/${r.id}.json`, 'add "entity" so it is checked per record, or use count/all over @entity');
    }
  }
  // Cycles between rules.
  const reported = new Set<string>();
  const visit = (id: string, path: string[]): void => {
    const at = path.indexOf(id);
    if (at >= 0) {
      const cycle = path.slice(at);
      const key = [...cycle].sort().join(',');
      if (!reported.has(key)) {
        reported.add(key);
        c.add('E-RULE-CYCLE', 'error', { object: cycle[0]! }, `rules refer to each other in a cycle: ${[...cycle, id].join(' → ')}`, 'evaluating any of them fails', `open catalog/rule/${cycle[0]}.json`, 'break the cycle');
      }
      return;
    }
    const ast = asts.get(id);
    if (ast === undefined) return;
    for (const ref of expressionRefs(ast).ids) if (model.catalog.rules.has(ref)) visit(ref, [...path, id]);
  };
  for (const id of asts.keys()) visit(id, []);
  // Duplicates: same kind, same normalized expression.
  const seen = new Map<string, string>();
  for (const [id, ast] of asts) {
    const r = model.catalog.rules.get(id)!;
    const key = `${r.kind}|${r.entity ?? ''}|${canonicalText(ast)}`;
    const other = seen.get(key);
    if (other !== undefined) {
      c.add('W-RULE-DUPLICATE', 'warning', { object: id }, `rules ${other} and ${id} say the same thing (${r.expression})`, 'changing one and not the other makes behaviour inconsistent', `compare catalog/rule/${other}.json and catalog/rule/${id}.json`, `keep one rule and refer to it from both places`);
    } else seen.set(key, id);
  }
}

function checkBindings(c: Checker, model: BusinessModel): void {
  const cat = model.catalog;
  const byProcess = new Map<string, string[]>();
  for (const b of cat.bindings.values()) {
    byProcess.set(b.process, [...(byProcess.get(b.process) ?? []), b.id]);
    const p = model.processes.get(b.process);
    if (p === undefined) {
      c.add('E-REF-MISSING', 'error', { object: b.id, path: 'process' }, `${b.name} binds process ${b.process}, which is not in the project manifest`, 'the binding is never used', `open catalog/process-binding/${b.id}.json`, 'correct the process id (lila-project.json processes[].id)');
      continue;
    }
    const ir = p.graph;
    if (b.start !== undefined && ir.nodes[b.start]?.type !== 'start') {
      c.add('E-BINDING-ELEMENT', 'error', { object: b.id, process: p.id, element: b.start, path: 'start' }, `start ${b.start} is not a start event of ${p.name}`, 'the process cannot start', `open ${p.file}`, 'name an existing start event');
    }
    for (const [elementId, eb] of Object.entries(b.elements)) {
      const node = ir.nodes[elementId];
      const loc = { object: b.id, process: p.id, element: elementId, path: `elements.${elementId}` };
      if (node === undefined) {
        c.add('E-BINDING-ELEMENT', 'error', loc, `${b.name} binds element ${elementId}, which is not in ${p.file}`, 'the bound actions never run', `open ${p.file} and search for ${elementId}`, 'correct the element id or remove the binding entry');
        continue;
      }
      const isCall = p.types[elementId] === 'bpmn:CallActivity';
      if (eb.actions.length > 0 && node.type !== 'task') {
        c.add('E-BINDING-ELEMENT', 'error', loc, `actions are bound to ${elementId}, which is a ${node.type}, not a task`, 'the actions never run', `open ${p.file}`, 'bind actions to tasks or call activities only');
      }
      if (eb.fail !== undefined && node.type !== 'end') {
        c.add('E-BINDING-ELEMENT', 'error', loc, `fail is bound to ${elementId}, which is not an end event`, 'the error never happens', `open ${p.file}`, 'use a fail action on a task, or bind fail to an end event');
      }
      if (eb.transaction && eb.call === undefined) {
        c.add('W-BINDING-TRANSACTION', 'warning', loc, `transaction is set on ${elementId} without a call`, 'it has no effect (task actions are always atomic)', `open catalog/process-binding/${b.id}.json`, 'remove it, or set transaction on the binding for the whole case');
      }
      eb.actions.forEach((a, i) => checkAction(c, model, b, p, elementId, a, `elements.${elementId}.actions[${i}]`));
      checkEventBinding(c, b, p, elementId, eb);
      if (eb.call !== undefined) {
        if (!isCall) c.add('E-BINDING-CALL', 'error', loc, `call is bound to ${elementId}, which is not a call activity`, 'nothing is called', `open ${p.file}`, 'make the element a call activity or remove call');
        else checkCall(c, model, b, p, elementId, eb.call);
      }
    }
    for (const [elementId, node] of Object.entries(ir.nodes)) {
      const loc = { object: b.id, process: p.id, element: elementId };
      const isCall = p.types[elementId] === 'bpmn:CallActivity';
      const eb = Object.prototype.hasOwnProperty.call(b.elements, elementId) ? b.elements[elementId] : undefined;
      if (isCall && eb?.call === undefined) {
        c.add('W-CALL-UNBOUND', 'warning', loc, `call activity ${elementId} (${node.name}) has no called process bound`, 'it runs as a plain step; the called process is not executed', `bizmodel exec on a scenario of ${p.id}`, `add elements.${elementId}.call with the called process id`);
      }
      if ((node.type === 'xor' || node.type === 'or') && node.outgoing.length > 1) {
        const seenRules = new Map<string, string>();
        let hasDefault = false;
        for (const flowId of node.outgoing) {
          const flow = ir.flows[flowId]!;
          if (flow.isDefault) {
            hasDefault = true;
            continue;
          }
          const fb = Object.prototype.hasOwnProperty.call(b.flows, flowId) ? b.flows[flowId] : undefined;
          if (fb === undefined) {
            c.add('E-GATEWAY-UNCOVERED', 'error', { ...loc, flow: flowId }, `flow ${flowId} (${flow.name || 'no name'}) out of gateway ${elementId} has no condition and is not the default flow`, `a case reaching gateway ${node.name || elementId} fails (E-NO-CONDITION)`, `run a scenario that reaches ${elementId}`, `bind flows.${flowId}.condition to a condition rule, or make the flow the gateway's default`);
            continue;
          }
          const key = `${fb.condition}|${fb.negate}`;
          const other = seenRules.get(key);
          if (other !== undefined) {
            c.add('E-GATEWAY-OVERLAP', 'error', { ...loc, flow: flowId }, `flows ${other} and ${flowId} of gateway ${elementId} use the same condition ${fb.condition}`, node.type === 'xor' ? 'both are true together; the exclusive gateway always takes the first' : 'both branches always run together', `open catalog/process-binding/${b.id}.json, flows`, 'give each flow its own condition (or negate one)');
          } else seenRules.set(key, flowId);
        }
        if (!hasDefault) {
          c.add('W-GATEWAY-NO-DEFAULT', 'warning', loc, `gateway ${elementId} (${node.name || 'no name'}) has no default flow`, 'if no condition is true the case fails with E-NO-OUTCOME (the bounded exploration tries boundary inputs)', `bizmodel check ${'<project>'}`, 'add a default flow, or make sure the conditions cover every case');
        }
      }
    }
    for (const [flowId, fb] of Object.entries(b.flows)) {
      const flow = ir.flows[flowId];
      const loc = { object: b.id, process: p.id, flow: flowId, path: `flows.${flowId}` };
      if (flow === undefined) {
        c.add('E-BINDING-ELEMENT', 'error', loc, `${b.name} binds flow ${flowId}, which is not in ${p.file}`, 'the condition is never evaluated', `open ${p.file} and search for ${flowId}`, 'correct the flow id');
        continue;
      }
      const source = ir.nodes[flow.from];
      if (source === undefined || (source.type !== 'xor' && source.type !== 'or') || source.outgoing.length < 2) {
        c.add('W-BINDING-FLOW', 'warning', loc, `flow ${flowId} does not leave a deciding gateway`, 'its condition is never evaluated', `open ${p.file}`, 'bind conditions to flows out of exclusive or inclusive gateways');
      } else if (flow.isDefault) {
        c.add('W-BINDING-FLOW', 'warning', loc, `flow ${flowId} is the gateway's default flow`, 'the condition is ignored: a default flow is taken when no other is true', `open ${p.file}`, 'remove the condition or make another flow the default');
      }
      c.ruleOfKind(b, fb.condition, ['condition'], `flows.${flowId}.condition`);
    }
  }
  for (const [process, ids] of byProcess) {
    if (ids.length > 1) c.add('E-BINDING-DUPLICATE', 'error', { object: ids[1]!, process }, `process ${process} has more than one binding: ${ids.join(', ')}`, `only ${ids[0]} is used`, 'look at the process field of the bindings', 'keep one binding per process');
  }
  for (const p of model.processes.values()) {
    if (!byProcess.has(p.id)) {
      c.add('I-UNBOUND-PROCESS', 'info', { process: p.id, file: p.file }, `process ${p.name} (${p.id}) has no binding`, 'it runs without business actions; gateways with several flows cannot decide', `bizmodel exec with a scenario of ${p.id}`, 'add a process-binding for it');
    }
  }
}

function checkAction(c: Checker, model: BusinessModel, b: ModelObject, p: ProcessInfo, elementId: string, a: import('@bizmodel/model').Action, path: string): void {
  const cat = model.catalog;
  const fields = (entity: string, values: Record<string, string>): void => {
    const e = cat.entities.get(entity);
    for (const [k, src] of Object.entries(values)) {
      if (e !== undefined && !e.fields.some((f) => f.key === k)) {
        c.add('E-REF-MISSING', 'error', { object: b.id, process: p.id, element: elementId, path: `${path}.values.${k}` }, `${e.name} has no field ${k}`, `the action at ${elementId} always fails`, `open catalog/process-binding/${b.id}.json`, `add the field to ${e.name} or remove ${k}`);
      }
      c.expression(b, src, `${path}.values.${k}`);
    }
  };
  switch (a.kind) {
    case 'create':
      if (c.ref(b, a.entity, 'entity', `${path}.entity`)) fields(a.entity, a.values);
      return;
    case 'update':
      if (c.ref(b, a.entity, 'entity', `${path}.entity`)) fields(a.entity, a.values);
      c.expression(b, a.id, `${path}.id`);
      return;
    case 'read':
    case 'delete':
      c.ref(b, a.entity, 'entity', `${path}.entity`);
      c.expression(b, a.id, `${path}.id`);
      return;
    case 'transition': {
      c.expression(b, a.id, `${path}.id`);
      if (!c.ref(b, a.machine, 'state-machine', `${path}.machine`)) return;
      const m = cat.machines.get(a.machine)!;
      if (!m.transitions.some((t) => t.id === a.transition)) {
        c.add('E-TRANSITION-UNKNOWN', 'error', { object: b.id, process: p.id, element: elementId, path: `${path}.transition` }, `${elementId} uses transition ${a.transition}, which ${m.name} does not have`, `every case reaching ${elementId} fails`, `open catalog/state-machine/${m.id}.json`, `use one of: ${m.transitions.map((t) => t.id).join(', ') || '(none)'}`);
      }
      return;
    }
    case 'calculate':
      if (a.rule !== undefined) c.ruleOfKind(b, a.rule, ['calculation'], `${path}.rule`);
      else c.expression(b, a.expression!, `${path}.expression`);
      return;
    case 'validate':
      c.ruleOfKind(b, a.rule, ['validation', 'condition'], `${path}.rule`);
      return;
    case 'externalCall':
      for (const [k, src] of Object.entries(a.request)) c.expression(b, src, `${path}.request.${k}`);
      return;
    case 'humanInput':
    case 'fail':
      return;
  }
}

function checkCall(c: Checker, model: BusinessModel, b: ModelObject, p: ProcessInfo, elementId: string, call: import('@bizmodel/model').CallBinding): void {
  const loc = { object: b.id, process: p.id, element: elementId, path: `elements.${elementId}.call` };
  const callee = model.processes.get(call.process);
  if (callee === undefined) {
    c.add('E-REF-MISSING', 'error', loc, `call activity ${elementId} calls process ${call.process}, which is not in the project`, `every case reaching ${elementId} fails`, `open catalog/process-binding/${b.id}.json`, 'correct call.process (lila-project.json processes[].id)');
    return;
  }
  const calledElement = p.calledElements.get(elementId);
  if (calledElement !== undefined && calledElement !== callee.bpmnProcessId) {
    c.add('W-CALLED-ELEMENT', 'warning', loc, `the BPMN calledElement of ${elementId} is ${calledElement}, but the binding calls ${callee.id} (BPMN id ${callee.bpmnProcessId})`, 'the diagram and the execution disagree about what is called', `open ${p.file}`, 'make calledElement match the called process');
  }
  const calleeBinding = model.catalog.bindingOf(callee.id);
  const own = model.catalog.get(b.id);
  if (calleeBinding !== undefined && own !== undefined) c.dependency(own, calleeBinding.id, `elements.${elementId}.call.process`);
  for (const [k, src] of Object.entries(call.inputs)) c.expression(b, src, `elements.${elementId}.call.inputs.${k}`);
  for (const [k, src] of Object.entries(call.outputs)) {
    const ast = c.expression(b, src, `elements.${elementId}.call.outputs.${k}`);
    if (ast === undefined || calleeBinding === undefined) continue;
    for (const field of resultFields(ast)) {
      if (!calleeBinding.contract.outputs.some((o) => o.name === field)) {
        c.add('E-CONTRACT-OUTPUT', 'error', { ...loc, path: `elements.${elementId}.call.outputs.${k}` }, `output ${k} reads result.${field}, which ${callee.name} does not declare as an output`, `the caller may read data the called process never promises`, `open catalog/process-binding/${calleeBinding.id}.json, contract.outputs`, `declare ${field} in the called process's contract or read a declared output`);
      }
    }
  }
  if (calleeBinding === undefined) return;
  for (const input of calleeBinding.contract.inputs) {
    if (input.required && !Object.prototype.hasOwnProperty.call(call.inputs, input.name)) {
      c.add('E-CONTRACT-INPUT', 'error', { ...loc, path: `elements.${elementId}.call.inputs` }, `call activity ${elementId} does not pass required input ${input.name} of ${callee.name}`, `the called process fails at its start (E-CONTRACT-INPUT)`, `open catalog/process-binding/${b.id}.json`, `add inputs.${input.name}`);
    }
  }
  for (const k of Object.keys(call.inputs)) {
    if (!calleeBinding.contract.inputs.some((i) => i.name === k)) {
      c.add('E-CONTRACT-INPUT', 'error', { ...loc, path: `elements.${elementId}.call.inputs.${k}` }, `call activity ${elementId} passes ${k}, which ${callee.name} does not declare as an input`, 'the value is passed but the contract does not promise to use it', `open catalog/process-binding/${calleeBinding.id}.json, contract.inputs`, `declare ${k} as an input of ${callee.name} or stop passing it`);
    }
  }
}

/** Nodes the case engine can reach: from the start events and the boundary events of reachable activities. */
function caseReachable(p: ProcessInfo): Set<string> {
  const g = p.graph;
  const seen = new Set<string>();
  const work = Object.keys(g.nodes).filter((id) => g.nodes[id]!.type === 'start' && g.nodes[id]!.incoming.length === 0);
  while (work.length > 0) {
    const n = work.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const f of g.nodes[n]?.outgoing ?? []) work.push(g.flows[f]!.to);
    for (const [id, node] of Object.entries(g.nodes)) {
      if (node.attachedTo !== undefined && (node.attachedTo === n || g.nodes[n]?.subprocessId === node.attachedTo)) work.push(id);
    }
  }
  return seen;
}

/** Timer, message, loop and multi-instance entries of one element binding (ADR-0010). */
function checkEventBinding(c: Checker, b: ModelObject, p: ProcessInfo, elementId: string, eb: import('@bizmodel/model').ElementBinding): void {
  const node = p.graph.nodes[elementId]!;
  const at = `elements.${elementId}`;
  const loc = { object: b.id, process: p.id, element: elementId };
  const open = `open catalog/process-binding/${b.id}.json`;
  if (eb.timer !== undefined) {
    if (node.isTimer !== true || node.type === 'start') {
      c.add('E-BINDING-ELEMENT', 'error', { ...loc, path: `${at}.timer` }, `timer is bound to ${elementId}, which is not an intermediate, boundary or event-gateway timer event`, 'the timer is never used', open, 'bind timer to a timer event');
    }
    if (eb.timer.date !== undefined) c.expression(b, eb.timer.date, `${at}.timer.date`);
  }
  if (eb.message !== undefined) {
    const role = node.messageRole;
    const ok = node.type === 'messageCatch' || role !== undefined;
    if (!ok) {
      c.add('E-BINDING-ELEMENT', 'error', { ...loc, path: `${at}.message` }, `message is bound to ${elementId}, a ${node.type} that neither sends nor receives messages`, 'the message is never sent or received', open, 'bind message to a message event, a send task or a receive task');
    }
    if (eb.message.correlation !== undefined) c.expression(b, eb.message.correlation, `${at}.message.correlation`);
    for (const [k, src] of Object.entries(eb.message.payload ?? {})) c.expression(b, src, `${at}.message.payload.${k}`);
    for (const [k, src] of Object.entries(eb.message.outputs ?? {})) c.expression(b, src, `${at}.message.outputs.${k}`);
    const receives = node.type === 'messageCatch' || role === 'receive' || role === 'start';
    if (receives && eb.message.payload !== undefined) {
      c.add('W-MESSAGE-FIELD', 'warning', { ...loc, path: `${at}.message.payload` }, `${elementId} receives messages, so its payload is ignored`, 'nothing is sent from here', open, 'use outputs to read the received message');
    }
    if (!receives && eb.message.outputs !== undefined) {
      c.add('W-MESSAGE-FIELD', 'warning', { ...loc, path: `${at}.message.outputs` }, `${elementId} sends messages, so its outputs are ignored`, 'nothing is received here', open, 'use payload to say what is sent');
    }
  }
  const isActivity = node.type === 'task';
  if (eb.loop !== undefined) {
    if (!isActivity || node.loop === undefined) {
      c.add('E-LOOP-MARKER', 'error', { ...loc, path: `${at}.loop` }, `loop is bound to ${elementId}, which has no standard loop marker in the BPMN`, 'the loop never runs', `open ${p.file}`, 'add the loop marker to the activity, or remove loop from the binding');
    }
    c.ruleOfKind(b, eb.loop.condition, ['condition'], `${at}.loop.condition`);
  }
  if (eb.multiInstance !== undefined) {
    if (!isActivity || node.multiInstance === undefined) {
      c.add('E-MI-MARKER', 'error', { ...loc, path: `${at}.multiInstance` }, `multiInstance is bound to ${elementId}, which has no multi-instance marker in the BPMN`, 'it runs once', `open ${p.file}`, 'add a sequential or parallel multi-instance marker, or remove multiInstance from the binding');
    }
    if (eb.multiInstance.collection !== undefined) c.expression(b, eb.multiInstance.collection, `${at}.multiInstance.collection`);
    if (eb.multiInstance.output !== undefined) c.expression(b, eb.multiInstance.output.value, `${at}.multiInstance.output.value`);
  }
}

/** Timers, messages, event-based gateways, markers and compensation of every process (ADR-0010). */
function checkCaseGraphs(c: Checker, model: BusinessModel): void {
  const sent = new Map<string, string>();
  const received = new Map<string, { process: string; element: string }>();
  const scenarioMessages = new Set<string>();
  for (const s of model.catalog.scenarios.values()) for (const m of s.messages ?? []) scenarioMessages.add(m.name);
  for (const p of model.processes.values()) {
    const g = p.graph;
    const b = model.catalog.bindingOf(p.id);
    const eb = (id: string): import('@bizmodel/model').ElementBinding | undefined => (b !== undefined && Object.prototype.hasOwnProperty.call(b.elements, id) ? b.elements[id] : undefined);
    const bindingFile = b === undefined ? `add a process-binding for ${p.id}` : `open catalog/process-binding/${b.id}.json`;
    const hasCompensation = Object.values(g.nodes).some((n) => n.type === 'compensationBoundary');
    for (const [id, node] of Object.entries(g.nodes)) {
      const loc = { ...(b === undefined ? {} : { object: b.id }), process: p.id, element: id, file: p.file };
      const label = `${id}${node.name ? ` (${node.name})` : ''}`;
      // Timers.
      // Timers of a process with no binding are the simulator's (their delays live in its scenarios).
      if (b !== undefined && node.isTimer === true && node.type !== 'start' && eb(id)?.timer === undefined) {
        const d = node.timerDefinition;
        if (d === undefined) {
          c.add('W-TIMER-NO-TIME', 'warning', loc, `timer ${label} has no duration or date`, 'it fires at once (as soon as the clock may move)', `bizmodel exec on a scenario of ${p.id}`, `bind elements.${id}.timer.duration (e.g. "P3D") or give the BPMN timer a timeDuration`);
        } else if (d.duration !== undefined && parseDuration(d.duration) === undefined) {
          c.add('E-TIMER-DEFINITION', 'error', loc, `timer ${label}: BPMN timeDuration ${JSON.stringify(d.duration)} is not an ISO 8601 duration of weeks, days, hours, minutes or seconds`, 'a case reaching it fails', `open ${p.file}`, 'use a duration like P3D or PT48H, or bind elements.' + id + '.timer');
        } else if (d.duration === undefined && d.date !== undefined && parseDateTime(d.date) === undefined) {
          c.add('E-TIMER-DEFINITION', 'error', loc, `timer ${label}: BPMN timeDate ${JSON.stringify(d.date)} is not a UTC date-time`, 'a case reaching it fails', `open ${p.file}`, 'use a date-time like 2026-01-05T09:00:00Z');
        } else if (d.duration === undefined && d.date === undefined && d.cycle !== undefined) {
          c.add('E-TIMER-DEFINITION', 'error', loc, `timer ${label} is a cycle (${d.cycle}), which the case engine does not run`, 'a case reaching it fails', `open ${p.file}`, 'give it a duration or a date');
        }
      }
      // Messages.
      const name = eb(id)?.message?.name ?? node.messageName;
      const receives = node.type === 'messageCatch' || node.messageRole === 'receive' || node.messageRole === 'start' || node.messageRole === 'catch';
      const sends = node.messageRole === 'throw' || node.messageRole === 'end' || node.messageRole === 'send';
      if (receives && name === undefined) {
        c.add('E-MESSAGE-NAME', 'error', loc, `${label} waits for a message but names none`, node.messageRole === 'start' ? 'no message can start the process' : 'a case reaching it fails', bindingFile, `bind elements.${id}.message.name, or give the BPMN event a message`);
      }
      if (sends && name === undefined) {
        c.add('W-MESSAGE-NAME', 'warning', loc, `${label} is a message sender with no message name`, 'it passes without sending anything', bindingFile, `bind elements.${id}.message.name`);
      }
      if (receives && name !== undefined && !received.has(name)) received.set(name, { process: p.id, element: id });
      if (sends && name !== undefined && !sent.has(name)) sent.set(name, p.id);
      // Event-based gateways.
      if (node.type === 'eventGateway') {
        if (node.outgoing.length === 0) {
          c.add('E-EVENTGW-NO-EVENTS', 'error', loc, `event-based gateway ${label} has no events to wait for`, 'a case reaching it fails', `open ${p.file}`, 'add outgoing flows to timer or message catch events (or receive tasks)');
        }
        for (const f of node.outgoing) {
          const to = g.flows[f]!.to;
          const t = g.nodes[to]!;
          const ok = t.type === 'timer' || t.type === 'messageCatch' || (t.type === 'task' && t.messageRole === 'receive');
          if (!ok) {
            c.add('E-EVENTGW-BRANCH', 'error', { ...loc, flow: f }, `event-based gateway ${label} leads to ${to}, a ${t.type}`, 'a case reaching the gateway fails', `open ${p.file}`, 'after an event-based gateway put only timer or message catch events or receive tasks');
          } else if (t.incoming.length > 1) {
            c.add('W-EVENTGW-BRANCH', 'warning', { ...loc, flow: f }, `branch ${to} of event-based gateway ${label} has other ways in`, 'a token reaching it another way waits on its own, outside the race', `open ${p.file}`, 'give each branch event only the gateway as its way in');
          }
        }
      }
      // Markers.
      if (node.type === 'task' && node.loop !== undefined) {
        const lb = eb(id)?.loop;
        if (lb === undefined) {
          c.add('E-LOOP-CONDITION', 'error', loc, `${label} has a standard loop marker but no loop condition`, 'a case reaching it fails (the case engine does not guess when a loop ends)', bindingFile, `bind elements.${id}.loop.condition to a condition rule`);
        }
        if ((lb?.maximum ?? node.loop.maximum) === undefined) {
          c.add('E-LOOP-NO-MAX', 'error', loc, `${label} has a loop with no maximum`, 'a case reaching it fails; an unbounded loop could run forever', bindingFile, `set elements.${id}.loop.maximum or the BPMN loopMaximum`);
        }
        if (eb(id)?.multiInstance !== undefined) {
          c.add('E-MI-MARKER', 'error', loc, `${label} has both loop and multiInstance bound`, 'only one marker can apply', bindingFile, 'keep the one that matches the BPMN marker');
        }
      }
      if (node.type === 'task' && node.multiInstance !== undefined && eb(id)?.multiInstance?.collection === undefined && node.multiInstance.cardinality === undefined) {
        c.add('E-MI-COLLECTION', 'error', loc, `${label} has a multi-instance marker but no collection and no loopCardinality`, 'a case reaching it fails: the number of instances is unknown', bindingFile, `bind elements.${id}.multiInstance.collection to a list (e.g. case.requests)`);
      }
      // Compensation.
      if (node.type === 'compensationBoundary') {
        if (node.attachedTo === undefined) {
          c.add('E-COMP-HOST', 'error', loc, `compensation boundary ${label} is not attached to an activity`, 'it never compensates anything', `open ${p.file}`, 'attach it to the activity it undoes');
        }
        const h = node.handler === undefined ? undefined : g.nodes[node.handler];
        if (h === undefined) {
          c.add('E-COMP-NO-HANDLER', 'error', loc, `compensation boundary ${label} has no handler`, 'compensation of its activity does nothing', `open ${p.file}`, 'connect it by an association to an activity marked isForCompensation');
        } else {
          if (h.forCompensation !== true) {
            c.add('W-COMP-HANDLER', 'warning', { ...loc, element: node.handler! }, `${node.handler} handles compensation but is not marked isForCompensation`, 'BPMN tools may show it as a normal activity', `open ${p.file}`, 'set isForCompensation="true" on the handler');
          }
          if (h.incoming.length > 0 || h.outgoing.length > 0) {
            c.add('E-COMP-HANDLER', 'error', { ...loc, element: node.handler! }, `compensation handler ${node.handler} has sequence flows`, 'it would run as a normal step as well as a handler', `open ${p.file}`, 'remove its sequence flows: a handler is reached only by its association');
          }
        }
      }
      if (node.type === 'compensationThrow') {
        if (!hasCompensation) {
          c.add('W-COMP-NOTHING', 'warning', loc, `${label} throws compensation, but no activity of ${p.name} has a compensation handler`, 'it never undoes anything', `open ${p.file}`, 'attach a compensation boundary with a handler to the activities to undo');
        } else if (node.activityRef !== undefined && !Object.values(g.nodes).some((n) => n.type === 'compensationBoundary' && n.attachedTo === node.activityRef)) {
          c.add('E-COMP-REF', 'error', loc, `${label} compensates ${node.activityRef}, which has no compensation boundary`, 'it never undoes anything', `open ${p.file}`, 'point activityRef at an activity with a compensation handler');
        }
      }
      if (node.forCompensation === true && !Object.values(g.nodes).some((n) => n.type === 'compensationBoundary' && n.handler === id)) {
        c.add('W-COMP-HANDLER', 'warning', loc, `${label} is marked isForCompensation but no compensation boundary uses it`, 'it never runs', `open ${p.file}`, 'connect a compensation boundary to it by an association');
      }
    }
  }
  for (const [name, where] of received) {
    if (!sent.has(name) && !scenarioMessages.has(name)) {
      c.add('W-MESSAGE-NO-SENDER', 'warning', { process: where.process, element: where.element }, `nothing in the model sends message “${name}”, and no scenario brings it`, 'a case waiting for it fails (E-MESSAGE-NEVER-ARRIVES) unless a scenario supplies it', `bizmodel exec on a scenario of ${where.process}`, `model the sender, or add {"name": ${JSON.stringify(name)}} to a scenario's messages`);
    }
  }
  for (const [name, process] of sent) {
    if (!received.has(name)) {
      c.add('W-MESSAGE-NO-RECEIVER', 'warning', { process }, `message “${name}” is sent but nothing receives it`, 'it stays in the mailbox (listed as undelivered in the run result)', `bizmodel exec on a scenario of ${process}`, 'add a receiver (message catch event, receive task or message start event) or remove the message');
    }
  }
}

function resultFields(ast: Ast): string[] {
  const out: string[] = [];
  const visit = (n: Ast): void => {
    if (n.t === 'member' && n.object.t === 'name' && n.object.name === 'result') out.push(n.field);
    for (const child of children(n)) visit(child);
  };
  visit(ast);
  return out;
}

function children(n: Ast): Ast[] {
  switch (n.t) {
    case 'member':
      return [n.object];
    case 'call':
      return [...n.args];
    case 'list':
      return [...n.items];
    case 'not':
    case 'neg':
      return [n.operand];
    case 'binary':
      return [n.left, n.right];
    case 'if':
      return [n.cond, n.then, n.else];
    default:
      return [];
  }
}

function checkScenarioRefs(c: Checker, model: BusinessModel): void {
  for (const s of model.catalog.scenarios.values()) {
    if (!model.processes.has(s.process)) {
      c.add('E-REF-MISSING', 'error', { object: s.id, path: 'process' }, `scenario ${s.name} runs process ${s.process}, which is not in the project`, 'the scenario cannot run', `open catalog/scenario/${s.id}.json`, 'correct the process id');
    }
    for (const e of Object.keys(s.initialStore)) c.ref(s, e, 'entity', `initialStore.${e}`);
  }
}

/* ------------------------------------------------------------ exploration */

/** Numbers worth trying: constants of the model and the scenario, and their neighbours. */
function boundaryNumbers(model: BusinessModel, s: ScenarioObject): Decimal[] {
  const found: Decimal[] = [Decimal.ZERO, Decimal.parse('-1')];
  const add = (d: Decimal): void => {
    for (const x of [d.sub(Decimal.ONE), d, d.add(Decimal.ONE)]) if (!found.some((y) => y.eq(x))) found.push(x);
  };
  const fromJson = (j: Json): void => {
    if (typeof j === 'number' && Number.isFinite(j) && Number.isInteger(j)) add(Decimal.fromNumber(j));
    else if (typeof j === 'string' && /^-?\d+$/.test(j) && j.length < 20) add(Decimal.parse(j));
  };
  for (const records of Object.values(s.initialStore)) for (const r of records) for (const v of Object.values(r)) fromJson(v);
  for (const v of Object.values(s.inputs)) fromJson(v);
  for (const r of model.catalog.rules.values()) {
    try {
      const visit = (n: Ast): void => {
        if (n.t === 'num' && n.value.isInteger()) add(n.value);
        children(n).forEach(visit);
      };
      visit(parseExpression(r.expression));
    } catch {
      // Reported by the static checks.
    }
  }
  return found;
}

interface Variant {
  readonly label: string;
  readonly input: RunInput;
}

function variantsOf(model: BusinessModel, s: ScenarioObject): Variant[] {
  const base = scenarioInput(s);
  const out: Variant[] = [];
  const numbers = boundaryNumbers(model, s);
  for (const [k, v] of Object.entries(s.inputs)) {
    const alts: Json[] = [];
    if (typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v))) {
      for (const d of numbers) alts.push(typeof v === 'number' ? Number(d.toString()) : d.toString());
    } else if (typeof v === 'boolean') alts.push(!v);
    else if (typeof v === 'string') alts.push('');
    for (const alt of alts) {
      if (JSON.stringify(alt) === JSON.stringify(v)) continue;
      out.push({ label: `inputs.${k} = ${JSON.stringify(alt)}`, input: { ...base, inputs: { ...s.inputs, [k]: alt } } });
    }
  }
  return out;
}

function explore(c: Checker, model: BusinessModel, maxVariants: number): { runs: number; variants: number; scenarios: number } {
  let runs = 0;
  let variants = 0;
  const seen = new Set<string>();
  const scenarios = [...model.catalog.scenarios.values()].filter((s) => model.processes.has(s.process));
  for (const s of scenarios) {
    let check;
    try {
      check = checkScenario(model, s.id);
    } catch (e) {
      if (!(e instanceof RunSetupError)) throw e;
      c.add('E-SCENARIO-SETUP', 'error', { object: s.id }, `scenario ${s.name} cannot start: ${e.message}`, 'the scenario proves nothing', c.repro(s.id), 'correct the scenario (initial store, inputs, process)');
      continue;
    }
    runs += 1;
    if (!check.passed) {
      c.add('E-SCENARIO-MISMATCH', 'error', { object: s.id, process: s.process }, `scenario ${s.name} does not behave as expected: ${check.mismatches.join('; ')}`, 'the model no longer does what this scenario says it should', c.repro(s.id), 'fix the model, or update the scenario if the new behaviour is intended');
    }
    const expectsViolation = s.expected?.outcome === 'invariant-violated';
    reportRun(c, seen, s, null, check.result, expectsViolation);
    if (expectsViolation) continue;
    for (const v of variantsOf(model, s)) {
      if (variants >= maxVariants) break;
      variants += 1;
      let result;
      try {
        result = createRun(model, v.input).runToEnd();
      } catch (e) {
        if (e instanceof RunSetupError) continue;
        throw e;
      }
      runs += 1;
      reportRun(c, seen, s, v.label, result, false);
    }
  }
  return { runs, variants, scenarios: scenarios.length };
}

function reportRun(c: Checker, seen: Set<string>, s: ScenarioObject, variant: string | null, result: import('./trace.js').RunResult, expectsViolation: boolean): void {
  const last = result.trace[result.trace.length - 1];
  const how = variant === null ? `scenario ${s.id}` : `scenario ${s.id} with ${variant}`;
  const run = variant === null ? c.repro(s.id) : `${c.repro(s.id)}, with ${variant} (or createRun with the scenario's inputs changed so)`;
  const at = last === undefined ? '' : `; it happens at step ${last.step}, element ${last.element.id} (${last.element.name || last.element.type}) of process ${last.frame.process}`;
  if (!expectsViolation) {
    for (const v of result.invariantViolations) {
      const key = `inv|${v.rule}|${s.process}`;
      if (seen.has(key)) continue;
      seen.add(key);
      c.add('E-INVARIANT-VIOLATION', 'error', { object: v.rule, process: s.process, ...(last === undefined ? {} : { element: last.element.id }) }, `${v.message} (found by the bounded exploration, in ${how})`, `process ${s.process} can leave the data in a state the invariant forbids`, `${run}${at}`, 'add a validation or gateway condition before the step that breaks it, or correct the invariant if it is wrong');
    }
  }
  if (result.outcome === 'step-limit') {
    const key = `limit|${s.process}`;
    if (!seen.has(key)) {
      seen.add(key);
      c.add('W-STEP-LIMIT', 'warning', { process: s.process }, `${how} stopped at the step limit`, 'the process may loop without end for some inputs', `${run}${at}`, 'add a loop exit condition, or raise maxSteps if the loop is intended');
    }
  }
  if (result.failure?.code === 'E-NO-OUTCOME' || result.failure?.code === 'E-NO-CONDITION') {
    const key = `outcome|${result.failure.process}|${result.failure.element}`;
    if (!seen.has(key)) {
      seen.add(key);
      c.add('W-NO-OUTCOME', 'warning', { process: result.failure.process, element: result.failure.element }, `gateway ${result.failure.element} could not decide in ${how}: ${result.failure.message}`, 'some inputs reach a gateway that has no way to go', `${run}${at}`, 'add a default flow or a condition that covers these inputs');
    }
  }
  for (const step of result.trace) {
    const note = step.decision?.explanation.find((l) => l.startsWith('note: '));
    if (note === undefined) continue;
    const key = `overlap|${step.frame.process}|${step.element.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    c.add('W-GATEWAY-OVERLAP', 'warning', { process: step.frame.process, element: step.element.id }, `exclusive gateway ${step.element.id}: more than one condition was true in ${how}`, 'the gateway took the first; the order of flows decides the outcome', `${run} (step ${step.step})`, 'make the conditions exclusive');
  }
}

/* -------------------------------------------------------------- entry */

/** Validates a project: static checks plus a bounded exploration. Never throws for a bad model. */
export function validateProject(model: BusinessModel, options: ValidateOptions = {}): ValidationReport {
  const c = new Checker(model, options.projectPath ?? '<project>');
  for (const p of model.problems) {
    c.add(p.code, 'error', { file: p.path }, p.message, 'this file is left out of the model', `open ${p.path}`, 'correct the file; it is kept as it is until then');
  }
  for (const p of model.processes.values()) {
    const reachable = caseReachable(p);
    for (const e of p.structural.errors) {
      // Elements the simulator's profile refuses but the case engine runs (graph.ts), and
      // compensation handlers, which no sequence flow reaches on purpose.
      if (e.id !== undefined && (p.graph.caseOnly.has(e.id) || (e.code === 'E-INALCANZABLE' && (reachable.has(e.id) || p.graph.nodes[e.id]?.forCompensation === true)))) continue;
      c.add(e.code, 'error', { process: p.id, element: e.id, file: p.file }, e.message, 'the process is structurally broken; runs through it may fail', `lila validate ${p.file}`, 'correct the BPMN');
    }
    for (const w of p.structural.warnings) {
      if (w.code === 'W-COND' || w.code === 'W-MSGFLOW') continue; // Conditions come from the binding; message flows are not executed.
      c.add(w.code, 'warning', { process: p.id, element: w.id, file: p.file }, w.message, 'see the upstream validation notes', `lila validate ${p.file}`, 'see docs/SEMANTICS.md');
    }
  }
  for (const o of model.catalog.objects()) idPrefixIssues(c, o);
  checkModules(c, model);
  checkEntities(c, model);
  checkMachines(c, model);
  checkRules(c, model);
  checkBindings(c, model);
  checkCaseGraphs(c, model);
  checkScenarioRefs(c, model);
  const covered = options.explore === false ? { runs: 0, variants: 0, scenarios: 0 } : explore(c, model, options.maxVariants ?? 300);
  // Rules that can never hold, alone or together (bounded grid of boundary values; satisfiable.ts).
  const sat = options.explore === false ? undefined : findUnsatisfiableRules(model, options.projectPath ?? '<project>');
  for (const f of sat?.findings ?? []) {
    c.add(f.code, 'warning', { object: f.rules[0]!, ...(f.process === undefined ? {} : { process: f.process }), ...(f.element === undefined ? {} : { element: f.element }) }, f.message, f.affected, f.reproduce, f.fix);
  }
  const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  const issues = c.issues
    .map((issue, i) => ({ issue, i }))
    .sort((a, b) => order[a.issue.severity] - order[b.issue.severity] || a.i - b.i)
    .map((x) => x.issue);
  const label =
    `Bounded check, not exhaustive: ${covered.runs} run(s) of ${covered.scenarios} stored scenario(s) and ${covered.variants} generated boundary variant(s), ` +
    `at most ${DEFAULT_MAX_STEPS} steps each. Inputs and data outside these runs were not tried.` +
    (sat === undefined || sat.rulesTried + sat.pairsTried === 0
      ? ''
      : ` Rules that can never hold: ${sat.rulesTried} rule(s) and ${sat.pairsTried} pair(s) tried on boundary values (${sat.evaluations} evaluation(s)); other values were not tried.`);
  return {
    issues,
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warning').length,
    bounded: { ...covered, maxSteps: DEFAULT_MAX_STEPS, label },
  };
}
