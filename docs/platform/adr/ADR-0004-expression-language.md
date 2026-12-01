# ADR-0004 — A small own expression language, parsed to an AST and interpreted

Status: accepted (Phase 1, 1 Dec 2026).

**Context.** Rules (validations, calculations, gateway conditions, invariants, transition guards)
need an expression language that is sandboxed (model files, imports and agent output are
untrusted), deterministic, uses exact decimal arithmetic for money and quantities, can read case
data and entity records, can refer to named rules in other modules, and explains every result.
Unknown names must be errors, never a silent `false`.

Candidates looked at (REQUIREMENTS_MAP EXT-04):
- `expr-eval` (MIT): binary floats; its history includes prototype-pollution / code-execution
  advisories; member access on host objects.
- `filtrex` (MIT): compiles to a JavaScript `Function` — exactly what we must not do.
- FEEL implementations (`feelin`, MIT): a large language (dates, ranges, contexts) whose number
  type is the JavaScript float unless wrapped; no per-step explanations; more surface than the
  rules need.
- `jexl` (MIT): float numbers, async evaluation, transforms registered as host functions.

None gives decimal numbers, strict unknown-name errors and explanations together without
wrapping most of it.

**Decision.** Write a small language in `packages/model/src/expr/` (≈ 900 lines, no
dependencies): a hand-written lexer and recursive-descent parser produce an AST; an interpreter
walks it. No `eval`, no `Function`, no host objects: values are `null`, booleans, text,
`Decimal` (own `bigint`-based class, `packages/model/src/decimal.ts`), lists and read-only records.

- Grammar: `if … then … else`, `or`, `and`, `not`, `== != < <= > >= in`, `+ - * /`, unary `-`,
  field access `a.b`, lists `[…]`, literals, `@<catalog id>` for a rule or entity, and a fixed
  set of functions: `exists lookup count all any find sum min max abs round len lower upper trim
  contains startsWith endsWith coalesce`. `count/all/any/find/sum` take an `@entity` (or a list)
  and a condition evaluated per item with `it`.
- Names: only those the caller binds (`case`, `record`, `it`, `result`); anything else is
  `E-EXPR-NAME`. `__proto__`, `constructor` and `prototype` are refused by the parser.
- Strict types: `and/or/not/if` need booleans and arithmetic needs numbers; missing data
  (`null`) there is an error (`E-EXPR-TYPE`), reading a field of nothing is `E-EXPR-NULL`.
- Numbers: exact decimals; at most 60 significant digits and 30 decimal places; division rounds
  half-to-even to 20 places; JSON numbers are read through their shortest text (`0.1` stays 0.1).
- Limits: source ≤ 4,000 characters, nesting ≤ 48 levels, ≤ 200,000 operations per evaluation,
  rule references ≤ 16 deep with cycle detection, text values ≤ 10,000 characters.
- Every evaluation returns the value, a one-line summary and the lines that led to it
  (comparisons with their operand values, rule results with their plain-language explanation,
  lookups).

**Consequences.** Full control of semantics, security surface and explanations; the language is
deliberately small and can grow by adding built-ins. Cost: we maintain a parser (tested with
hostile-input tests in `packages/model/test/expressions.test.ts`). A FEEL front-end could be
added later as a second syntax over the same AST if interchange with DMN tools is needed.
