/**
 * Lexer and recursive-descent parser of the expression language (ADR-0004). Produces an AST;
 * nothing here runs code. The grammar, loosest binding first:
 *
 *   expr    := 'if' expr 'then' expr 'else' expr | or
 *   or      := and ('or' and)*
 *   and     := not ('and' not)*
 *   not     := 'not' not | compare
 *   compare := add (('=='|'!='|'<'|'<='|'>'|'>='|'in') add)?
 *   add     := mul (('+'|'-') mul)*
 *   mul     := unary (('*'|'/') unary)*
 *   unary   := '-' unary | postfix
 *   postfix := primary ('.' name)*
 *   primary := number | string | true | false | null | name | name '(' args ')'
 *            | '@' catalog-id | '(' expr ')' | '[' items ']'
 */
import { Decimal, DecimalError } from '../decimal.js';
import { FORBIDDEN_KEYS, MAX_EXPRESSION_LENGTH } from '../schema.js';

export const MAX_DEPTH = 48;
/**
 * The deepest the syntax tree may be, counting every operator (validation finding, Dec 2026): a
 * chain like `1+1+…+1` is parsed by a loop, so `MAX_DEPTH` never sees it, but every later walk
 * (evaluation, explanations, static checks) recurses once per operator, and a chain of ~2,000
 * terms overflowed the call stack. Refusing deep trees here bounds every walker the same way in
 * the CLI, MCP, agent and browser.
 */
export const MAX_TREE_DEPTH = 128;
export const MAX_STRING_LITERAL = 2000;

export type ExprErrorCode =
  | 'E-EXPR-SYNTAX'
  | 'E-EXPR-NAME'
  | 'E-EXPR-TYPE'
  | 'E-EXPR-LIMIT'
  | 'E-EXPR-RULE-CYCLE'
  | 'E-EXPR-NUMBER'
  | 'E-EXPR-NULL';

export class ExpressionError extends Error {
  override readonly name = 'ExpressionError';
  constructor(
    readonly code: ExprErrorCode,
    message: string,
    /** Offset in the source where the problem is, when known. */
    readonly at?: number,
  ) {
    super(message);
  }
}

export type BinaryOp = 'or' | 'and' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | '+' | '-' | '*' | '/';

interface Span {
  readonly start: number;
  readonly end: number;
}

export type Ast = Span &
  (
    | { readonly t: 'num'; readonly value: Decimal }
    | { readonly t: 'str'; readonly value: string }
    | { readonly t: 'bool'; readonly value: boolean }
    | { readonly t: 'null' }
    | { readonly t: 'name'; readonly name: string }
    | { readonly t: 'ref'; readonly id: string }
    | { readonly t: 'member'; readonly object: Ast; readonly field: string }
    | { readonly t: 'call'; readonly fn: string; readonly args: readonly Ast[] }
    | { readonly t: 'list'; readonly items: readonly Ast[] }
    | { readonly t: 'not'; readonly operand: Ast }
    | { readonly t: 'neg'; readonly operand: Ast }
    | { readonly t: 'binary'; readonly op: BinaryOp; readonly left: Ast; readonly right: Ast }
    | { readonly t: 'if'; readonly cond: Ast; readonly then: Ast; readonly else: Ast }
  );

type Tok =
  | { k: 'num'; v: string; at: number; end: number }
  | { k: 'str'; v: string; at: number; end: number }
  | { k: 'name'; v: string; at: number; end: number }
  | { k: 'ref'; v: string; at: number; end: number }
  | { k: 'op'; v: string; at: number; end: number }
  | { k: 'eof'; v: ''; at: number; end: number };

const KEYWORDS = new Set(['and', 'or', 'not', 'if', 'then', 'else', 'true', 'false', 'null', 'in']);
const OPS2 = ['==', '!=', '<=', '>='];
const OPS1 = new Set(['<', '>', '+', '-', '*', '/', '(', ')', '[', ']', ',', '.']);

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i += 1;
      continue;
    }
    const start = i;
    if (c >= '0' && c <= '9') {
      while (i < src.length && /[0-9]/.test(src[i]!)) i += 1;
      if (src[i] === '.' && /[0-9]/.test(src[i + 1] ?? '')) {
        i += 1;
        while (i < src.length && /[0-9]/.test(src[i]!)) i += 1;
      }
      if (/[A-Za-z_]/.test(src[i] ?? '')) throw new ExpressionError('E-EXPR-SYNTAX', `malformed number at ${start}`, start);
      toks.push({ k: 'num', v: src.slice(start, i), at: start, end: i });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i]!)) i += 1;
      toks.push({ k: 'name', v: src.slice(start, i), at: start, end: i });
      continue;
    }
    if (c === '@') {
      i += 1;
      while (i < src.length && /[a-z0-9-]/.test(src[i]!)) i += 1;
      const id = src.slice(start + 1, i);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
        throw new ExpressionError('E-EXPR-SYNTAX', `"@" must be followed by a catalog id (lowercase letters, digits, -) at ${start}`, start);
      }
      toks.push({ k: 'ref', v: id, at: start, end: i });
      continue;
    }
    if (c === '"' || c === "'") {
      i += 1;
      let out = '';
      for (;;) {
        if (i >= src.length) throw new ExpressionError('E-EXPR-SYNTAX', `unterminated text starting at ${start}`, start);
        const d = src[i]!;
        if (d === c) {
          i += 1;
          break;
        }
        if (d === '\\') {
          const e = src[i + 1];
          if (e === c || e === '\\') out += e;
          else if (e === 'n') out += '\n';
          else throw new ExpressionError('E-EXPR-SYNTAX', `unknown escape \\${e ?? ''} at ${i}`, i);
          i += 2;
          continue;
        }
        out += d;
        i += 1;
      }
      if (out.length > MAX_STRING_LITERAL) throw new ExpressionError('E-EXPR-LIMIT', `text literal longer than ${MAX_STRING_LITERAL} characters`, start);
      toks.push({ k: 'str', v: out, at: start, end: i });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) {
      toks.push({ k: 'op', v: two, at: start, end: i + 2 });
      i += 2;
      continue;
    }
    if (OPS1.has(c)) {
      toks.push({ k: 'op', v: c, at: start, end: i + 1 });
      i += 1;
      continue;
    }
    const hint = c === '=' ? ' (use == to compare)' : c === '&' || c === '|' || c === '!' ? ' (use and, or, not)' : '';
    throw new ExpressionError('E-EXPR-SYNTAX', `unexpected character ${JSON.stringify(c)} at ${start}${hint}`, start);
  }
  toks.push({ k: 'eof', v: '', at: src.length, end: src.length });
  return toks;
}

class Parser {
  private pos = 0;
  private depth = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(): Tok {
    return this.toks[this.pos]!;
  }
  private next(): Tok {
    const t = this.toks[this.pos]!;
    if (t.k !== 'eof') this.pos += 1;
    return t;
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t.k === 'op' && t.v === v;
  }
  private isWord(v: string): boolean {
    const t = this.peek();
    return t.k === 'name' && t.v === v;
  }
  private expectOp(v: string): Tok {
    const t = this.next();
    if (t.k !== 'op' || t.v !== v) throw this.unexpected(t, `"${v}"`);
    return t;
  }
  private expectWord(v: string): void {
    const t = this.next();
    if (t.k !== 'name' || t.v !== v) throw this.unexpected(t, `"${v}"`);
  }
  private unexpected(t: Tok, wanted: string): ExpressionError {
    const got = t.k === 'eof' ? 'the end' : JSON.stringify(t.v);
    return new ExpressionError('E-EXPR-SYNTAX', `expected ${wanted} but found ${got} at ${t.at}`, t.at);
  }
  private enter(at: number): void {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) throw new ExpressionError('E-EXPR-LIMIT', `expression nested deeper than ${MAX_DEPTH} levels`, at);
  }

  parseAll(): Ast {
    const ast = this.expr();
    const t = this.peek();
    if (t.k !== 'eof') throw this.unexpected(t, 'an operator or the end');
    return ast;
  }

  private expr(): Ast {
    const t = this.peek();
    this.enter(t.at);
    try {
      if (this.isWord('if')) {
        this.next();
        const cond = this.expr();
        this.expectWord('then');
        const then = this.expr();
        this.expectWord('else');
        const otherwise = this.expr();
        return { t: 'if', cond, then, else: otherwise, start: t.at, end: otherwise.end };
      }
      return this.or();
    } finally {
      this.depth -= 1;
    }
  }

  private or(): Ast {
    let left = this.and();
    while (this.isWord('or')) {
      this.next();
      const right = this.and();
      left = { t: 'binary', op: 'or', left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private and(): Ast {
    let left = this.not();
    while (this.isWord('and')) {
      this.next();
      const right = this.not();
      left = { t: 'binary', op: 'and', left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private not(): Ast {
    if (this.isWord('not')) {
      const t = this.next();
      this.enter(t.at);
      try {
        const operand = this.not();
        return { t: 'not', operand, start: t.at, end: operand.end };
      } finally {
        this.depth -= 1;
      }
    }
    return this.compare();
  }

  private compare(): Ast {
    const left = this.add();
    const t = this.peek();
    const op = t.k === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v) ? t.v : t.k === 'name' && t.v === 'in' ? 'in' : undefined;
    if (op === undefined) return left;
    this.next();
    const right = this.add();
    const n = this.peek();
    if ((n.k === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(n.v)) || (n.k === 'name' && n.v === 'in')) {
      throw new ExpressionError('E-EXPR-SYNTAX', `comparisons cannot be chained at ${n.at}; join them with and`, n.at);
    }
    return { t: 'binary', op: op as BinaryOp, left, right, start: left.start, end: right.end };
  }

  private add(): Ast {
    let left = this.mul();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.next().v as BinaryOp;
      const right = this.mul();
      left = { t: 'binary', op, left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private mul(): Ast {
    let left = this.unary();
    while (this.isOp('*') || this.isOp('/')) {
      const op = this.next().v as BinaryOp;
      const right = this.unary();
      left = { t: 'binary', op, left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private unary(): Ast {
    if (this.isOp('-')) {
      const t = this.next();
      this.enter(t.at);
      try {
        const operand = this.unary();
        return { t: 'neg', operand, start: t.at, end: operand.end };
      } finally {
        this.depth -= 1;
      }
    }
    return this.postfix();
  }

  private postfix(): Ast {
    let node = this.primary();
    while (this.isOp('.')) {
      this.next();
      const t = this.next();
      if (t.k !== 'name') throw this.unexpected(t, 'a field name');
      if (FORBIDDEN_KEYS.has(t.v)) throw new ExpressionError('E-EXPR-NAME', `field name ${t.v} is not allowed`, t.at);
      node = { t: 'member', object: node, field: t.v, start: node.start, end: t.end };
    }
    return node;
  }

  private args(close: string): Ast[] {
    const items: Ast[] = [];
    if (this.isOp(close)) return items;
    for (;;) {
      items.push(this.expr());
      if (this.isOp(',')) {
        this.next();
        continue;
      }
      return items;
    }
  }

  private primary(): Ast {
    const t = this.next();
    switch (t.k) {
      case 'num': {
        try {
          return { t: 'num', value: Decimal.parse(t.v), start: t.at, end: t.end };
        } catch (e) {
          throw new ExpressionError('E-EXPR-NUMBER', `${e instanceof DecimalError ? e.message : 'bad number'} at ${t.at}`, t.at);
        }
      }
      case 'str':
        return { t: 'str', value: t.v, start: t.at, end: t.end };
      case 'ref':
        return { t: 'ref', id: t.v, start: t.at, end: t.end };
      case 'name': {
        if (t.v === 'true' || t.v === 'false') return { t: 'bool', value: t.v === 'true', start: t.at, end: t.end };
        if (t.v === 'null') return { t: 'null', start: t.at, end: t.end };
        if (KEYWORDS.has(t.v)) throw this.unexpected(t, 'a value');
        if (FORBIDDEN_KEYS.has(t.v)) throw new ExpressionError('E-EXPR-NAME', `name ${t.v} is not allowed`, t.at);
        if (this.isOp('(')) {
          this.next();
          this.enter(t.at);
          try {
            const args = this.args(')');
            const close = this.expectOp(')');
            return { t: 'call', fn: t.v, args, start: t.at, end: close.end };
          } finally {
            this.depth -= 1;
          }
        }
        return { t: 'name', name: t.v, start: t.at, end: t.end };
      }
      case 'op': {
        if (t.v === '(') {
          this.enter(t.at);
          try {
            const inner = this.expr();
            const close = this.expectOp(')');
            return { ...inner, start: t.at, end: close.end };
          } finally {
            this.depth -= 1;
          }
        }
        if (t.v === '[') {
          this.enter(t.at);
          try {
            const items = this.args(']');
            const close = this.expectOp(']');
            return { t: 'list', items, start: t.at, end: close.end };
          } finally {
            this.depth -= 1;
          }
        }
        throw this.unexpected(t, 'a value');
      }
      case 'eof':
        throw this.unexpected(t, 'a value');
    }
  }
}

/** Parses an expression. Throws `ExpressionError` (syntax, limits). */
export function parseExpression(src: string): Ast {
  if (typeof src !== 'string') throw new ExpressionError('E-EXPR-SYNTAX', 'an expression must be text');
  if (src.length > MAX_EXPRESSION_LENGTH) {
    throw new ExpressionError('E-EXPR-LIMIT', `expression longer than ${MAX_EXPRESSION_LENGTH} characters`);
  }
  if (src.trim().length === 0) throw new ExpressionError('E-EXPR-SYNTAX', 'empty expression');
  const ast = new Parser(lex(src)).parseAll();
  const deepest = treeDepth(ast);
  if (deepest !== undefined) {
    throw new ExpressionError(
      'E-EXPR-LIMIT',
      `expression has more than ${MAX_TREE_DEPTH} operators in one chain or nesting (at ${deepest}); split it into named rules`,
      deepest,
    );
  }
  return ast;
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

/** Walks the tree without recursion; returns the offset of a node deeper than the limit, if any. */
function treeDepth(ast: Ast): number | undefined {
  const stack: Array<readonly [Ast, number]> = [[ast, 1]];
  while (stack.length > 0) {
    const [n, d] = stack.pop()!;
    if (d > MAX_TREE_DEPTH) return n.start;
    for (const c of children(n)) stack.push([c, d + 1]);
  }
  return undefined;
}

/** What an expression mentions, for static checks. */
export interface ExpressionRefs {
  /** `@id` references (rules or entities). */
  readonly ids: readonly string[];
  /** Function names called. */
  readonly functions: readonly string[];
  /** Free names (`case`, `record`, …), `it` included. */
  readonly names: readonly string[];
  /** `case.<field>` reads, first segment only. */
  readonly caseFields: readonly string[];
}

export function expressionRefs(ast: Ast): ExpressionRefs {
  const ids = new Set<string>();
  const functions = new Set<string>();
  const names = new Set<string>();
  const caseFields = new Set<string>();
  const visit = (n: Ast): void => {
    switch (n.t) {
      case 'ref':
        ids.add(n.id);
        return;
      case 'name':
        names.add(n.name);
        return;
      case 'member':
        if (n.object.t === 'name' && n.object.name === 'case') caseFields.add(n.field);
        visit(n.object);
        return;
      case 'call':
        functions.add(n.fn);
        n.args.forEach(visit);
        return;
      case 'list':
        n.items.forEach(visit);
        return;
      case 'not':
      case 'neg':
        visit(n.operand);
        return;
      case 'binary':
        visit(n.left);
        visit(n.right);
        return;
      case 'if':
        visit(n.cond);
        visit(n.then);
        visit(n.else);
        return;
      default:
        return;
    }
  };
  visit(ast);
  return { ids: [...ids], functions: [...functions], names: [...names], caseFields: [...caseFields] };
}

/** A canonical text of the AST (whitespace and parentheses normalized), to spot duplicate rules. */
export function canonicalText(n: Ast): string {
  switch (n.t) {
    case 'num':
      return n.value.toString();
    case 'str':
      return JSON.stringify(n.value);
    case 'bool':
      return String(n.value);
    case 'null':
      return 'null';
    case 'name':
      return n.name;
    case 'ref':
      return `@${n.id}`;
    case 'member':
      return `${canonicalText(n.object)}.${n.field}`;
    case 'call':
      return `${n.fn}(${n.args.map(canonicalText).join(',')})`;
    case 'list':
      return `[${n.items.map(canonicalText).join(',')}]`;
    case 'not':
      return `not(${canonicalText(n.operand)})`;
    case 'neg':
      return `-(${canonicalText(n.operand)})`;
    case 'binary':
      return `(${canonicalText(n.left)} ${n.op} ${canonicalText(n.right)})`;
    case 'if':
      return `if(${canonicalText(n.cond)},${canonicalText(n.then)},${canonicalText(n.else)})`;
  }
}
