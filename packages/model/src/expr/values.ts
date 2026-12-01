/**
 * Runtime values of the expression language. Plain, immutable data: no functions, no prototypes
 * an expression could reach.
 */
import { Decimal } from '../decimal.js';
import type { Json } from '../schema.js';

/** A record or a case: named fields. `label` says what it is in explanations (`User "u1"`). */
export interface ObjectValue {
  readonly kind: 'object';
  readonly label: string;
  readonly fields: ReadonlyMap<string, Value>;
}

export type Value = null | boolean | string | Decimal | readonly Value[] | ObjectValue;

export function isObjectValue(v: Value): v is ObjectValue {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Decimal) && (v as ObjectValue).kind === 'object';
}

export function objectValue(label: string, fields: Iterable<readonly [string, Value]>): ObjectValue {
  return { kind: 'object', label, fields: new Map(fields) };
}

export function typeName(v: Value): string {
  if (v === null) return 'nothing';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'string') return 'text';
  if (v instanceof Decimal) return 'number';
  if (Array.isArray(v)) return 'list';
  return 'record';
}

/** Short human-readable text of a value, for explanations. */
export function formatValue(v: Value): string {
  if (v === null) return 'nothing';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return JSON.stringify(v.length > 60 ? `${v.slice(0, 57)}...` : v);
  if (v instanceof Decimal) return v.toString();
  if (Array.isArray(v)) {
    const items = v.slice(0, 5).map(formatValue).join(', ');
    return `[${items}${v.length > 5 ? `, … ${v.length - 5} more` : ''}]`;
  }
  return (v as ObjectValue).label;
}

/**
 * JSON (from a file) → value. Numbers become exact decimals; objects become `ObjectValue`s with
 * the given label. Throws on numbers out of range.
 */
export function fromJson(j: Json, label = 'value'): Value {
  if (j === null || typeof j === 'boolean' || typeof j === 'string') return j;
  if (typeof j === 'number') return Decimal.fromNumber(j);
  if (Array.isArray(j)) return j.map((x) => fromJson(x, label));
  return objectValue(
    label,
    Object.keys(j).map((k) => [k, fromJson(j[k]!, `${label}.${k}`)] as const),
  );
}

/** Value → JSON for traces and snapshots. Decimals become strings, so no precision is lost. */
export function toJson(v: Value): Json {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
  if (v instanceof Decimal) return v.toString();
  if (Array.isArray(v)) return v.map(toJson);
  const out: { [key: string]: Json } = {};
  for (const [k, x] of (v as ObjectValue).fields) out[k] = toJson(x);
  return out;
}

/** Structural equality used by `==`; `undefined` when the two types cannot be compared. */
export function valuesEqual(a: Value, b: Value): boolean | undefined {
  if (a === null || b === null) return a === b;
  if (a instanceof Decimal && b instanceof Decimal) return a.eq(b);
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
  return undefined;
}
