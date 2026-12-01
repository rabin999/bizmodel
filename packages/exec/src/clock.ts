/**
 * The simulated clock of a case run: integer milliseconds since 1970-01-01T00:00:00Z, read and
 * written as ISO 8601 text. Nothing here reads the real time.
 */
import { DATE_TIME_PATTERN, DURATION_PATTERN } from '@bizmodel/model';

/** Where the clock starts when the scenario does not say. */
export const DEFAULT_START = '2000-01-01T00:00:00Z';

/** Longest duration accepted (about 100 years), so the clock stays an exact integer. */
const MAX_MS = 100 * 366 * 24 * 3600 * 1000;

/** Milliseconds of a fixed-length ISO 8601 duration (`P3D`, `PT48H`, `P1W`…), or undefined. */
export function parseDuration(text: string): number | undefined {
  const t = text.trim();
  if (!DURATION_PATTERN.test(t)) return undefined;
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(t);
  if (m === null) return undefined;
  const n = (i: number): number => (m[i] === undefined ? 0 : Number(m[i]));
  const ms = ((((n(1) * 7 + n(2)) * 24 + n(3)) * 60 + n(4)) * 60 + n(5)) * 1000;
  return Number.isSafeInteger(ms) && ms <= MAX_MS ? ms : undefined;
}

/** Milliseconds of a UTC date-time text (`2026-01-05T09:00:00Z`), or undefined. */
export function parseDateTime(text: string): number | undefined {
  const t = text.trim();
  if (!DATE_TIME_PATTERN.test(t)) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/.exec(t)!;
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => (m[i] === undefined ? 0 : Number(m[i]))) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return undefined;
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  // Date.UTC rolls 31 Feb over into March: refuse dates that do not exist.
  if (new Date(ms).getUTCDate() !== d) return undefined;
  return ms;
}

/** The clock as ISO text, without milliseconds when they are zero. */
export function formatTime(ms: number): string {
  const iso = new Date(ms).toISOString();
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso;
}

/** A duration in plain words (`2 d 4 h`). */
export function formatDuration(ms: number): string {
  if (ms === 0) return '0 s';
  const parts: string[] = [];
  let rest = Math.floor(ms / 1000);
  for (const [unit, size] of [['d', 86400], ['h', 3600], ['min', 60], ['s', 1]] as const) {
    const q = Math.floor(rest / size);
    if (q > 0) parts.push(`${q} ${unit}`);
    rest -= q * size;
  }
  return parts.join(' ');
}
