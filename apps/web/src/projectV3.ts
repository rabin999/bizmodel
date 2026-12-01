/**
 * Version 3 projects in the browser (ADR-0005, `docs/REPOSITORY_CONTRACT.md`): a v3 `.lila` is a
 * version 2 repository plus stable process ids in its manifest and the business catalog under
 * `catalog/<type>/<id>.json`. The upstream `.lila` reader understands versions 1 and 2 only, so
 * this module sits around it:
 *
 * - `splitV3` turns a v3 archive into the v2 archive the reader accepts and keeps what v2 has no
 *   place for (the v3 manifest and the catalog files, as text);
 * - `joinV3` puts them back into the v2 archive a save writes, so a v3 project saves as v3 with its
 *   catalog byte for byte.
 *
 * What was kept is remembered per project id, in memory and in `localStorage` (text only, small),
 * so a restored session still has its catalog.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { ProjectDocument } from './store/ProjectStore';
import { processesOf } from '@lila-modeler/engine/project';

export const MANIFEST = 'lila-project.json';
const CATALOG_PREFIX = 'catalog/';
const VERSIONS_PREFIX = 'versions/';
const STORAGE_PREFIX = 'bizmodel.v3.';

export interface V3Extra {
  /** The v3 manifest as last read or written (its top-level fields and `processes[].id`). */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** `catalog/<type>/<id>.json` → file text. */
  readonly catalog: Readonly<Record<string, string>>;
  /**
   * `versions/…` → file text: approved versions, drafts, reviews and approvals in the layout of
   * `@bizmodel/collab` (the web app's local single-user mode keeps them inside the project).
   */
  readonly versions?: Readonly<Record<string, string>>;
}

const extras = new Map<string, V3Extra>();

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** What a v3 project keeps beside its document, if `docId` is one. */
export function v3Of(docId: string): V3Extra | undefined {
  const known = extras.get(docId);
  if (known !== undefined) return known;
  try {
    const raw = storage()?.getItem(STORAGE_PREFIX + docId);
    if (raw == null) return undefined;
    const parsed = JSON.parse(raw) as V3Extra;
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.catalog !== 'object' || typeof parsed.manifest !== 'object') return undefined;
    extras.set(docId, parsed);
    return parsed;
  } catch {
    return undefined;
  }
}

export function rememberV3(docId: string, extra: V3Extra): void {
  extras.set(docId, extra);
  try { storage()?.setItem(STORAGE_PREFIX + docId, JSON.stringify(extra)); } catch { /* kept in memory only */ }
}

export function forgetV3(docId: string): void {
  extras.delete(docId);
  try { storage()?.removeItem(STORAGE_PREFIX + docId); } catch { /* nothing stored */ }
}

function record(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * A v3 archive as the v2 archive the upstream reader takes, plus what it keeps aside. `null` when
 * `bytes` is not a v3 `.lila` (it is then read as it is).
 */
export function splitV3(bytes: Uint8Array): { readonly bytes: Uint8Array; readonly extra: V3Extra } | null {
  let entries: Record<string, Uint8Array>;
  try { entries = unzipSync(bytes); } catch { return null; }
  const manifestBytes = entries[MANIFEST];
  if (manifestBytes === undefined) return null;
  let manifest: Record<string, unknown> | undefined;
  try { manifest = record(JSON.parse(strFromU8(manifestBytes))); } catch { return null; }
  if (manifest === undefined || manifest['version'] !== 3) return null;
  return fromFiles(manifest, Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v])));
}

/** The same split over project files given as text (a folder, or the examples gallery). */
export function splitV3Files(files: Readonly<Record<string, string>>): { readonly bytes: Uint8Array; readonly extra: V3Extra } | null {
  const text = files[MANIFEST];
  if (text === undefined) return null;
  let manifest: Record<string, unknown> | undefined;
  try { manifest = record(JSON.parse(text)); } catch { return null; }
  if (manifest === undefined || manifest['version'] !== 3) return null;
  return fromFiles(manifest, Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

function fromFiles(manifest: Record<string, unknown>, entries: Record<string, Uint8Array>): { bytes: Uint8Array; extra: V3Extra } {
  const catalog: Record<string, string> = {};
  const versions: Record<string, string> = {};
  const rest: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(entries)) {
    if (name.startsWith(CATALOG_PREFIX)) catalog[name] = strFromU8(data);
    else if (name.startsWith(VERSIONS_PREFIX)) { if (!name.endsWith('/')) versions[name] = strFromU8(data); }
    else if (name !== MANIFEST) rest[name] = data;
  }
  const processes = (Array.isArray(manifest['processes']) ? manifest['processes'] : []).map((p) => {
    const { id: _id, ...v2 } = record(p) ?? {};
    return v2;
  });
  const v2 = { ...manifest, version: 2, processes };
  const bytes = zipSync({ [MANIFEST]: strToU8(`${JSON.stringify(v2, null, 2)}\n`), ...rest });
  return { bytes, extra: { manifest, catalog, ...(Object.keys(versions).length === 0 ? {} : { versions }) } };
}

/** The v3 manifest for `doc` now: its processes as they are, with the stable ids kept by slug. */
export function v3Manifest(doc: ProjectDocument, extra: V3Extra): Record<string, unknown> {
  const ids = new Map<string, string>();
  for (const p of Array.isArray(extra.manifest['processes']) ? extra.manifest['processes'] : []) {
    const r = record(p);
    if (typeof r?.['slug'] === 'string' && typeof r['id'] === 'string') ids.set(r['slug'], r['id']);
  }
  return {
    ...extra.manifest,
    version: 3,
    id: doc.id,
    name: doc.name,
    processes: processesOf(doc).map((p) => ({
      id: ids.get(p.slug) ?? `process-${p.slug}`,
      slug: p.slug,
      name: p.name,
      model: { id: p.model.id, name: p.model.name, revision: p.model.revision },
      scenarioRevisions: p.scenarioRevisions,
    })),
  };
}

/** A v2 archive written for `doc`, turned back into its v3 project: v3 manifest and catalog. */
export function joinV3(v2: Uint8Array, doc: ProjectDocument, extra: V3Extra): Uint8Array<ArrayBuffer> {
  const entries = unzipSync(v2);
  const out: Record<string, Uint8Array> = { [MANIFEST]: strToU8(`${JSON.stringify(v3Manifest(doc, extra), null, 2)}\n`) };
  for (const [name, data] of Object.entries(entries)) if (name !== MANIFEST) out[name] = data;
  for (const name of Object.keys(extra.catalog).sort()) out[name] = strToU8(extra.catalog[name]!);
  for (const name of Object.keys(extra.versions ?? {}).sort()) out[name] = strToU8(extra.versions![name]!);
  return zipSync(out) as Uint8Array<ArrayBuffer>;
}
