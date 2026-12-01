import { describe, expect, it } from 'vitest';
import {
  applyTransition,
  catalogPath,
  Decimal,
  EntitySchema,
  ModelCatalog,
  newObjectId,
  objectValue,
  parseCatalogFile,
  RuleSchema,
  serializeCatalogObject,
  StateMachineSchema,
  StoreError,
  TransitionError,
  VirtualStore,
  type ModelObject,
  type Value,
} from '../src/index.js';

const base = { revision: 1, modelFormat: 1, module: 'module-a' } as const;

const user = EntitySchema.parse({
  ...base,
  type: 'entity',
  id: 'entity-user',
  name: 'User',
  businessId: 'userId',
  fields: [
    { key: 'userId', type: 'text', required: true, unique: true },
    { key: 'email', type: 'text', required: true, unique: true },
    { key: 'role', type: 'enum', values: ['customer', 'seller'], default: 'customer' },
    { key: 'born', type: 'date' },
    { key: 'vip', type: 'boolean', default: false },
  ],
  validations: ['rule-email'],
});
const order = EntitySchema.parse({
  ...base,
  type: 'entity',
  id: 'entity-order',
  name: 'Order',
  fields: [
    { key: 'userId', type: 'reference', required: true, reference: { entity: 'entity-user' } },
    { key: 'total', type: 'decimal', required: true },
    { key: 'items', type: 'number', default: 1 },
  ],
});
const note = EntitySchema.parse({
  ...base,
  type: 'entity',
  id: 'entity-note',
  name: 'Note',
  fields: [{ key: 'orderId', type: 'reference', reference: { entity: 'entity-order', onDelete: 'cascade' } }],
});
const emailRule = RuleSchema.parse({ ...base, type: 'rule', id: 'rule-email', name: 'Email has @', kind: 'validation', expression: 'contains(record.email, "@")', explanation: 'An email contains @.' });
const machine = StateMachineSchema.parse({
  ...base,
  type: 'state-machine',
  id: 'state-machine-user',
  name: 'User lifecycle',
  entity: 'entity-user',
  initial: 'pending',
  states: ['pending', 'active', 'closed'],
  terminal: ['closed'],
  transitions: [
    { id: 'activate', from: ['pending'], to: 'active', guard: 'rule-confirmed', actions: [{ set: 'vip', value: 'case.vip' }] },
    { id: 'close', from: ['pending', 'active'], to: 'closed' },
  ],
});
const confirmed = RuleSchema.parse({ ...base, type: 'rule', id: 'rule-confirmed', name: 'Confirmed', kind: 'condition', expression: 'case.confirmed == true', explanation: 'The user confirmed.' });

const objects: ModelObject[] = [user, order, note, emailRule, machine, confirmed];
const fresh = () => new VirtualStore(new ModelCatalog(objects));
const m = (o: Record<string, Value>) => new Map(Object.entries(o));
const d = (s: string) => Decimal.parse(s);

function storeCode(f: () => unknown): string {
  try {
    f();
  } catch (e) {
    if (e instanceof StoreError || e instanceof TransitionError) return e.code;
    throw e;
  }
  return 'no error';
}

describe('schemas', () => {
  it('rejects malformed objects with a reason', () => {
    expect(EntitySchema.safeParse({ ...base, type: 'entity', id: 'entity-x', name: 'X', fields: [{ key: 'a', type: 'enum' }] }).success).toBe(false);
    expect(EntitySchema.safeParse({ ...base, type: 'entity', id: 'entity-x', name: 'X', fields: [{ key: 'a', type: 'text' }, { key: 'a', type: 'text' }] }).success).toBe(false);
    expect(EntitySchema.safeParse({ ...base, type: 'entity', id: 'entity-x', name: 'X', fields: [{ key: 'state', type: 'text' }] }).success).toBe(false);
    expect(EntitySchema.safeParse({ ...base, type: 'entity', id: 'entity-x', name: 'X', businessId: 'a', fields: [{ key: 'a', type: 'number' }] }).success).toBe(false);
    expect(EntitySchema.safeParse({ ...base, type: 'entity', id: 'Entity_X', name: 'X', fields: [{ key: 'a', type: 'text' }] }).success).toBe(false);
    expect(EntitySchema.safeParse({ ...base, type: 'entity', id: 'entity-x', name: 'X', fields: [{ key: '__proto__', type: 'text' }] }).success).toBe(false);
    expect(RuleSchema.safeParse({ ...base, type: 'rule', id: 'rule-x', name: 'X', kind: 'magic', expression: 'true' }).success).toBe(false);
    expect(RuleSchema.safeParse({ ...base, modelFormat: 2, type: 'rule', id: 'rule-x', name: 'X', kind: 'condition', expression: 'true' }).success).toBe(false);
  });

  it('reads and writes catalog files, keeping unknown fields', () => {
    const text = serializeCatalogObject({ ...emailRule, futureField: { keep: true } });
    const parsed = parseCatalogFile(catalogPath(emailRule), text);
    expect(parsed.kind).toBe('object');
    if (parsed.kind === 'object') expect((parsed.object as Record<string, unknown>)['futureField']).toEqual({ keep: true });
    expect(text.endsWith('}\n')).toBe(true);
    expect(parseCatalogFile('catalog/rule/rule-other.json', text).kind).toBe('problem');
    expect(parseCatalogFile('catalog/rule/rule-email.json', '{nope').kind).toBe('problem');
    expect(parseCatalogFile('catalog/role/role-x.json', '{}').kind).toBe('foreign');
  });

  it('generates <type>-<12 random> ids', () => {
    const id = newObjectId('entity');
    expect(id).toMatch(/^entity-[0-9a-z]{12}$/);
    expect(newObjectId('entity')).not.toBe(id);
  });

  it('reports duplicate ids across types', () => {
    const dup = RuleSchema.parse({ ...base, type: 'rule', id: 'entity-user', name: 'Dup', kind: 'condition', expression: 'true' });
    const c = new ModelCatalog([user, dup]);
    expect(c.problems.map((p) => p.code)).toEqual(['E-CATALOG-DUPLICATE']);
  });
});

describe('virtual store constraints', () => {
  it('creates records with defaults, initial state and coerced types', () => {
    const s = fresh();
    const id = s.create('entity-user', m({ userId: 'u1', email: 'a@x.com', born: '2000-02-29' }));
    expect(id).toBe('u1');
    expect(s.snapshot()['entity-user']).toEqual({ u1: { userId: 'u1', email: 'a@x.com', role: 'customer', born: '2000-02-29', vip: false, state: 'pending' } });
    const o = s.create('entity-order', m({ userId: 'u1', total: '10.50' }));
    expect(o).toBe('1');
    expect(s.snapshot()['entity-order']!['1']).toEqual({ userId: 'u1', total: '10.5', items: '1' });
  });

  it('enforces required, unique, types, enum, date and references', () => {
    const s = fresh();
    s.create('entity-user', m({ userId: 'u1', email: 'a@x.com' }));
    expect(storeCode(() => s.create('entity-user', m({ userId: 'u2' })))).toBe('E-CONSTRAINT-REQUIRED');
    expect(storeCode(() => s.create('entity-user', m({ userId: 'u2', email: 'a@x.com' })))).toBe('E-CONSTRAINT-UNIQUE');
    expect(storeCode(() => s.create('entity-user', m({ userId: 'u1', email: 'b@x.com' })))).toBe('E-STORE-EXISTS');
    expect(storeCode(() => s.create('entity-user', m({ userId: 'u2', email: 'b@x.com', role: 'king' })))).toBe('E-CONSTRAINT-TYPE');
    expect(storeCode(() => s.create('entity-user', m({ userId: 'u2', email: 'b@x.com', born: '2001-02-29' })))).toBe('E-CONSTRAINT-TYPE');
    expect(storeCode(() => s.create('entity-user', m({ userId: 'u2', email: 'b@x.com', vip: 'yes' })))).toBe('E-CONSTRAINT-TYPE');
    expect(storeCode(() => s.create('entity-user', m({ userId: 'u2', email: 'b@x.com', nope: 1 as never })))).toBe('E-STORE-FIELD');
    expect(storeCode(() => s.create('entity-order', m({ userId: 'ghost', total: d('1') })))).toBe('E-CONSTRAINT-REFERENCE');
    expect(storeCode(() => s.create('entity-order', m({ userId: 'u1', total: d('1'), items: d('1.5') })))).toBe('E-CONSTRAINT-TYPE');
    expect(storeCode(() => s.create('entity-nothing', m({})))).toBe('E-STORE-ENTITY');
  });

  it('runs entity validation rules and explains a refusal', () => {
    const s = fresh();
    try {
      s.create('entity-user', m({ userId: 'u1', email: 'not-an-email' }));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(StoreError);
      expect((e as StoreError).code).toBe('E-VALIDATION-FAILED');
      expect((e as StoreError).message).toContain('An email contains @.');
    }
  });

  it('keeps state for the state machine and the business id fixed', () => {
    const s = fresh();
    s.create('entity-user', m({ userId: 'u1', email: 'a@x.com' }));
    expect(storeCode(() => s.update('entity-user', 'u1', m({ state: 'active' })))).toBe('E-STATE-DIRECT');
    expect(storeCode(() => s.create('entity-user', m({ userId: 'u2', email: 'b@x.com', state: 'active' })))).toBe('E-STATE-DIRECT');
    expect(storeCode(() => s.update('entity-user', 'u1', m({ userId: 'u9' })))).toBe('E-STORE-FIELD');
    expect(storeCode(() => s.update('entity-user', 'zz', m({ vip: true })))).toBe('E-STORE-NOT-FOUND');
  });

  it('restricts, cascades and nullifies deletes', () => {
    const s = fresh();
    s.create('entity-user', m({ userId: 'u1', email: 'a@x.com' }));
    s.create('entity-order', m({ userId: 'u1', total: d('3') }));
    s.create('entity-note', m({ orderId: '1' }));
    expect(storeCode(() => s.delete('entity-user', 'u1'))).toBe('E-CONSTRAINT-REFERENCE');
    s.delete('entity-order', '1');
    expect(s.snapshot()['entity-note']).toEqual({});
    s.delete('entity-user', 'u1');
    expect(s.snapshot()['entity-user']).toEqual({});
  });

  it('rolls back to a savepoint and logs every change, undo included', () => {
    const s = fresh();
    s.step = 1;
    s.create('entity-user', m({ userId: 'u1', email: 'a@x.com' }));
    const sp = s.savepoint();
    s.step = 2;
    s.update('entity-user', 'u1', m({ vip: true }));
    s.create('entity-order', m({ userId: 'u1', total: d('3') }));
    expect(s.rollback(sp)).toBe(2);
    expect(s.snapshot()['entity-order']).toEqual({});
    expect(s.snapshot()['entity-user']!['u1']!['vip']).toBe(false);
    expect(s.changes().map((c) => `${c.step}:${c.op}:${c.entity}/${c.id}`)).toEqual([
      '1:create:entity-user/u1',
      '2:update:entity-user/u1',
      '2:create:entity-order/1',
      '2:undo:entity-order/1',
      '2:undo:entity-user/u1',
    ]);
    const undo = s.changes()[4]!;
    expect(undo.before?.['vip']).toBe(true);
    expect(undo.after?.['vip']).toBe(false);
  });

  it('loads initial records with a given state', () => {
    const s = fresh();
    s.load({ 'entity-user': [{ userId: 'u1', email: 'a@x.com', state: 'active' }] });
    expect(s.stateOf('entity-user', 'u1')).toBe('active');
    expect(() => fresh().load({ 'entity-user': [{ userId: 'u1', email: 'a@x.com', state: 'flying' }] })).toThrow(StoreError);
  });
});

describe('state machine transitions', () => {
  const caseVars = (fields: Record<string, Value>) => new Map<string, Value>([['case', objectValue('case', Object.entries(fields))]]);

  it('applies a valid transition with its guard and actions', () => {
    const s = fresh();
    s.create('entity-user', m({ userId: 'u1', email: 'a@x.com' }));
    const r = applyTransition(s, machine, 'activate', 'u1', caseVars({ confirmed: true, vip: true }));
    expect([r.from, r.to]).toEqual(['pending', 'active']);
    expect(r.explanation[0]).toContain('rule "Confirmed" (rule-confirmed) → true');
    expect(s.snapshot()['entity-user']!['u1']).toMatchObject({ state: 'active', vip: true });
    expect(s.changes().at(-1)).toMatchObject({ op: 'transition', transition: { machine: 'state-machine-user', id: 'activate', from: 'pending', to: 'active' } });
  });

  it('rejects a transition from the wrong state, a failed guard, a final state and unknown ids', () => {
    const s = fresh();
    s.create('entity-user', m({ userId: 'u1', email: 'a@x.com' }));
    expect(storeCode(() => applyTransition(s, machine, 'activate', 'u1', caseVars({ confirmed: false, vip: false })))).toBe('E-GUARD-FAILED');
    expect(s.stateOf('entity-user', 'u1')).toBe('pending');
    applyTransition(s, machine, 'close', 'u1');
    try {
      applyTransition(s, machine, 'close', 'u1');
      expect.unreachable();
    } catch (e) {
      expect((e as TransitionError).code).toBe('E-TRANSITION-INVALID');
      expect((e as TransitionError).message).toContain('"closed" is a final state');
    }
    expect(storeCode(() => applyTransition(s, machine, 'fly', 'u1'))).toBe('E-TRANSITION-UNKNOWN');
    expect(storeCode(() => applyTransition(s, machine, 'close', 'u9'))).toBe('E-STORE-NOT-FOUND');
  });

  it('treats a guard with missing data as not met, with the reason', () => {
    const s = fresh();
    s.create('entity-user', m({ userId: 'u1', email: 'a@x.com' }));
    expect(storeCode(() => applyTransition(s, machine, 'activate', 'u1', caseVars({})))).toBe('E-GUARD-FAILED');
  });
});
