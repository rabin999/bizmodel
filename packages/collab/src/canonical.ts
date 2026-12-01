/**
 * The canonical model of a project and its content hash (ADR-0006).
 *
 * The canonical model is the set of files that define business behaviour: the manifest
 * (`lila-project.json`), every process's BPMN and every catalog object. Everything else in the
 * folder (DES scenarios and runs, golden traces, outlines, `versions/` itself) is not part of it.
 * The hash is SHA-256 over the files' exact bytes, sorted by path, so a version is identified by
 * what it contains and nothing else. Pure: no I/O; browser-safe (WebCrypto).
 */

/** Project-relative POSIX path → file bytes (or text, read as UTF-8). */
export type ModelFiles = Readonly<Record<string, Uint8Array | string>>;

const SLUG = '[a-z0-9][a-z0-9-]{0,63}';
const CATALOG = /^catalog\/[a-z][a-z0-9-]{0,31}\/[a-z0-9][a-z0-9-]{0,63}\.json$/;
const PROCESS_BPMN = new RegExp(`^processes/${SLUG}/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\\.bpmn$`);

/**
 * True for a path that belongs to the canonical model. This is also the write filter for drafts:
 * nothing outside it can be written, so `..`, absolute paths, backslashes and hidden names are
 * refused by construction.
 */
export function isModelPath(path: string): boolean {
  if (typeof path !== 'string' || path.length > 300 || path.includes('..') || path.includes('\\') || path.includes('\0')) return false;
  return path === 'lila-project.json' || path === 'model.bpmn' || CATALOG.test(path) || PROCESS_BPMN.test(path);
}

/** Only the canonical files of `files`, in path order. */
export function modelFiles<T extends Uint8Array | string>(files: Readonly<Record<string, T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const p of Object.keys(files).sort(comparePaths)) if (isModelPath(p)) out[p] = files[p]!;
  return out;
}

/** Plain code-unit order: the same on every platform and locale. */
export function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export function toBytes(v: Uint8Array | string): Uint8Array {
  return typeof v === 'string' ? encoder.encode(v) : v;
}

export function toText(v: Uint8Array | string): string {
  return typeof v === 'string' ? v : decoder.decode(v);
}

export function sameBytes(a: Uint8Array | string, b: Uint8Array | string): boolean {
  const x = toBytes(a);
  const y = toBytes(b);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256(bytes: Uint8Array): Promise<string> {
  return hex(await globalThis.crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

/** SHA-256 (hex) of one file's bytes. */
export function fileHash(v: Uint8Array | string): Promise<string> {
  return sha256(toBytes(v));
}

/** SHA-256 (hex) of a JSON-serializable value, as `JSON.stringify` writes it. */
export function jsonHash(value: unknown): Promise<string> {
  return sha256(encoder.encode(JSON.stringify(value)));
}

/**
 * The content hash of a model: SHA-256 over `path \n length \n bytes \n` for every canonical
 * file in path order. Non-canonical files are ignored, so the same model in two folders with
 * different extras has the same hash.
 */
export async function contentHash(files: ModelFiles): Promise<string> {
  const parts: Uint8Array[] = [];
  for (const [path, v] of Object.entries(modelFiles(files))) {
    const bytes = toBytes(v);
    parts.push(encoder.encode(`${path}\n${bytes.length}\n`), bytes, encoder.encode('\n'));
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return sha256(all);
}

/** Text view of the canonical files (what `loadBusinessProject` reads). */
export function asText(files: ModelFiles): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [p, v] of Object.entries(modelFiles(files))) out[p] = toText(v);
  return out;
}

export const HASH_PATTERN = /^[0-9a-f]{64}$/;
