/**
 * A model split into units keyed by stable id: the basis of diff and merge (ADR-0006).
 *
 * - `catalog:<id>`: one catalog object (its file). The key is the object id, never the path.
 * - `process:<id>`: one process: its manifest entry plus its BPMN file. Keyed by the manifest's
 *   stable process id, so a renamed process (new name, new slug and folder) is the same unit.
 * - `manifest`: the manifest without its `processes` list (project name, id, engine…).
 * - `file:<path>`: a file of a project whose manifest is not readable as version 2 or 3 (a version
 *   1 project, a broken manifest). Such projects are compared and merged file by file.
 */
import { catalogPathParts, isModelType, type ModelType } from '@bizmodel/model';
import { comparePaths, modelFiles, sameBytes, toBytes, toText, type ModelFiles } from './canonical.js';

export type UnitKind = 'manifest' | 'process' | 'file' | 'foreign' | ModelType;

export interface Unit {
  readonly key: string;
  readonly kind: UnitKind;
  /** Stable id (catalog or process id), `manifest`, or the path for `file:` units. */
  readonly id: string;
  readonly name: string;
  /** Owning module, for catalog objects that name one. */
  readonly module?: string;
  /** The unit's files (path → bytes). A process has its BPMN; the manifest unit has none. */
  readonly files: Readonly<Record<string, Uint8Array>>;
  /** Parsed JSON (catalog object, manifest entry or manifest without processes), when readable. */
  readonly json?: unknown;
}

export interface UnitSet {
  readonly units: ReadonlyMap<string, Unit>;
  /** `true` when the manifest was read as version 2 or 3 (units by id); otherwise by file. */
  readonly structured: boolean;
  /** The parsed manifest (structured sets only). */
  readonly manifest?: Record<string, unknown>;
  /** The manifest's bytes (structured sets only). */
  readonly manifestBytes?: Uint8Array;
  /** Process keys in manifest order. */
  readonly processOrder: readonly string[];
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(toText(bytes));
  } catch {
    return undefined;
  }
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The BPMN path of a manifest process entry, or undefined when the entry is unusable. */
export function processFile(entry: Record<string, unknown>): string | undefined {
  const slug = entry['slug'];
  if (typeof slug !== 'string' || !SLUG.test(slug)) return undefined;
  const model = asRecord(entry['model']);
  const name = typeof model?.['name'] === 'string' ? model['name'] : 'model.bpmn';
  return `processes/${slug}/${name}`;
}

/** The stable id of a manifest process entry. */
export function processId(entry: Record<string, unknown>, version: number): string | undefined {
  if (version === 3) return typeof entry['id'] === 'string' && SLUG.test(entry['id']) ? entry['id'] : undefined;
  const slug = entry['slug'];
  return typeof slug === 'string' && SLUG.test(slug) ? `process-${slug}` : undefined;
}

export function splitUnits(input: ModelFiles): UnitSet {
  const files: Record<string, Uint8Array> = {};
  for (const [p, v] of Object.entries(modelFiles(input))) files[p] = toBytes(v);
  const units = new Map<string, Unit>();
  const manifestBytes = files['lila-project.json'];
  const manifest = manifestBytes === undefined ? undefined : asRecord(parseJson(manifestBytes));
  const version = manifest?.['version'];
  const list = manifest !== undefined && Array.isArray(manifest['processes']) ? (manifest['processes'] as unknown[]) : undefined;
  const structured = manifest !== undefined && (version === 2 || version === 3) && list !== undefined;
  const used = new Set<string>();
  const processOrder: string[] = [];
  if (structured) {
    const { processes: _omit, ...rest } = manifest;
    void _omit;
    units.set('manifest', { key: 'manifest', kind: 'manifest', id: 'manifest', name: typeof manifest['name'] === 'string' ? manifest['name'] : 'Project', files: {}, json: rest });
    used.add('lila-project.json');
    for (const raw of list) {
      const entry = asRecord(raw);
      if (entry === undefined) continue;
      const id = processId(entry, version as number);
      const file = processFile(entry);
      if (id === undefined || file === undefined || units.has(`process:${id}`)) continue;
      const bpmn = files[file];
      const own: Record<string, Uint8Array> = {};
      if (bpmn !== undefined) {
        own[file] = bpmn;
        used.add(file);
      }
      const name = typeof entry['name'] === 'string' ? entry['name'] : id;
      units.set(`process:${id}`, { key: `process:${id}`, kind: 'process', id, name, files: own, json: entry });
      processOrder.push(`process:${id}`);
    }
  }
  for (const path of Object.keys(files).sort(comparePaths)) {
    if (used.has(path)) continue;
    const bytes = files[path]!;
    const parts = structured ? catalogPathParts(path) : undefined;
    if (parts !== undefined && !units.has(`catalog:${parts.id}`)) {
      const json = parseJson(bytes);
      const r = asRecord(json);
      const name = typeof r?.['name'] === 'string' ? r['name'] : parts.id;
      const module = typeof r?.['module'] === 'string' ? r['module'] : undefined;
      const kind: UnitKind = isModelType(parts.type) ? parts.type : 'foreign';
      units.set(`catalog:${parts.id}`, {
        key: `catalog:${parts.id}`,
        kind,
        id: parts.id,
        name,
        ...(module === undefined ? {} : { module }),
        files: { [path]: bytes },
        ...(json === undefined ? {} : { json }),
      });
      continue;
    }
    units.set(`file:${path}`, { key: `file:${path}`, kind: 'file', id: path, name: path, files: { [path]: bytes } });
  }
  return { units, structured, ...(structured ? { manifest, manifestBytes: manifestBytes! } : {}), processOrder };
}

/** Same content: same files (paths and bytes) and the same parsed JSON for manifest-held parts. */
export function sameUnit(a: Unit | undefined, b: Unit | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const pa = Object.keys(a.files).sort(comparePaths);
  const pb = Object.keys(b.files).sort(comparePaths);
  if (pa.length !== pb.length || pa.some((p, i) => p !== pb[i])) return false;
  if (!pa.every((p) => sameBytes(a.files[p]!, b.files[p]!))) return false;
  if (a.kind === 'manifest' || a.kind === 'process') return JSON.stringify(a.json) === JSON.stringify(b.json);
  return true;
}

/** Top-level JSON members whose value differs (sorted). */
export function changedFields(a: unknown, b: unknown): string[] {
  const x = asRecord(a) ?? {};
  const y = asRecord(b) ?? {};
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  return [...keys].filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k])).sort(comparePaths);
}
