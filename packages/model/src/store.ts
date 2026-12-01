/**
 * The virtual store: in-memory tables, one per entity, that enforce the entity schema (types,
 * required, unique, reference integrity, validation rules). Changes are journaled so a savepoint
 * can be rolled back, and every change, rollbacks included, is appended to the change log.
 *
 * Deterministic: records keep insertion order; generated record ids are counters.
 */
import type { ModelCatalog } from './catalog.js';
import { Decimal } from './decimal.js';
import { evaluateRule, type EvalHost } from './expr/evaluate.js';
import { ExpressionError } from './expr/parse.js';
import { fromJson, objectValue, toJson, valuesEqual, formatValue, typeName, type ObjectValue, type Value } from './expr/values.js';
import type { EntityObject, Field, Json, RuleObject } from './schema.js';

export type StoreErrorCode =
  | 'E-STORE-ENTITY'
  | 'E-STORE-NOT-FOUND'
  | 'E-STORE-EXISTS'
  | 'E-STORE-FIELD'
  | 'E-CONSTRAINT-REQUIRED'
  | 'E-CONSTRAINT-UNIQUE'
  | 'E-CONSTRAINT-REFERENCE'
  | 'E-CONSTRAINT-TYPE'
  | 'E-STATE-DIRECT'
  | 'E-VALIDATION-FAILED';

export class StoreError extends Error {
  override readonly name = 'StoreError';
  constructor(
    readonly code: StoreErrorCode | string,
    message: string,
    readonly entity?: string,
    readonly recordId?: string,
    readonly field?: string,
    /** Rule explanation lines when a validation rule failed. */
    readonly explanation: readonly string[] = [],
  ) {
    super(message);
  }
}

export type ChangeOp = 'create' | 'update' | 'delete' | 'transition' | 'undo';

export interface ChangeEntry {
  /** The run step that made the change (0 = initial load). */
  readonly step: number;
  readonly op: ChangeOp;
  readonly entity: string;
  readonly id: string;
  readonly before: { readonly [key: string]: Json } | null;
  readonly after: { readonly [key: string]: Json } | null;
  /** `transition` only. */
  readonly transition?: { readonly machine: string; readonly id: string; readonly from: string; readonly to: string };
}

/** Entity id → record id → fields, as plain JSON. */
export type StoreSnapshot = { readonly [entity: string]: { readonly [id: string]: { readonly [key: string]: Json } } };

type Row = Map<string, Value>;

interface JournalEntry {
  readonly entity: string;
  readonly id: string;
  readonly before: Row | null;
}

export interface Savepoint {
  readonly journalLength: number;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDate(s: string): boolean {
  const m = DATE.exec(s);
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return false;
  const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
  return d <= days;
}

function rowJson(row: Row | null): { [key: string]: Json } | null {
  if (row === null) return null;
  const out: { [key: string]: Json } = {};
  for (const [k, v] of row) out[k] = toJson(v);
  return out;
}

export class VirtualStore implements EvalHost {
  private readonly tables = new Map<string, Map<string, Row>>();
  private readonly counters = new Map<string, number>();
  private readonly journal: JournalEntry[] = [];
  private readonly log: ChangeEntry[] = [];
  /** The step number stamped on new change entries. */
  step = 0;

  constructor(readonly catalog: ModelCatalog) {
    for (const id of catalog.entities.keys()) this.tables.set(id, new Map());
  }

  /* ------------------------------------------------------------ EvalHost */

  rule(id: string): RuleObject | undefined {
    return this.catalog.rules.get(id);
  }

  entityName(id: string): string | undefined {
    return this.catalog.entities.get(id)?.name;
  }

  records(entityId: string): readonly ObjectValue[] {
    const table = this.tables.get(entityId);
    if (table === undefined) return [];
    return [...table].map(([id, row]) => this.view(entityId, id, row));
  }

  lookup(entityId: string, recordId: string): ObjectValue | null {
    const row = this.tables.get(entityId)?.get(recordId);
    return row === undefined ? null : this.view(entityId, recordId, row);
  }

  /* --------------------------------------------------------------- reads */

  private entity(entityId: string): EntityObject {
    const e = this.catalog.entities.get(entityId);
    if (e === undefined) throw new StoreError('E-STORE-ENTITY', `unknown entity ${entityId}`, entityId);
    return e;
  }

  private table(entityId: string): Map<string, Row> {
    this.entity(entityId);
    return this.tables.get(entityId)!;
  }

  private view(entityId: string, id: string, row: Row): ObjectValue {
    const e = this.catalog.entities.get(entityId)!;
    const fields: [string, Value][] = [];
    if (!e.fields.some((f) => f.key === 'id')) fields.push(['id', id]);
    for (const [k, v] of row) fields.push([k, v]);
    return objectValue(`${e.name} ${JSON.stringify(id)}`, fields);
  }

  has(entityId: string, id: string): boolean {
    return this.tables.get(entityId)?.has(id) ?? false;
  }

  get(entityId: string, id: string): ObjectValue | null {
    return this.lookup(entityId, id);
  }

  /** The current state of a record of an entity with a state machine. */
  stateOf(entityId: string, id: string): string | undefined {
    const v = this.tables.get(entityId)?.get(id)?.get('state');
    return typeof v === 'string' ? v : undefined;
  }

  changes(): readonly ChangeEntry[] {
    return this.log;
  }

  snapshot(): StoreSnapshot {
    const out: { [entity: string]: { [id: string]: { [key: string]: Json } } } = {};
    for (const [entityId, table] of this.tables) {
      const t: { [id: string]: { [key: string]: Json } } = {};
      for (const [id, row] of table) t[id] = rowJson(row)!;
      out[entityId] = t;
    }
    return out;
  }

  /* -------------------------------------------------------------- checks */

  /** Coerces a value to a field's type or throws `E-CONSTRAINT-TYPE`. */
  private coerce(e: EntityObject, f: Field, v: Value, id: string): Value {
    if (v === null) return null;
    const bad = (want: string): never => {
      throw new StoreError('E-CONSTRAINT-TYPE', `${e.name}.${f.key} must be ${want}, got ${typeName(v)} ${formatValue(v)}`, e.id, id, f.key);
    };
    switch (f.type) {
      case 'text':
        return typeof v === 'string' ? v : bad('text');
      case 'boolean':
        return typeof v === 'boolean' ? v : bad('true or false');
      case 'number':
      case 'decimal': {
        let d: Decimal | undefined;
        if (v instanceof Decimal) d = v;
        else if (typeof v === 'string' && Decimal.isDecimalText(v)) d = Decimal.parse(v);
        if (d === undefined) return bad(f.type === 'number' ? 'a whole number' : 'a decimal number');
        if (f.type === 'number' && !d.isInteger()) return bad('a whole number');
        return d;
      }
      case 'date':
        return typeof v === 'string' && validDate(v) ? v : bad('a date (YYYY-MM-DD)');
      case 'enum':
        return typeof v === 'string' && f.values!.includes(v) ? v : bad(`one of ${f.values!.map((x) => JSON.stringify(x)).join(', ')}`);
      case 'reference': {
        if (typeof v !== 'string') return bad('a record id (text)');
        const target = f.reference!.entity;
        if (!this.has(target, v)) {
          const targetName = this.catalog.entities.get(target)?.name ?? target;
          throw new StoreError('E-CONSTRAINT-REFERENCE', `${e.name}.${f.key} points at ${targetName} ${JSON.stringify(v)}, which does not exist`, e.id, id, f.key);
        }
        return v;
      }
    }
  }

  private checkRow(e: EntityObject, id: string, row: Row): void {
    for (const f of e.fields) {
      const v = row.get(f.key) ?? null;
      if (f.required && v === null) {
        throw new StoreError('E-CONSTRAINT-REQUIRED', `${e.name}.${f.key} is required`, e.id, id, f.key);
      }
      if (f.unique && v !== null) {
        for (const [otherId, other] of this.tables.get(e.id)!) {
          if (otherId !== id && valuesEqual(other.get(f.key) ?? null, v) === true) {
            throw new StoreError(
              'E-CONSTRAINT-UNIQUE',
              `${e.name}.${f.key} must be unique: ${formatValue(v)} is already used by ${e.name} ${JSON.stringify(otherId)}`,
              e.id,
              id,
              f.key,
            );
          }
        }
      }
    }
    for (const ruleId of e.validations) {
      const rule = this.catalog.rules.get(ruleId);
      if (rule === undefined) throw new StoreError('E-STORE-ENTITY', `${e.name} names validation rule ${ruleId}, which does not exist`, e.id, id);
      const record = this.view(e.id, id, row);
      let ev;
      try {
        ev = evaluateRule(ruleId, new Map<string, Value>([['record', record]]), this);
      } catch (err) {
        if (err instanceof ExpressionError) throw new StoreError('E-VALIDATION-FAILED', `rule ${rule.name} could not be evaluated: ${err.message}`, e.id, id);
        throw err;
      }
      if (ev.value !== true) {
        throw new StoreError(
          'E-VALIDATION-FAILED',
          `${e.name} ${JSON.stringify(id)} breaks rule "${rule.name}"${rule.explanation === undefined ? '' : `: ${rule.explanation}`}`,
          e.id,
          id,
          undefined,
          ev.lines,
        );
      }
    }
  }

  private write(entityId: string, id: string, row: Row | null): void {
    const table = this.tables.get(entityId)!;
    this.journal.push({ entity: entityId, id, before: table.get(id) ?? null });
    if (row === null) table.delete(id);
    else table.set(id, row);
  }

  /* -------------------------------------------------------------- writes */

  /**
   * Creates a record. `values` are by field key; unknown keys are refused. The id is the
   * businessId field's value, else a counter (`<n>`). A state machine's records start in its
   * initial state unless `state` is given (initial loads only).
   */
  create(entityId: string, values: ReadonlyMap<string, Value>, options: { state?: string } = {}): string {
    const e = this.entity(entityId);
    const table = this.table(entityId);
    const machine = this.catalog.machineOf(entityId);
    for (const k of values.keys()) {
      if (k === 'state') {
        throw new StoreError('E-STATE-DIRECT', `${e.name}.state is set by its state machine, not directly`, entityId, undefined, 'state');
      }
      if (!e.fields.some((f) => f.key === k)) {
        throw new StoreError('E-STORE-FIELD', `${e.name} has no field ${k}`, entityId, undefined, k);
      }
    }
    let id: string;
    if (e.businessId !== undefined) {
      const v = values.get(e.businessId);
      if (typeof v !== 'string' || v.length === 0) {
        throw new StoreError('E-CONSTRAINT-REQUIRED', `${e.name}.${e.businessId} (its business id) is required`, entityId, undefined, e.businessId);
      }
      id = v;
    } else {
      const n = (this.counters.get(entityId) ?? 0) + 1;
      this.counters.set(entityId, n);
      id = String(n);
    }
    if (table.has(id)) {
      throw new StoreError('E-STORE-EXISTS', `${e.name} ${JSON.stringify(id)} already exists`, entityId, id, e.businessId);
    }
    const row: Row = new Map();
    for (const f of e.fields) {
      const given = values.has(f.key) ? values.get(f.key)! : f.default === undefined ? null : fromJson(f.default);
      row.set(f.key, this.coerce(e, f, given, id));
    }
    if (machine !== undefined) {
      const state = options.state ?? machine.initial;
      if (!machine.states.includes(state)) {
        throw new StoreError('E-CONSTRAINT-TYPE', `${e.name}.state ${JSON.stringify(state)} is not a state of ${machine.name}`, entityId, id, 'state');
      }
      row.set('state', state);
    } else if (options.state !== undefined) {
      throw new StoreError('E-STORE-FIELD', `${e.name} has no state machine`, entityId, id, 'state');
    }
    this.checkRow(e, id, row);
    this.write(entityId, id, row);
    this.log.push({ step: this.step, op: 'create', entity: entityId, id, before: null, after: rowJson(row) });
    return id;
  }

  update(entityId: string, id: string, patch: ReadonlyMap<string, Value>): void {
    this.patch(entityId, id, patch, undefined);
  }

  /** Used by state machines: sets `state` (and the transition's field updates) in one change. */
  transition(
    entityId: string,
    id: string,
    to: string,
    patch: ReadonlyMap<string, Value>,
    info: { machine: string; id: string; from: string },
  ): void {
    this.patch(entityId, id, patch, { ...info, to });
  }

  private patch(
    entityId: string,
    id: string,
    patch: ReadonlyMap<string, Value>,
    transition: { machine: string; id: string; from: string; to: string } | undefined,
  ): void {
    const e = this.entity(entityId);
    const current = this.table(entityId).get(id);
    if (current === undefined) throw new StoreError('E-STORE-NOT-FOUND', `${e.name} ${JSON.stringify(id)} does not exist`, entityId, id);
    const row: Row = new Map(current);
    for (const [k, v] of patch) {
      if (k === 'state') throw new StoreError('E-STATE-DIRECT', `${e.name}.state changes only through a transition of its state machine`, entityId, id, 'state');
      const f = e.fields.find((x) => x.key === k);
      if (f === undefined) throw new StoreError('E-STORE-FIELD', `${e.name} has no field ${k}`, entityId, id, k);
      if (k === e.businessId && valuesEqual(v, current.get(k) ?? null) !== true) {
        throw new StoreError('E-STORE-FIELD', `${e.name}.${k} is its business id and cannot change`, entityId, id, k);
      }
      row.set(k, this.coerce(e, f, v, id));
    }
    if (transition !== undefined) row.set('state', transition.to);
    this.checkRow(e, id, row);
    this.write(entityId, id, row);
    this.log.push({
      step: this.step,
      op: transition === undefined ? 'update' : 'transition',
      entity: entityId,
      id,
      before: rowJson(current),
      after: rowJson(row),
      ...(transition === undefined ? {} : { transition }),
    });
  }

  delete(entityId: string, id: string): void {
    this.deleteInner(entityId, id, new Set());
  }

  private deleteInner(entityId: string, id: string, visiting: Set<string>): void {
    const e = this.entity(entityId);
    const current = this.table(entityId).get(id);
    if (current === undefined) throw new StoreError('E-STORE-NOT-FOUND', `${e.name} ${JSON.stringify(id)} does not exist`, entityId, id);
    const key = `${entityId}/${id}`;
    if (visiting.has(key)) return;
    visiting.add(key);
    for (const other of this.catalog.entities.values()) {
      for (const f of other.fields) {
        if (f.type !== 'reference' || f.reference!.entity !== entityId) continue;
        for (const [otherId, row] of [...this.tables.get(other.id)!]) {
          if (row.get(f.key) !== id) continue;
          if (other.id === entityId && otherId === id) continue;
          if (f.reference!.onDelete === 'restrict') {
            throw new StoreError(
              'E-CONSTRAINT-REFERENCE',
              `cannot delete ${e.name} ${JSON.stringify(id)}: ${other.name} ${JSON.stringify(otherId)} refers to it through ${f.key}`,
              entityId,
              id,
            );
          }
          if (f.reference!.onDelete === 'cascade') this.deleteInner(other.id, otherId, visiting);
          else this.patch(other.id, otherId, new Map([[f.key, null]]), undefined);
        }
      }
    }
    this.write(entityId, id, null);
    this.log.push({ step: this.step, op: 'delete', entity: entityId, id, before: rowJson(current), after: null });
  }

  /* ---------------------------------------------------------- savepoints */

  savepoint(): Savepoint {
    return { journalLength: this.journal.length };
  }

  /** Undoes every change made since `sp`, newest first, logging each undo. */
  rollback(sp: Savepoint): number {
    let undone = 0;
    while (this.journal.length > sp.journalLength) {
      const j = this.journal.pop()!;
      const table = this.tables.get(j.entity)!;
      const now = table.get(j.id) ?? null;
      if (j.before === null) table.delete(j.id);
      else table.set(j.id, j.before);
      this.log.push({ step: this.step, op: 'undo', entity: j.entity, id: j.id, before: rowJson(now), after: rowJson(j.before) });
      undone += 1;
    }
    return undone;
  }

  /** Loads initial records (scenario `initialStore`), in entity order, then record order. */
  load(initial: { readonly [entity: string]: readonly { readonly [key: string]: Json }[] }): void {
    const saved = this.step;
    this.step = 0;
    try {
      for (const entityId of Object.keys(initial)) {
        const e = this.entity(entityId);
        for (const rec of initial[entityId]!) {
          const values = new Map<string, Value>();
          let state: string | undefined;
          for (const k of Object.keys(rec)) {
            if (k === 'state') {
              const s = rec[k];
              if (typeof s !== 'string') throw new StoreError('E-CONSTRAINT-TYPE', `${e.name}.state must be text`, entityId);
              state = s;
            } else values.set(k, fromJson(rec[k]!));
          }
          this.create(entityId, values, state === undefined ? {} : { state });
        }
      }
    } finally {
      this.step = saved;
    }
  }
}
