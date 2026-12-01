/**
 * Exact decimal numbers for business rules (money, quantities). A value is `coefficient / 10^scale`
 * held in a `bigint`, so `0.1 + 0.2` is exactly `0.3`. Binary floats never enter a calculation.
 *
 * Limits keep hostile input bounded: at most `MAX_DIGITS` significant digits and `MAX_SCALE`
 * fractional digits. Addition, subtraction and multiplication are exact within those limits;
 * division rounds to `DIV_SCALE` fractional digits, half to even.
 */

export const MAX_DIGITS = 60;
export const MAX_SCALE = 30;
export const DIV_SCALE = 20;

export class DecimalError extends Error {
  override readonly name = 'DecimalError';
}

const TEN = 10n;
const DECIMAL_TEXT = /^(-)?(\d+)(?:\.(\d+))?$/;

function pow10(n: number): bigint {
  return TEN ** BigInt(n);
}

function digitCount(n: bigint): number {
  return (n < 0n ? -n : n).toString().length;
}

/** Rounds `n / d` (d > 0) half to even. */
function divRound(n: bigint, d: bigint): bigint {
  const negative = n < 0n;
  const a = negative ? -n : n;
  let q = a / d;
  const r = a % d;
  const twice = r * 2n;
  if (twice > d || (twice === d && q % 2n === 1n)) q += 1n;
  return negative ? -q : q;
}

export class Decimal {
  private constructor(
    readonly coefficient: bigint,
    readonly scale: number,
  ) {}

  /** Normalizes (no trailing fractional zeros) and enforces the limits. */
  private static of(coefficient: bigint, scale: number): Decimal {
    let c = coefficient;
    let s = scale;
    if (s > MAX_SCALE) {
      c = divRound(c, pow10(s - MAX_SCALE));
      s = MAX_SCALE;
    }
    while (s > 0 && c % TEN === 0n) {
      c /= TEN;
      s -= 1;
    }
    if (c === 0n) s = 0;
    if (digitCount(c) > MAX_DIGITS) {
      throw new DecimalError(`number too large: more than ${MAX_DIGITS} significant digits`);
    }
    return new Decimal(c, s);
  }

  static readonly ZERO = new Decimal(0n, 0);
  static readonly ONE = new Decimal(1n, 0);

  static isDecimalText(text: string): boolean {
    return DECIMAL_TEXT.test(text);
  }

  /** Parses `-12.50`-style text. No exponents, no `+`, no spaces, no hex. */
  static parse(text: string): Decimal {
    if (text.length > MAX_DIGITS + MAX_SCALE + 2) {
      throw new DecimalError(`number too long: ${text.length} characters`);
    }
    const m = DECIMAL_TEXT.exec(text);
    if (m === null) throw new DecimalError(`not a decimal number: ${JSON.stringify(text)}`);
    const [, sign, whole = '0', fraction = ''] = m;
    if (fraction.length > MAX_SCALE) {
      throw new DecimalError(`too many decimal places: ${fraction.length} (at most ${MAX_SCALE})`);
    }
    const c = BigInt(whole + fraction);
    return Decimal.of(sign === '-' ? -c : c, fraction.length);
  }

  /**
   * From a JSON number. Only finite numbers; the shortest text that round-trips (`String(n)`) is
   * read as a decimal, so `0.1` becomes exactly `0.1`. Exponent forms (`1e21`) are refused.
   */
  static fromNumber(n: number): Decimal {
    if (!Number.isFinite(n)) throw new DecimalError(`not a finite number: ${String(n)}`);
    const text = String(n);
    if (!DECIMAL_TEXT.test(text)) {
      throw new DecimalError(`number out of the supported range: ${text}; write it as a decimal string`);
    }
    return Decimal.parse(text);
  }

  private align(other: Decimal): [bigint, bigint, number] {
    const scale = Math.max(this.scale, other.scale);
    return [this.coefficient * pow10(scale - this.scale), other.coefficient * pow10(scale - other.scale), scale];
  }

  add(other: Decimal): Decimal {
    const [a, b, s] = this.align(other);
    return Decimal.of(a + b, s);
  }

  sub(other: Decimal): Decimal {
    const [a, b, s] = this.align(other);
    return Decimal.of(a - b, s);
  }

  mul(other: Decimal): Decimal {
    return Decimal.of(this.coefficient * other.coefficient, this.scale + other.scale);
  }

  div(other: Decimal): Decimal {
    if (other.coefficient === 0n) throw new DecimalError('division by zero');
    let n = this.coefficient * pow10(DIV_SCALE + other.scale);
    let d = other.coefficient * pow10(this.scale);
    if (d < 0n) {
      d = -d;
      n = -n;
    }
    return Decimal.of(divRound(n, d), DIV_SCALE);
  }

  neg(): Decimal {
    return Decimal.of(-this.coefficient, this.scale);
  }

  abs(): Decimal {
    return this.coefficient < 0n ? this.neg() : this;
  }

  /** Rounds half to even to `places` fractional digits (0 … MAX_SCALE). */
  round(places: number): Decimal {
    if (!Number.isInteger(places) || places < 0 || places > MAX_SCALE) {
      throw new DecimalError(`round: places must be an integer from 0 to ${MAX_SCALE}`);
    }
    if (this.scale <= places) return this;
    return Decimal.of(divRound(this.coefficient, pow10(this.scale - places)), places);
  }

  cmp(other: Decimal): -1 | 0 | 1 {
    const [a, b] = this.align(other);
    return a < b ? -1 : a > b ? 1 : 0;
  }

  eq(other: Decimal): boolean {
    return this.cmp(other) === 0;
  }

  isInteger(): boolean {
    return this.scale === 0;
  }

  isNegative(): boolean {
    return this.coefficient < 0n;
  }

  toString(): string {
    const negative = this.coefficient < 0n;
    const digits = (negative ? -this.coefficient : this.coefficient).toString();
    if (this.scale === 0) return (negative ? '-' : '') + digits;
    const padded = digits.padStart(this.scale + 1, '0');
    const cut = padded.length - this.scale;
    return `${negative ? '-' : ''}${padded.slice(0, cut)}.${padded.slice(cut)}`;
  }

  toJSON(): string {
    return this.toString();
  }
}
