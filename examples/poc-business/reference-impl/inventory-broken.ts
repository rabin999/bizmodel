/**
 * DELIBERATELY BROKEN copy of inventory.ts: it lets a reservation exceed the available stock, to show
 * that `bizmodel conform` catches it. Otherwise identical.
 *
 * A tiny hand-written reference implementation of the POC's inventory module (create, reserve and
 * release stock) and of product creation, in plain TypeScript with no dependencies. It is the
 * "application" that `bizmodel conform` checks against the model: it reads one acceptance case
 * (JSON) on stdin and writes what it did (JSON) on stdout. Run with Node ≥ 22.18 (type stripping):
 *
 *   bizmodel conform examples/poc-business/shop --module module-inventory \
 *     --adapter cmd:"node examples/poc-business/reference-impl/inventory.ts"
 *
 * It keeps the records in memory, starting from the case's initialState. Quantities are whole
 * numbers (BigInt); prices stay decimal text and are only compared with zero (no floats).
 */
import { readFileSync } from 'node:fs';

type Fields = Record<string, unknown>;
type Store = Record<string, Record<string, Fields>>;

interface AcceptanceCase {
  action: { process: string; inputs: Fields };
  initialState: Store;
}

interface Decision {
  process: string;
  decision: string;
  taken: string[];
}

interface Transition {
  entity: string;
  id: string;
  from: string;
  to: string;
}

class BusinessError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function text(v: unknown, name: string): string {
  if (typeof v !== 'string' || v === '') throw new BusinessError('E-INPUT', `${name} must be text`);
  return v;
}

function whole(v: unknown, name: string): bigint {
  const s = typeof v === 'number' ? String(v) : v;
  if (typeof s !== 'string' || !/^-?[0-9]+$/.test(s)) throw new BusinessError('E-INPUT', `${name} must be a whole number`);
  return BigInt(s);
}

/** Decimal text > 0, without floats. */
function positiveDecimal(v: unknown): boolean {
  const s = typeof v === 'number' ? String(v) : v;
  if (typeof s !== 'string' || !/^-?[0-9]+(\.[0-9]+)?$/.test(s)) return false;
  return !s.startsWith('-') && /[1-9]/.test(s);
}

class Shop {
  store: Store;
  decisions: Decision[] = [];
  transitions: Transition[] = [];
  outputs: Fields = {};

  constructor(initial: Store) {
    this.store = structuredClone(initial);
  }

  table(entity: string): Record<string, Fields> {
    return (this.store[entity] ??= {});
  }

  /** Runs `fn` all or nothing: on a business error every change it made is undone. */
  transaction<T>(fn: () => T): T {
    const store = structuredClone(this.store);
    const transitions = this.transitions.length;
    try {
      return fn();
    } catch (e) {
      this.store = store;
      this.transitions.length = transitions;
      throw e;
    }
  }

  createStock(i: Fields): void {
    const productId = text(i['productId'], 'productId');
    const available = whole(i['available'], 'available');
    const product = this.table('entity-product')[productId];
    if (product === undefined || product['state'] !== 'published') {
      throw new BusinessError('E-VALIDATION-FAILED', 'stock is kept only for published products');
    }
    if (available < 0n) throw new BusinessError('E-VALIDATION-FAILED', 'new stock starts at 0 or more units');
    const stockId = text(i['stockId'], 'stockId');
    this.table('entity-stock')[stockId] = { stockId, productId, available: available.toString(), reserved: '0' };
  }

  reserve(i: Fields): void {
    this.transaction(() => {
      const quantity = whole(i['quantity'], 'quantity');
      if (quantity <= 0n) throw new BusinessError('E-VALIDATION-FAILED', 'a reservation is for at least one unit');
      const stockId = text(i['stockId'], 'stockId');
      const stock = this.table('entity-stock')[stockId];
      if (stock === undefined) throw new BusinessError('E-RECORD-MISSING', `no stock ${stockId}`);
      const available = whole(stock['available'], 'available');
      // BROKEN ON PURPOSE: the stock check is missing, so a reservation above the available stock goes through.
      const enough = true;
      this.decisions.push({ process: 'process-reserve-stock', decision: 'enough', taken: [enough ? 'Flow_enough_reserve' : 'Flow_enough_reject'] });
      if (!enough) throw new BusinessError('E-INSUFFICIENT-STOCK', 'the quantity asked for is more than the available stock');
      const reservationId = text(i['reservationId'], 'reservationId');
      this.table('entity-reservation')[reservationId] = { reservationId, stockId, quantity: quantity.toString(), state: 'held' };
      stock['available'] = (available - quantity).toString();
      stock['reserved'] = (whole(stock['reserved'], 'reserved') + quantity).toString();
    });
  }

  release(i: Fields): void {
    this.transaction(() => {
      const reservationId = text(i['reservationId'], 'reservationId');
      const r = this.table('entity-reservation')[reservationId];
      if (r === undefined) throw new BusinessError('E-RECORD-MISSING', `no reservation ${reservationId}`);
      if (r['state'] !== 'held') throw new BusinessError('E-TRANSITION-INVALID', `reservation ${reservationId} is ${String(r['state'])}, not held`);
      r['state'] = 'released';
      this.transitions.push({ entity: 'entity-reservation', id: reservationId, from: 'held', to: 'released' });
      const stock = this.table('entity-stock')[text(r['stockId'], 'stockId')]!;
      const q = whole(r['quantity'], 'quantity');
      stock['available'] = (whole(stock['available'], 'available') + q).toString();
      stock['reserved'] = (whole(stock['reserved'], 'reserved') - q).toString();
    });
  }

  createProduct(i: Fields): void {
    this.transaction(() => {
      const productId = text(i['productId'], 'productId');
      const sellerId = text(i['sellerId'], 'sellerId');
      if (!positiveDecimal(i['price'])) throw new BusinessError('E-VALIDATION-FAILED', 'a product price must be more than 0');
      this.table('entity-product')[productId] = { productId, sellerId, title: text(i['title'], 'title'), price: String(i['price']), state: 'draft' };
      const user = this.table('entity-user')[sellerId];
      const mayManage = user !== undefined && user['state'] === 'active' && (user['role'] === 'seller' || user['role'] === 'admin');
      if (!mayManage) throw new BusinessError('E-VALIDATION-FAILED', 'only active users with the seller or admin role may manage products');
      this.outputs['sellerAuthorized'] = true;
    });
  }
}

const k = JSON.parse(readFileSync(0, 'utf8')) as AcceptanceCase;
const shop = new Shop(k.initialState);
const handlers: Record<string, (i: Fields) => void> = {
  'process-create-stock': (i) => shop.createStock(i),
  'process-reserve-stock': (i) => shop.reserve(i),
  'process-release-stock': (i) => shop.release(i),
  'process-create-product': (i) => shop.createProduct(i),
};
const handler = handlers[k.action.process];
if (handler === undefined) {
  process.stderr.write(`not implemented: ${k.action.process}\n`);
  process.exit(3);
}
let outcome = 'completed';
let failureCode: string | null = null;
try {
  handler(k.action.inputs);
} catch (e) {
  if (!(e instanceof BusinessError)) throw e;
  outcome = 'failed';
  failureCode = e.code;
}
process.stdout.write(JSON.stringify({ outcome, failureCode, decisions: shop.decisions, transitions: shop.transitions, finalState: shop.store, outputs: shop.outputs }));
