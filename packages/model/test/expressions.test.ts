import { describe, expect, it } from 'vitest';
import {
  Decimal,
  evaluate,
  evaluateRule,
  ExpressionError,
  MAX_RULE_DEPTH,
  MAX_TREE_DEPTH,
  ModelCatalog,
  objectValue,
  parseExpression,
  RuleSchema,
  VirtualStore,
  EntitySchema,
  type EvalHost,
  type ModelObject,
  type Value,
} from '../src/index.js';

const ruleObj = (id: string, expression: string, extra: Record<string, unknown> = {}) =>
  RuleSchema.parse({ type: 'rule', id, name: id, revision: 1, modelFormat: 1, module: 'module-a', kind: 'condition', expression, ...extra });

function host(objects: ModelObject[] = []): VirtualStore {
  return new VirtualStore(new ModelCatalog(objects));
}

const caseOf = (fields: Record<string, Value>) => new Map<string, Value>([['case', objectValue('case', Object.entries(fields))]]);
const d = (s: string) => Decimal.parse(s);

function value(src: string, vars = new Map<string, Value>(), h: EvalHost = host()): Value {
  return evaluate(src, vars, h).value;
}

function code(f: () => unknown): string {
  try {
    f();
  } catch (e) {
    if (e instanceof ExpressionError) return e.code;
    throw e;
  }
  return 'no error';
}

describe('decimal arithmetic', () => {
  it('is exact where binary floats are not', () => {
    expect((value('0.1 + 0.2') as Decimal).toString()).toBe('0.3');
    expect(value('0.1 + 0.2 == 0.3')).toBe(true);
    expect((value('19.99 * 3') as Decimal).toString()).toBe('59.97');
    expect((value('10 / 4') as Decimal).toString()).toBe('2.5');
    expect((value('1 / 3') as Decimal).toString()).toBe('0.33333333333333333333');
    expect((value('round(2.345, 2)') as Decimal).toString()).toBe('2.34');
    expect((value('round(2.355, 2)') as Decimal).toString()).toBe('2.36');
    expect((value('-5 - -2') as Decimal).toString()).toBe('-3');
  });

  it('refuses division by zero and numbers beyond the limits', () => {
    expect(code(() => value('1 / 0'))).toBe('E-EXPR-NUMBER');
    expect(code(() => value('9'.repeat(70)))).toBe('E-EXPR-NUMBER');
    expect(code(() => value(`${'9'.repeat(40)} * ${'9'.repeat(40)}`))).toBe('E-EXPR-NUMBER');
    expect(code(() => value(`0.${'1'.repeat(40)}`))).toBe('E-EXPR-NUMBER');
    expect(() => Decimal.fromNumber(1e21)).toThrow(/decimal string/);
    expect(() => Decimal.fromNumber(Number.NaN)).toThrow();
    expect(Decimal.fromNumber(0.1).toString()).toBe('0.1');
  });
});

describe('the language', () => {
  it('compares, combines and branches', () => {
    const vars = caseOf({ qty: d('5'), name: 'Ana', ok: true, missing: null });
    expect(value('case.qty > 3 and case.name == "Ana"', vars)).toBe(true);
    expect(value('not case.ok or case.qty <= 5', vars)).toBe(true);
    expect(value('if case.qty > 10 then "big" else "small"', vars)).toBe('small');
    expect(value('case.name in ["Ana", "Ben"]', vars)).toBe(true);
    expect(value('exists(case.missing)', vars)).toBe(false);
    expect(value('coalesce(case.missing, 7) == 7', vars)).toBe(true);
    expect(value('len(lower(trim("  AbC "))) == 3', vars)).toBe(true);
    expect(value("'it\\'s' == \"it's\"")).toBe(true);
  });

  it('short-circuits and/or so a guarded read is safe', () => {
    const vars = caseOf({ user: null });
    expect(value('exists(case.user) and case.user.state == "active"', vars)).toBe(false);
  });

  it('explains how a value came about', () => {
    const ev = evaluate('case.qty <= 3', caseOf({ qty: d('5') }), host());
    expect(ev.value).toBe(false);
    expect(ev.summary).toBe('case.qty <= 3 → false');
    expect(ev.lines).toEqual(['case.qty (5) <= 3 (3) → false']);
  });

  it('evaluates named rules, also across modules, with their explanation', () => {
    const h = host([
      ruleObj('rule-big', 'case.qty > 3', { explanation: 'More than three.' }),
      ruleObj('rule-both', '@rule-big and case.ok', { module: 'module-b' }),
    ]);
    const ev = evaluateRule('rule-both', caseOf({ qty: d('5'), ok: true }), h);
    expect(ev.value).toBe(true);
    expect(ev.summary).toContain('rule "rule-both" (rule-both) → true');
    expect(ev.lines.join('\n')).toContain('rule "rule-big" (rule-big) → true — More than three.');
  });

  it('reads entity records through lookup, count, sum, all, any, find', () => {
    const user = EntitySchema.parse({
      type: 'entity', id: 'entity-user', name: 'User', revision: 1, modelFormat: 1, module: 'module-a', businessId: 'userId',
      fields: [{ key: 'userId', type: 'text', required: true, unique: true }, { key: 'age', type: 'number' }],
    });
    const h = host([user]);
    h.create('entity-user', new Map<string, Value>([['userId', 'u1'], ['age', d('30')]]));
    h.create('entity-user', new Map<string, Value>([['userId', 'u2'], ['age', d('17')]]));
    expect(value('lookup(@entity-user, "u1").age == 30', new Map(), h)).toBe(true);
    expect(value('lookup(@entity-user, "nobody") == null', new Map(), h)).toBe(true);
    expect((value('count(@entity-user, it.age >= 18)', new Map(), h) as Decimal).toString()).toBe('1');
    expect((value('sum(@entity-user, it.age)', new Map(), h) as Decimal).toString()).toBe('47');
    expect(value('all(@entity-user, it.age > 10)', new Map(), h)).toBe(true);
    expect(value('any(@entity-user, it.age > 40)', new Map(), h)).toBe(false);
    expect(value('find(@entity-user, it.age < 18).userId', new Map(), h)).toBe('u2');
  });
});

describe('strictness: unknown or missing never passes silently', () => {
  it('rejects unknown names, fields, functions and ids', () => {
    expect(code(() => value('nope > 1'))).toBe('E-EXPR-NAME');
    expect(code(() => value('case.nope', caseOf({ a: true })))).toBe('E-EXPR-NAME');
    expect(code(() => value('launch(1)'))).toBe('E-EXPR-NAME');
    expect(code(() => value('@rule-missing'))).toBe('E-EXPR-NAME');
  });

  it('treats missing data in a condition as an error, not as false', () => {
    const vars = caseOf({ user: null, flag: null });
    expect(code(() => value('case.flag and true', vars))).toBe('E-EXPR-TYPE');
    expect(code(() => value('case.user.state == "active"', vars))).toBe('E-EXPR-NULL');
    expect(code(() => value('case.flag > 1', vars))).toBe('E-EXPR-TYPE');
    expect(code(() => value('not case.flag', vars))).toBe('E-EXPR-TYPE');
  });

  it('refuses mixed types', () => {
    expect(code(() => value('"1" == 1'))).toBe('E-EXPR-TYPE');
    expect(code(() => value('"a" * 2'))).toBe('E-EXPR-TYPE');
    expect(code(() => value('true + 1'))).toBe('E-EXPR-TYPE');
  });

  it('detects rule cycles', () => {
    const h = host([ruleObj('rule-a', '@rule-b'), ruleObj('rule-b', '@rule-a')]);
    expect(code(() => evaluateRule('rule-a', new Map(), h))).toBe('E-EXPR-RULE-CYCLE');
  });
});

describe('hostile input', () => {
  it('limits nesting depth', () => {
    expect(code(() => parseExpression(`${'('.repeat(200)}1${')'.repeat(200)}`))).toBe('E-EXPR-LIMIT');
    expect(code(() => parseExpression(`${'not '.repeat(200)}true`))).toBe('E-EXPR-LIMIT');
    expect(code(() => parseExpression(`${'-'.repeat(200)}1`))).toBe('E-EXPR-LIMIT');
    expect(value(`${'('.repeat(20)}1${')'.repeat(20)} == 1`)).toBe(true);
  });

  it('limits length and literal sizes', () => {
    expect(code(() => parseExpression('1 + '.repeat(2000) + '1'))).toBe('E-EXPR-LIMIT');
    expect(code(() => parseExpression(`"${'x'.repeat(3000)}"`))).toBe('E-EXPR-LIMIT');
  });

  it('limits work: repeated concatenation and long chains stay bounded', () => {
    // A chain at the tree-depth limit evaluates, deterministic.
    expect((value(Array.from({ length: MAX_TREE_DEPTH }, () => '1').join('+')) as Decimal).toString()).toBe(String(MAX_TREE_DEPTH));
  });

  it('refuses a long operator chain under the length limit with E-EXPR-LIMIT, not a stack overflow (validation gap 2)', () => {
    // The validator's rule: 1,981 terms, 3,987 characters, under MAX_EXPRESSION_LENGTH.
    const src = `case.quantity > 0 and ${Array.from({ length: 1981 }, () => '1').join('+')} > 0`;
    expect(src.length).toBeLessThan(4000);
    expect(code(() => parseExpression(src))).toBe('E-EXPR-LIMIT');
    expect(code(() => evaluate(src, caseOf({ quantity: d('1') }), host()))).toBe('E-EXPR-LIMIT');
    const h = host([ruleObj('rule-long', src)]);
    expect(code(() => evaluateRule('rule-long', caseOf({ quantity: d('1') }), h))).toBe('E-EXPR-LIMIT');
    expect(code(() => parseExpression(Array.from({ length: MAX_TREE_DEPTH + 1 }, () => '1').join('+')))).toBe('E-EXPR-LIMIT');
    expect(code(() => parseExpression(Array.from({ length: 600 }, () => 'x').join(' and ')))).toBe('E-EXPR-LIMIT');
  });

  it('evaluates the deepest allowed chains through the deepest allowed rule nesting without overflowing', () => {
    const chain = Array.from({ length: MAX_TREE_DEPTH - 2 }, () => '1').join('+');
    const rules = Array.from({ length: MAX_RULE_DEPTH }, (_, i) =>
      ruleObj(`rule-n${i}`, i === MAX_RULE_DEPTH - 1 ? `${chain} > 0` : `@rule-n${i + 1} and ${chain} > 0`));
    expect(evaluateRule('rule-n0', new Map(), host(rules)).value).toBe(true);
  });

  it('cannot reach JavaScript: no eval, no prototype, no globals', () => {
    for (const src of [
      'constructor',
      'case.constructor',
      'case.__proto__',
      '__proto__',
      'this',
      'process.exit(1)',
      'globalThis',
      'Function("return 1")()',
      'eval("1")',
      '`1`',
      '1; 2',
      'a = 1',
      'case["x"]',
      'require("fs")',
      'x => 1',
    ]) {
      const c = code(() => value(src, caseOf({ x: true })));
      expect(['E-EXPR-NAME', 'E-EXPR-SYNTAX'], src).toContain(c);
    }
  });

  it('rejects malformed text', () => {
    for (const src of ['', '   ', '1 +', '(1', '1 == 2 == 3', '"open', '@', '@BAD', '1.2.3', '12abc', 'if true then 1', '\\u0041']) {
      expect(code(() => parseExpression(src)), JSON.stringify(src)).not.toBe('no error');
    }
  });

  it('is deterministic: same input, same value and explanation', () => {
    const vars = caseOf({ qty: d('5') });
    const a = evaluate('case.qty * 3 / 7 > 2', vars, host());
    const b = evaluate('case.qty * 3 / 7 > 2', vars, host());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
