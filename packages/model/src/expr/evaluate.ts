/**
 * The interpreter of the expression language (ADR-0004). It walks the AST; it never calls `eval`,
 * `Function` or any host function by name. Only the built-ins below exist. Every evaluation is
 * deterministic (no clock, no randomness) and bounded (operations, rule depth, sizes).
 *
 * Strictness: an unknown name, field, function or id is an error, never `false`. `and`, `or`,
 * `not` and `if` need booleans; `nothing` (null) there is an error too, so missing data never
 * passes a check silently.
 */
import { Decimal, DecimalError } from '../decimal.js';
import type { RuleObject } from '../schema.js';
import { ExpressionError, parseExpression, type Ast } from './parse.js';
import { formatValue, isObjectValue, typeName, valuesEqual, type ObjectValue, type Value } from './values.js';

export const MAX_OPERATIONS = 200_000;
export const MAX_RULE_DEPTH = 16;
export const MAX_TEXT = 10_000;
export const MAX_LIST = 10_000;

/** What `@id` can mean and how to read entity records. Supplied by the caller (store, model). */
export interface EvalHost {
  rule(id: string): RuleObject | undefined;
  /** Display name of an entity, or `undefined` if `id` is not an entity. */
  entityName(id: string): string | undefined;
  /** All records of an entity, in a stable order. */
  records(entityId: string): readonly ObjectValue[];
  /** One record by its id, or null. */
  lookup(entityId: string, recordId: string): ObjectValue | null;
}

export interface Evaluation {
  readonly value: Value;
  /** `source → value`, one line. */
  readonly summary: string;
  /** How the value came about: comparisons, rule references, lookups, in order. */
  readonly lines: readonly string[];
}

interface EntityRefValue {
  readonly kind: 'entity';
  readonly id: string;
}

type Inner = Value | EntityRefValue;

function isEntityRef(v: Inner): v is EntityRefValue {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Decimal) && (v as EntityRefValue).kind === 'entity';
}

const AST_CACHE_LIMIT = 2000;
const astCache = new Map<string, Ast>();

/** Parses with a small bounded cache (parsing is pure, so caching keeps determinism). */
export function compile(src: string): Ast {
  const hit = astCache.get(src);
  if (hit !== undefined) return hit;
  const ast = parseExpression(src);
  if (astCache.size >= AST_CACHE_LIMIT) astCache.clear();
  astCache.set(src, ast);
  return ast;
}

class Evaluator {
  private ops = 0;
  readonly lines: string[] = [];
  private readonly ruleStack: string[] = [];

  constructor(
    private readonly host: EvalHost,
    private readonly rootSource: string,
  ) {}

  private tick(at: number): void {
    this.ops += 1;
    if (this.ops > MAX_OPERATIONS) throw new ExpressionError('E-EXPR-LIMIT', `evaluation took more than ${MAX_OPERATIONS} operations`, at);
  }

  private note(text: string): void {
    if (this.lines.length < 200) this.lines.push(`${'  '.repeat(this.ruleStack.length)}${text}`);
  }

  private src(n: Ast, source: string): string {
    return source.slice(n.start, n.end);
  }

  evalValue(n: Ast, vars: ReadonlyMap<string, Value>, source: string): Value {
    const v = this.walk(n, vars, source);
    if (isEntityRef(v)) {
      throw new ExpressionError('E-EXPR-TYPE', `@${v.id} is an entity, not a value; use it inside lookup, count, sum, all, any or find`, n.start);
    }
    return v;
  }

  private bool(n: Ast, vars: ReadonlyMap<string, Value>, source: string, what: string): boolean {
    const v = this.evalValue(n, vars, source);
    if (typeof v !== 'boolean') {
      const hint = v === null ? ' (the data is missing; check it with exists(...) first)' : '';
      throw new ExpressionError('E-EXPR-TYPE', `${what} needs true or false, but ${this.src(n, source)} is ${formatValue(v)}${hint}`, n.start);
    }
    return v;
  }

  private num(n: Ast, vars: ReadonlyMap<string, Value>, source: string, what: string): Decimal {
    const v = this.evalValue(n, vars, source);
    if (!(v instanceof Decimal)) {
      const hint = v === null ? ' (the data is missing)' : '';
      throw new ExpressionError('E-EXPR-TYPE', `${what} needs a number, but ${this.src(n, source)} is ${typeName(v)} ${formatValue(v)}${hint}`, n.start);
    }
    return v;
  }

  private decimal<T>(at: number, f: () => T): T {
    try {
      return f();
    } catch (e) {
      if (e instanceof DecimalError) throw new ExpressionError('E-EXPR-NUMBER', e.message, at);
      throw e;
    }
  }

  walk(n: Ast, vars: ReadonlyMap<string, Value>, source: string): Inner {
    this.tick(n.start);
    switch (n.t) {
      case 'num':
      case 'str':
      case 'bool':
        return n.value;
      case 'null':
        return null;
      case 'name': {
        if (!vars.has(n.name)) {
          const known = [...vars.keys()].join(', ') || 'none';
          throw new ExpressionError('E-EXPR-NAME', `unknown name ${n.name} (known here: ${known})`, n.start);
        }
        return vars.get(n.name)!;
      }
      case 'ref':
        return this.ref(n, vars);
      case 'member': {
        const obj = this.evalValue(n.object, vars, source);
        if (obj === null) {
          throw new ExpressionError('E-EXPR-NULL', `cannot read .${n.field} of nothing: ${this.src(n.object, source)} is missing (check it with exists(...) first)`, n.start);
        }
        if (!isObjectValue(obj)) {
          throw new ExpressionError('E-EXPR-TYPE', `cannot read .${n.field} of ${typeName(obj)} ${formatValue(obj)}`, n.start);
        }
        if (!obj.fields.has(n.field)) {
          const known = [...obj.fields.keys()].join(', ') || 'none';
          throw new ExpressionError('E-EXPR-NAME', `${obj.label} has no field ${n.field} (fields: ${known})`, n.start);
        }
        return obj.fields.get(n.field)!;
      }
      case 'list': {
        if (n.items.length > MAX_LIST) throw new ExpressionError('E-EXPR-LIMIT', 'list too long', n.start);
        return n.items.map((item) => this.evalValue(item, vars, source));
      }
      case 'not':
        return !this.bool(n.operand, vars, source, 'not');
      case 'neg':
        return this.decimal(n.start, () => this.num(n.operand, vars, source, 'minus').neg());
      case 'if': {
        const c = this.bool(n.cond, vars, source, 'if');
        this.note(`${this.src(n.cond, source)} → ${c} (if)`);
        return this.evalValue(c ? n.then : n.else, vars, source);
      }
      case 'binary':
        return this.binary(n, vars, source);
      case 'call':
        return this.call(n, vars, source);
    }
  }

  private ref(n: Extract<Ast, { t: 'ref' }>, vars: ReadonlyMap<string, Value>): Inner {
    const rule = this.host.rule(n.id);
    if (rule !== undefined) {
      if (this.ruleStack.includes(n.id)) {
        throw new ExpressionError('E-EXPR-RULE-CYCLE', `rule ${n.id} refers to itself through ${[...this.ruleStack, n.id].join(' → ')}`, n.start);
      }
      if (this.ruleStack.length >= MAX_RULE_DEPTH) {
        throw new ExpressionError('E-EXPR-LIMIT', `rules nested deeper than ${MAX_RULE_DEPTH}`, n.start);
      }
      let ast: Ast;
      try {
        ast = compile(rule.expression);
      } catch (e) {
        if (e instanceof ExpressionError) throw new ExpressionError(e.code, `in rule ${n.id}: ${e.message}`, n.start);
        throw e;
      }
      this.ruleStack.push(n.id);
      let value: Value;
      try {
        value = this.evalValue(ast, vars, rule.expression);
      } catch (e) {
        if (e instanceof ExpressionError && !e.message.startsWith('in rule ')) {
          throw new ExpressionError(e.code, `in rule ${n.id} (${rule.name}): ${e.message}`, n.start);
        }
        throw e;
      } finally {
        this.ruleStack.pop();
      }
      const why = rule.explanation === undefined ? '' : ` — ${rule.explanation}`;
      this.note(`rule "${rule.name}" (${n.id}) → ${formatValue(value)}${why}`);
      return value;
    }
    if (this.host.entityName(n.id) !== undefined) return { kind: 'entity', id: n.id };
    throw new ExpressionError('E-EXPR-NAME', `unknown id @${n.id}: no rule or entity has it`, n.start);
  }

  private binary(n: Extract<Ast, { t: 'binary' }>, vars: ReadonlyMap<string, Value>, source: string): Value {
    const { op } = n;
    if (op === 'and' || op === 'or') {
      const l = this.bool(n.left, vars, source, op);
      if (op === 'and' && !l) return false;
      if (op === 'or' && l) return true;
      return this.bool(n.right, vars, source, op);
    }
    const l = this.evalValue(n.left, vars, source);
    const r = this.evalValue(n.right, vars, source);
    const text = `${this.src(n.left, source)} (${formatValue(l)}) ${op} ${this.src(n.right, source)} (${formatValue(r)})`;
    let result: Value;
    switch (op) {
      case '==':
      case '!=': {
        const eq = valuesEqual(l, r);
        if (eq === undefined) {
          throw new ExpressionError('E-EXPR-TYPE', `cannot compare ${typeName(l)} with ${typeName(r)} in ${this.src(n, source)}`, n.start);
        }
        result = op === '==' ? eq : !eq;
        this.note(`${text} → ${result}`);
        return result;
      }
      case '<':
      case '<=':
      case '>':
      case '>=': {
        let c: number;
        if (l instanceof Decimal && r instanceof Decimal) c = l.cmp(r);
        else if (typeof l === 'string' && typeof r === 'string') c = l < r ? -1 : l > r ? 1 : 0;
        else {
          const hint = l === null || r === null ? ' (the data is missing)' : '';
          throw new ExpressionError('E-EXPR-TYPE', `cannot order ${typeName(l)} and ${typeName(r)} in ${this.src(n, source)}${hint}`, n.start);
        }
        result = op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
        this.note(`${text} → ${result}`);
        return result;
      }
      case 'in': {
        if (!Array.isArray(r)) throw new ExpressionError('E-EXPR-TYPE', `the right side of in must be a list, not ${typeName(r)}`, n.right.start);
        result = r.some((item) => valuesEqual(l, item) === true);
        this.note(`${text} → ${result}`);
        return result;
      }
      case '+': {
        if (typeof l === 'string' && typeof r === 'string') {
          if (l.length + r.length > MAX_TEXT) throw new ExpressionError('E-EXPR-LIMIT', `text longer than ${MAX_TEXT} characters`, n.start);
          return l + r;
        }
        return this.arith(n, l, r, (a, b) => a.add(b));
      }
      case '-':
        return this.arith(n, l, r, (a, b) => a.sub(b));
      case '*':
        return this.arith(n, l, r, (a, b) => a.mul(b));
      case '/':
        return this.arith(n, l, r, (a, b) => a.div(b));
      default:
        throw new ExpressionError('E-EXPR-SYNTAX', `unknown operator ${op as string}`, n.start);
    }
  }

  private arith(n: Extract<Ast, { t: 'binary' }>, l: Value, r: Value, f: (a: Decimal, b: Decimal) => Decimal): Value {
    if (!(l instanceof Decimal) || !(r instanceof Decimal)) {
      const hint = l === null || r === null ? ' (the data is missing)' : '';
      throw new ExpressionError('E-EXPR-TYPE', `${n.op} needs numbers, got ${typeName(l)} and ${typeName(r)}${hint}`, n.start);
    }
    return this.decimal(n.start, () => f(l, r));
  }

  private arity(n: Extract<Ast, { t: 'call' }>, min: number, max: number): void {
    if (n.args.length < min || n.args.length > max) {
      const want = min === max ? `${min}` : `${min} to ${max}`;
      throw new ExpressionError('E-EXPR-TYPE', `${n.fn} takes ${want} arguments, got ${n.args.length}`, n.start);
    }
  }

  /** The items a collection function iterates over: an entity's records or a list. */
  private items(n: Ast, vars: ReadonlyMap<string, Value>, source: string, fn: string): readonly Value[] {
    const v = this.walk(n, vars, source);
    if (isEntityRef(v)) return this.host.records(v.id);
    if (Array.isArray(v)) return v;
    throw new ExpressionError('E-EXPR-TYPE', `${fn} needs an @entity or a list, got ${typeName(v as Value)}`, n.start);
  }

  private withIt(vars: ReadonlyMap<string, Value>, item: Value): Map<string, Value> {
    const scoped = new Map(vars);
    scoped.set('it', item);
    return scoped;
  }

  private text(n: Ast, vars: ReadonlyMap<string, Value>, source: string, fn: string): string {
    const v = this.evalValue(n, vars, source);
    if (typeof v !== 'string') throw new ExpressionError('E-EXPR-TYPE', `${fn} needs text, got ${typeName(v)} ${formatValue(v)}`, n.start);
    return v;
  }

  private call(n: Extract<Ast, { t: 'call' }>, vars: ReadonlyMap<string, Value>, source: string): Value {
    const a = n.args;
    const here = this.src(n, source);
    switch (n.fn) {
      case 'exists': {
        this.arity(n, 1, 1);
        const v = this.evalValue(a[0]!, vars, source);
        const result = v !== null;
        this.note(`${here} → ${result}`);
        return result;
      }
      case 'lookup': {
        this.arity(n, 2, 2);
        const e = this.walk(a[0]!, vars, source);
        if (!isEntityRef(e)) throw new ExpressionError('E-EXPR-TYPE', 'lookup needs an @entity as its first argument', a[0]!.start);
        const id = this.evalValue(a[1]!, vars, source);
        if (typeof id !== 'string') throw new ExpressionError('E-EXPR-TYPE', `lookup needs a text id, got ${typeName(id)} ${formatValue(id)}`, a[1]!.start);
        const record = this.host.lookup(e.id, id);
        this.note(`${here} → ${record === null ? `no ${this.host.entityName(e.id)} ${JSON.stringify(id)}` : record.label}`);
        return record;
      }
      case 'count':
      case 'all':
      case 'any':
      case 'find': {
        this.arity(n, n.fn === 'count' ? 1 : 2, 2);
        const items = this.items(a[0]!, vars, source, n.fn);
        const pred = a[1];
        let count = 0;
        for (const item of items) {
          this.tick(n.start);
          const ok = pred === undefined ? true : this.bool(pred, this.withIt(vars, item), source, `${n.fn} condition`);
          if (n.fn === 'find' && ok) {
            this.note(`${here} → ${formatValue(item)}`);
            return item;
          }
          if (n.fn === 'any' && ok) {
            this.note(`${here} → true (${formatValue(item)})`);
            return true;
          }
          if (n.fn === 'all' && !ok) {
            this.note(`${here} → false (${formatValue(item)} does not match)`);
            return false;
          }
          if (ok) count += 1;
        }
        const result: Value = n.fn === 'count' ? Decimal.parse(String(count)) : n.fn === 'find' ? null : n.fn === 'all';
        this.note(`${here} → ${formatValue(result)}`);
        return result;
      }
      case 'sum': {
        this.arity(n, 1, 3);
        const items = this.items(a[0]!, vars, source, 'sum');
        let total = Decimal.ZERO;
        for (const item of items) {
          this.tick(n.start);
          const scoped = this.withIt(vars, item);
          if (a[2] !== undefined && !this.bool(a[2], scoped, source, 'sum condition')) continue;
          const v = a[1] === undefined ? item : this.evalValue(a[1], scoped, source);
          if (!(v instanceof Decimal)) throw new ExpressionError('E-EXPR-TYPE', `sum needs numbers, got ${typeName(v)} ${formatValue(v)}`, n.start);
          total = this.decimal(n.start, () => total.add(v));
        }
        this.note(`${here} → ${total.toString()}`);
        return total;
      }
      case 'min':
      case 'max': {
        this.arity(n, 2, 2);
        const x = this.num(a[0]!, vars, source, n.fn);
        const y = this.num(a[1]!, vars, source, n.fn);
        return (n.fn === 'min' ? x.cmp(y) <= 0 : x.cmp(y) >= 0) ? x : y;
      }
      case 'abs':
        this.arity(n, 1, 1);
        return this.num(a[0]!, vars, source, 'abs').abs();
      case 'round': {
        this.arity(n, 2, 2);
        const x = this.num(a[0]!, vars, source, 'round');
        const p = this.num(a[1]!, vars, source, 'round');
        if (!p.isInteger()) throw new ExpressionError('E-EXPR-TYPE', 'round needs whole decimal places', a[1]!.start);
        return this.decimal(n.start, () => x.round(Number(p.toString())));
      }
      case 'len': {
        this.arity(n, 1, 1);
        const v = this.evalValue(a[0]!, vars, source);
        if (typeof v === 'string' || Array.isArray(v)) return Decimal.parse(String(v.length));
        throw new ExpressionError('E-EXPR-TYPE', `len needs text or a list, got ${typeName(v)}`, n.start);
      }
      case 'lower':
        this.arity(n, 1, 1);
        return this.text(a[0]!, vars, source, 'lower').toLowerCase();
      case 'upper':
        this.arity(n, 1, 1);
        return this.text(a[0]!, vars, source, 'upper').toUpperCase();
      case 'trim':
        this.arity(n, 1, 1);
        return this.text(a[0]!, vars, source, 'trim').trim();
      case 'contains':
      case 'startsWith':
      case 'endsWith': {
        this.arity(n, 2, 2);
        const s = this.text(a[0]!, vars, source, n.fn);
        const t = this.text(a[1]!, vars, source, n.fn);
        const result = n.fn === 'contains' ? s.includes(t) : n.fn === 'startsWith' ? s.startsWith(t) : s.endsWith(t);
        this.note(`${here} → ${result}`);
        return result;
      }
      case 'coalesce': {
        this.arity(n, 2, 2);
        const v = this.evalValue(a[0]!, vars, source);
        return v !== null ? v : this.evalValue(a[1]!, vars, source);
      }
      default:
        throw new ExpressionError('E-EXPR-NAME', `unknown function ${n.fn} (known: ${FUNCTIONS.join(', ')})`, n.start);
    }
  }

  run(ast: Ast, vars: ReadonlyMap<string, Value>): Value {
    try {
      return this.evalValue(ast, vars, this.rootSource);
    } catch (e) {
      // Last line of defence (validation finding, Dec 2026): the parser bounds tree depth, but rule
      // references nest walks too. A host stack overflow becomes an expression error, never a crash.
      if (e instanceof RangeError && /call stack/i.test(e.message)) {
        throw new ExpressionError('E-EXPR-LIMIT', 'expression too complex to evaluate (rules and operators nested too deeply)', ast.start);
      }
      throw e;
    }
  }
}

/** The built-in functions. Nothing else can be called. */
export const FUNCTIONS: readonly string[] = [
  'exists',
  'lookup',
  'count',
  'all',
  'any',
  'find',
  'sum',
  'min',
  'max',
  'abs',
  'round',
  'len',
  'lower',
  'upper',
  'trim',
  'contains',
  'startsWith',
  'endsWith',
  'coalesce',
];

/**
 * Evaluates `source` with the given variables. Returns the value and how it came about; throws
 * `ExpressionError` for syntax errors, unknown names, type errors and exceeded limits.
 */
export function evaluate(source: string, vars: ReadonlyMap<string, Value>, host: EvalHost): Evaluation {
  const ast = compile(source);
  const ev = new Evaluator(host, source);
  const value = ev.run(ast, vars);
  return { value, summary: `${source} → ${formatValue(value)}`, lines: ev.lines };
}

/** Evaluates a named rule (by id) as `@id` would, so its explanation is part of the lines. */
export function evaluateRule(ruleId: string, vars: ReadonlyMap<string, Value>, host: EvalHost): Evaluation {
  const rule = host.rule(ruleId);
  if (rule === undefined) throw new ExpressionError('E-EXPR-NAME', `unknown rule ${ruleId}`);
  const source = `@${ruleId}`;
  const ev = new Evaluator(host, source);
  const value = ev.run({ t: 'ref', id: ruleId, start: 0, end: source.length }, vars);
  // The last line is the rule's own result, which the summary already says.
  const lines = ev.lines.slice(0, -1).map((l) => l.slice(2));
  const why = rule.explanation === undefined ? '' : ` — ${rule.explanation}`;
  return { value, summary: `rule "${rule.name}" (${ruleId}) → ${formatValue(value)}${why}`, lines };
}
