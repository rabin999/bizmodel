/**
 * A bounded search for rules that can never hold and for rules that can never hold together
 * (validation finding, Dec 2026: contradictory rules were not looked for).
 *
 * Each rule (and each set of rules that must all hold at the same time: an entity's validations and
 * invariants, the `validate` actions of one process step) is evaluated over a small grid of
 * boundary values for the fields it reads: the numbers written in the rules, their neighbours and
 * the midpoints between them, `true`/`false`, enum values and states, and the texts the rules
 * mention. Only rules that read plain `case.<field>` or `record.<field>` values are tried; rules
 * that read stored records (`@entity`, lookups), nested fields or fields of unknown type are left
 * out. A finding means "never true in the combinations tried", never a proof: values outside the
 * grid were not tried. Pure and deterministic, like the rest of the validation.
 */
import {
  Decimal,
  evaluateRule,
  fromJson,
  parseExpression,
  VirtualStore,
  type Ast,
  type RuleObject,
  objectValue,
  type Value,
} from '@bizmodel/model';
import type { BusinessModel } from './project.js';

/** At most this many value combinations for one rule or one pair. */
export const MAX_COMBINATIONS = 4096;
/** At most this many evaluations for the whole project. */
export const MAX_EVALUATIONS = 200_000;

export interface SatisfiabilityFinding {
  readonly code: 'W-RULE-NEVER-TRUE' | 'W-RULES-CONTRADICT';
  readonly rules: readonly string[];
  readonly message: string;
  readonly affected: string;
  readonly reproduce: string;
  readonly fix: string;
  /** Where the rules apply together (an entity or a process step), for the issue location. */
  readonly process?: string;
  readonly element?: string;
}

export interface SatisfiabilityReport {
  readonly findings: readonly SatisfiabilityFinding[];
  /** Rules (and pairs) actually tried, and the evaluations spent. */
  readonly rulesTried: number;
  readonly pairsTried: number;
  readonly evaluations: number;
}

type Scope = 'case' | 'record';
type Domain = readonly Value[];

interface Reads {
  /** Field keys read as `case.<key>` / `record.<key>`. */
  readonly fields: Map<string, Scope>;
  readonly numbers: Decimal[];
  readonly texts: string[];
  /** False when the rule reads something the grid cannot supply. */
  supported: boolean;
}

function children(n: Ast): readonly Ast[] {
  switch (n.t) {
    case 'member':
      return [n.object];
    case 'call':
      return n.args;
    case 'list':
      return n.items;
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

/** What a rule reads, following `@rule` references. */
function readsOf(ruleId: string, rules: ReadonlyMap<string, RuleObject>): Reads {
  const reads: Reads = { fields: new Map(), numbers: [], texts: [], supported: true };
  const done = new Set<string>();
  const visitRule = (id: string): void => {
    if (done.has(id) || !reads.supported) return;
    done.add(id);
    const rule = rules.get(id);
    if (rule === undefined) {
      reads.supported = false;
      return;
    }
    let ast: Ast;
    try {
      ast = parseExpression(rule.expression);
    } catch {
      reads.supported = false;
      return;
    }
    const stack: Ast[] = [ast];
    while (stack.length > 0 && reads.supported) {
      const n = stack.pop()!;
      switch (n.t) {
        case 'num':
          reads.numbers.push(n.value);
          break;
        case 'str':
          reads.texts.push(n.value);
          break;
        case 'ref':
          if (rules.has(n.id)) visitRule(n.id);
          else reads.supported = false; // An entity: needs stored records.
          break;
        case 'name':
          // Only `case.<field>` and `record.<field>` (handled under member) are supplied.
          reads.supported = false;
          break;
        case 'member':
          if (n.object.t === 'name' && (n.object.name === 'case' || n.object.name === 'record')) {
            const scope = n.object.name;
            const prev = reads.fields.get(n.field);
            if (prev !== undefined && prev !== scope) reads.supported = false;
            reads.fields.set(n.field, scope);
          } else reads.supported = false; // Nested or computed reads.
          break;
        case 'call':
          if (n.fn === 'lookup' || n.fn === 'count' || n.fn === 'sum' || n.fn === 'all' || n.fn === 'any' || n.fn === 'find') reads.supported = false;
          stack.push(...n.args);
          break;
        default:
          stack.push(...children(n));
      }
    }
  };
  visitRule(ruleId);
  return reads;
}

function uniqueValues(values: readonly Value[]): Value[] {
  const out: Value[] = [];
  for (const v of values) {
    if (!out.some((x) => (x instanceof Decimal && v instanceof Decimal ? x.eq(v) : x === v))) out.push(v);
  }
  return out;
}

/** Numbers to try: the constants, their neighbours, zero, and the midpoints between them. */
function numberDomain(constants: readonly Decimal[], extra: readonly Decimal[]): Decimal[] {
  const base: Decimal[] = [Decimal.ZERO];
  for (const c of [...constants, ...extra]) base.push(c.sub(Decimal.ONE), c, c.add(Decimal.ONE));
  const sorted = (uniqueValues(base) as Decimal[]).sort((a, b) => a.cmp(b));
  const two = Decimal.parse('2');
  const out: Decimal[] = [];
  sorted.forEach((d, i) => {
    out.push(d);
    const next = sorted[i + 1];
    if (next !== undefined) out.push(d.add(next).div(two));
  });
  return out;
}

/**
 * Texts to try: empty, a plain word, every literal the rules mention alone and between other
 * characters, all of them joined (for contains / startsWith / endsWith together), and texts as
 * long as the small numbers in the rules and one longer (for len comparisons).
 */
function textDomain(reads: Reads, seen: readonly string[]): Value[] {
  const lits = [...new Set(reads.texts)].slice(0, 8);
  const out: string[] = ['', 'x', ...lits, ...lits.map((l) => `x${l}x`), `x${lits.join('x')}x`, ...seen];
  for (const n of reads.numbers) {
    if (!n.isInteger() || n.isNegative() || n.cmp(Decimal.parse('64')) > 0) continue;
    const k = Number(n.toString());
    for (const len of [k, k + 1]) out.push(`x${lits.join('x')}x`.padEnd(len, 'x'));
  }
  return uniqueValues(out);
}

class Types {
  /** Case field → the JSON kinds seen in scenario inputs. */
  private readonly caseKinds = new Map<string, Set<string>>();
  private readonly caseNumbers: Decimal[] = [];
  private readonly caseTexts = new Map<string, string[]>();

  constructor(private readonly model: BusinessModel) {
    for (const s of model.catalog.scenarios.values()) {
      for (const [k, v] of Object.entries(s.inputs)) {
        const kind = v === null ? 'null' : typeof v === 'number' ? 'number' : typeof v === 'string' ? 'text' : typeof v === 'boolean' ? 'boolean' : 'other';
        const set = this.caseKinds.get(k) ?? new Set<string>();
        set.add(kind);
        this.caseKinds.set(k, set);
        const val = fromJson(v);
        if (val instanceof Decimal) this.caseNumbers.push(val);
        if (typeof val === 'string') this.caseTexts.set(k, [...(this.caseTexts.get(k) ?? []), val]);
      }
    }
  }

  /** The values to try for `case.<key>`, or undefined when its type is unknown. */
  caseDomain(key: string, reads: Reads): Domain | undefined {
    const kinds = [...(this.caseKinds.get(key) ?? [])].filter((k) => k !== 'null');
    if (kinds.length !== 1) return undefined;
    if (kinds[0] === 'number') return numberDomain(reads.numbers, []);
    if (kinds[0] === 'boolean') return [true, false];
    if (kinds[0] === 'text') return textDomain(reads, this.caseTexts.get(key) ?? []);
    return undefined;
  }

  /** The values to try for `record.<key>` of `entityId`, or undefined when unknown. */
  recordDomain(entityId: string, key: string, reads: Reads): Domain | undefined {
    const entity = this.model.catalog.entities.get(entityId);
    if (entity === undefined) return undefined;
    if (key === 'state') {
      const machine = this.model.catalog.machineOf(entityId);
      return machine === undefined ? undefined : machine.states;
    }
    const field = entity.fields.find((f) => f.key === key);
    if (field === undefined) return key === 'id' ? textDomain(reads, []) : undefined;
    switch (field.type) {
      case 'number':
      case 'decimal': {
        const extra = typeof field.default === 'number' ? [Decimal.fromNumber(field.default)] : [];
        return numberDomain(reads.numbers, extra);
      }
      case 'boolean':
        return [true, false];
      case 'enum':
        return field.values ?? undefined;
      case 'text':
      case 'reference':
        return textDomain(reads, []);
      default:
        return undefined; // Dates: not tried.
    }
  }
}

interface Grid {
  readonly keys: readonly string[];
  readonly domains: readonly Domain[];
  readonly size: number;
}

function gridOf(reads: Reads, scope: { entity?: string }, types: Types): Grid | undefined {
  if (!reads.supported || reads.fields.size === 0) return undefined;
  const keys = [...reads.fields.keys()].sort();
  const domains: Domain[] = [];
  let size = 1;
  for (const k of keys) {
    const where = reads.fields.get(k)!;
    let d: Domain | undefined;
    if (where === 'record') d = scope.entity === undefined ? undefined : types.recordDomain(scope.entity, k, reads);
    else d = scope.entity === undefined ? types.caseDomain(k, reads) : undefined;
    if (d === undefined || d.length === 0) return undefined;
    domains.push(d);
    size *= d.length;
    if (size > MAX_COMBINATIONS) return undefined;
  }
  return { keys, domains, size };
}

function mergeReads(a: Reads, b: Reads): Reads {
  const fields = new Map(a.fields);
  let supported = a.supported && b.supported;
  for (const [k, s] of b.fields) {
    if (fields.has(k) && fields.get(k) !== s) supported = false;
    fields.set(k, s);
  }
  return { fields, numbers: [...a.numbers, ...b.numbers], texts: [...a.texts, ...b.texts], supported };
}

/** The name an entity's record carries, as the store builds it. */
function varsOf(grid: Grid, index: number, entityName: string | undefined): Map<string, Value> {
  const caseFields: [string, Value][] = [];
  const recordFields: [string, Value][] = [];
  let rest = index;
  grid.keys.forEach((k, i) => {
    const d = grid.domains[i]!;
    const v = d[rest % d.length]!;
    rest = Math.floor(rest / d.length);
    (entityName === undefined ? caseFields : recordFields).push([k, v]);
  });
  const vars = new Map<string, Value>();
  if (entityName === undefined) vars.set('case', objectValue('case', caseFields));
  else vars.set('record', objectValue(`${entityName} (tried)`, recordFields));
  return vars;
}

function describeGrid(grid: Grid, scope: string): string {
  return grid.keys
    .map((k, i) => {
      const d = grid.domains[i]!;
      const shown = d.slice(0, 6).map((v) => (v instanceof Decimal ? v.toString() : JSON.stringify(v))).join(', ');
      return `${scope}.${k} ∈ {${shown}${d.length > 6 ? `, … ${d.length - 6} more` : ''}}`;
    })
    .join('; ');
}

/** Runs the bounded search over the whole model. */
export function findUnsatisfiableRules(model: BusinessModel, projectPath = '<project>'): SatisfiabilityReport {
  const cat = model.catalog;
  const host = new VirtualStore(cat);
  const types = new Types(model);
  const findings: SatisfiabilityFinding[] = [];
  let evaluations = 0;
  let rulesTried = 0;
  let pairsTried = 0;
  const readsCache = new Map<string, Reads>();
  const reads = (id: string): Reads => {
    let r = readsCache.get(id);
    if (r === undefined) {
      r = readsOf(id, cat.rules);
      readsCache.set(id, r);
    }
    return r;
  };

  /** `true` / `false` / `undefined` (error: neither counts as holding). */
  const holds = (ruleId: string, vars: Map<string, Value>): boolean | undefined => {
    evaluations += 1;
    try {
      return evaluateRule(ruleId, vars, host).value === true;
    } catch {
      return undefined;
    }
  };

  // Where each rule applies: an entity (record) or a process (case).
  const entityOf = new Map<string, string>();
  for (const e of cat.entities.values()) for (const v of e.validations) if (!entityOf.has(v)) entityOf.set(v, e.id);
  for (const r of cat.rules.values()) if (r.entity !== undefined && (r.kind === 'invariant' || r.kind === 'validation')) entityOf.set(r.id, r.entity);

  // 1. Single rules that never hold.
  const neverTrue = new Set<string>();
  for (const r of cat.rules.values()) {
    if (r.kind === 'calculation') continue;
    if (evaluations >= MAX_EVALUATIONS) break;
    const entity = entityOf.get(r.id);
    const grid = gridOf(reads(r.id), entity === undefined ? {} : { entity }, types);
    if (grid === undefined) continue;
    const entityName = entity === undefined ? undefined : cat.entities.get(entity)?.name ?? entity;
    rulesTried += 1;
    let clean = 0;
    let found = false;
    for (let i = 0; i < grid.size && !found; i += 1) {
      const h = holds(r.id, varsOf(grid, i, entityName));
      if (h !== undefined) clean += 1;
      if (h === true) found = true;
    }
    if (clean === 0) continue; // Every try failed to evaluate: nothing to claim.
    if (found) continue;
    neverTrue.add(r.id);
    const scope = entity === undefined ? 'case' : 'record';
    const affected =
      r.kind === 'validation'
        ? `every ${entity === undefined ? 'case' : `record of ${entityName}`} checked with it is rejected`
        : r.kind === 'invariant'
          ? `every ${entity === undefined ? 'state of the data' : `record of ${entityName}`} breaks it`
          : 'what it guards never happens (a flow or step that depends on it is never taken)';
    findings.push({
      code: 'W-RULE-NEVER-TRUE',
      rules: [r.id],
      message: `${r.kind} rule "${r.name}" (${r.id}) was false in every one of the ${grid.size} value combination(s) tried (bounded, not exhaustive: ${describeGrid(grid, scope)})`,
      affected,
      reproduce: `bizmodel check ${projectPath}; open catalog/rule/${r.id}.json, field expression`,
      fix: 'correct the expression (look for conditions that exclude each other, such as x > 5 and x < 3)',
    });
  }

  // 2. Pairs that must hold together but never do.
  const groups: { rules: string[]; entity?: string; process?: string; element?: string; where: string }[] = [];
  for (const e of cat.entities.values()) {
    const list = [...new Set([...e.validations, ...[...cat.rules.values()].filter((r) => r.entity === e.id && r.kind === 'invariant').map((r) => r.id)])];
    if (list.length >= 2) groups.push({ rules: list, entity: e.id, where: `every record of ${e.name} (${e.id})` });
  }
  for (const b of cat.bindings.values()) {
    for (const [element, eb] of Object.entries(b.elements)) {
      const list = [...new Set(eb.actions.filter((a) => a.kind === 'validate').map((a) => (a as { rule: string }).rule))].filter((id) => !entityOf.has(id));
      if (list.length >= 2) groups.push({ rules: list, process: b.process, element, where: `step ${element} of ${b.process}` });
    }
  }
  const reportedPairs = new Set<string>();
  for (const g of groups) {
    for (let i = 0; i < g.rules.length; i += 1) {
      for (let j = i + 1; j < g.rules.length; j += 1) {
        if (evaluations >= MAX_EVALUATIONS) break;
        const [a, b] = [g.rules[i]!, g.rules[j]!].sort() as [string, string];
        const key = `${a}|${b}|${g.entity ?? ''}`;
        if (reportedPairs.has(key) || neverTrue.has(a) || neverTrue.has(b)) continue;
        if (!cat.rules.has(a) || !cat.rules.has(b)) continue;
        const merged = mergeReads(reads(a), reads(b));
        const grid = gridOf(merged, g.entity === undefined ? {} : { entity: g.entity }, types);
        if (grid === undefined) continue;
        const entityName = g.entity === undefined ? undefined : cat.entities.get(g.entity)?.name ?? g.entity;
        pairsTried += 1;
        let aTrue = false;
        let bTrue = false;
        let both = false;
        for (let k = 0; k < grid.size && !both; k += 1) {
          const vars = varsOf(grid, k, entityName);
          const ha = holds(a, vars);
          const hb = holds(b, vars);
          aTrue ||= ha === true;
          bTrue ||= hb === true;
          both = ha === true && hb === true;
        }
        if (both || !aTrue || !bTrue) continue;
        reportedPairs.add(key);
        const ra = cat.rules.get(a)!;
        const rb = cat.rules.get(b)!;
        findings.push({
          code: 'W-RULES-CONTRADICT',
          rules: [a, b],
          ...(g.process === undefined ? {} : { process: g.process }),
          ...(g.element === undefined ? {} : { element: g.element }),
          message:
            `rules "${ra.name}" (${a}) and "${rb.name}" (${b}) must both hold for ${g.where}, but no tried combination made both true; ` +
            `each holds on its own (bounded, not exhaustive: ${grid.size} combination(s) of ${describeGrid(grid, g.entity === undefined ? 'case' : 'record')})`,
          affected: g.entity === undefined ? `${g.where} always fails` : `no record of ${entityName} can satisfy both, so every save or check of one fails`,
          reproduce: `bizmodel check ${projectPath}; compare catalog/rule/${a}.json and catalog/rule/${b}.json`,
          fix: 'decide which rule is right and correct the other, or make them apply to different cases',
        });
      }
    }
  }
  return { findings, rulesTried, pairsTried, evaluations };
}
