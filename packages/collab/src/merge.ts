/**
 * Three-way merge by stable id (ADR-0006): `base` is the version both sides started from, `ours`
 * the main model now, `theirs` the approved version being merged in. Per unit (catalog object,
 * process, manifest rest): changed on one side only → that side; changed the same way on both →
 * that; changed differently on both → a CONFLICT, reported and never resolved silently. A
 * conflict can be settled explicitly with a resolution (`ours` or `theirs`) for its id.
 */
import { comparePaths, modelFiles, sameBytes, toBytes, toText, type ModelFiles } from './canonical.js';
import { sameUnit, splitUnits, type Unit, type UnitSet } from './units.js';

export interface MergeConflict {
  readonly key: string;
  readonly kind: string;
  readonly id: string;
  readonly name: string;
  /** What each side did with it since the base. */
  readonly ours: 'modified' | 'removed' | 'added';
  readonly theirs: 'modified' | 'removed' | 'added';
  readonly message: string;
}

export type Resolution = 'ours' | 'theirs';

export interface MergeResult {
  /** The merged canonical files, or null when unresolved conflicts remain. */
  readonly files: Record<string, Uint8Array> | null;
  readonly conflicts: readonly MergeConflict[];
  /** Units taken from theirs, kept from ours, or resolved, by key. */
  readonly taken: readonly string[];
  readonly resolved: readonly string[];
  /** Nothing changed in ours since the base: the result is exactly theirs. */
  readonly fastForward: boolean;
}

function state(base: Unit | undefined, side: Unit | undefined): 'same' | 'modified' | 'removed' | 'added' {
  if (base === undefined) return side === undefined ? 'same' : 'added';
  if (side === undefined) return 'removed';
  return sameUnit(base, side) ? 'same' : 'modified';
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * Merges by unit. `resolutions` maps a unit key or bare id to `ours` or `theirs`; it is applied
 * only to units that conflict.
 */
export function mergeModels(base: ModelFiles, ours: ModelFiles, theirs: ModelFiles, resolutions: Readonly<Record<string, Resolution>> = {}): MergeResult {
  const B = splitUnits(base);
  const O = splitUnits(ours);
  const T = splitUnits(theirs);
  const oursCanon = modelFiles(ours);
  const theirsCanon = modelFiles(theirs);
  const baseCanon = modelFiles(base);
  const equalSets = (a: Record<string, Uint8Array | string>, b: Record<string, Uint8Array | string>): boolean => {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => b[k] !== undefined && sameBytes(a[k]!, b[k]!));
  };
  if (equalSets(oursCanon, baseCanon)) {
    const files: Record<string, Uint8Array> = {};
    for (const [p, v] of Object.entries(theirsCanon)) files[p] = toBytes(v);
    const taken = [...new Set([...O.units.keys(), ...T.units.keys()])].filter((k) => !sameUnit(O.units.get(k), T.units.get(k))).sort(comparePaths);
    return { files, conflicts: [], taken, resolved: [], fastForward: true };
  }
  // Without readable version 2/3 manifests the units are files; a manifest changed on both sides
  // is then a conflict like any other file.
  const keys = [...new Set([...B.units.keys(), ...O.units.keys(), ...T.units.keys()])].sort(comparePaths);
  const chosen = new Map<string, Unit>();
  const conflicts: MergeConflict[] = [];
  const taken: string[] = [];
  const resolved: string[] = [];
  for (const key of keys) {
    const b = B.units.get(key);
    const o = O.units.get(key);
    const t = T.units.get(key);
    const so = state(b, o);
    const st = state(b, t);
    let pick: Unit | undefined;
    if (st === 'same') pick = o;
    else if (so === 'same') {
      pick = t;
      taken.push(key);
    } else if (sameUnit(o, t)) pick = o;
    else {
      const u = (t ?? o ?? b)!;
      const resolution = resolutions[key] ?? resolutions[u.id];
      if (resolution === undefined) {
        conflicts.push({
          key,
          kind: u.kind,
          id: u.id,
          name: u.name,
          ours: so as MergeConflict['ours'],
          theirs: st as MergeConflict['theirs'],
          message: `${u.kind} ${u.id} (${u.name}) was ${so} in the main model and ${st} in the approved version`,
        });
        continue;
      }
      pick = resolution === 'ours' ? o : t;
      resolved.push(key);
    }
    if (pick !== undefined) chosen.set(key, pick);
  }
  if (conflicts.length > 0) return { files: null, conflicts, taken, resolved, fastForward: false };
  return { files: assemble(chosen, O, T), conflicts: [], taken, resolved, fastForward: false };
}

/** Builds the files of the merged units; the manifest is rebuilt only when neither side's fits. */
function assemble(chosen: Map<string, Unit>, O: UnitSet, T: UnitSet): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const u of chosen.values()) for (const [p, v] of Object.entries(u.files)) files[p] = v;
  const rest = chosen.get('manifest');
  if (rest === undefined) return files; // file-by-file merge: the manifest is a file unit
  // Process order: ours, then processes only theirs has, in theirs' order.
  const order = [...O.processOrder.filter((k) => chosen.has(k)), ...T.processOrder.filter((k) => chosen.has(k) && !O.processOrder.includes(k))];
  const entries = order.map((k) => chosen.get(k)!.json);
  const restJson = asRecord(rest.json) ?? {};
  const matches = (side: UnitSet): boolean => {
    const m = side.manifest;
    if (m === undefined) return false;
    const { processes, ...r } = m;
    return JSON.stringify(r) === JSON.stringify(restJson) && JSON.stringify(processes) === JSON.stringify(entries);
  };
  const kept = matches(O) ? O.manifestBytes : matches(T) ? T.manifestBytes : undefined;
  if (kept !== undefined) {
    files['lila-project.json'] = kept;
    return files;
  }
  // Rebuild in the key order of ours' manifest (then any new keys), `processes` where it was.
  const template = O.manifest ?? T.manifest ?? {};
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(template)) {
    if (k === 'processes') out[k] = entries;
    else if (Object.prototype.hasOwnProperty.call(restJson, k)) out[k] = restJson[k];
  }
  for (const k of Object.keys(restJson)) if (!(k in out)) out[k] = restJson[k];
  if (!('processes' in out)) out['processes'] = entries;
  const text = `${JSON.stringify(out, null, 2)}\n`;
  files['lila-project.json'] = toBytes(text);
  return files;
}

/** Text of merged files (for loading). */
export function mergedText(files: Record<string, Uint8Array>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [p, v] of Object.entries(files)) out[p] = toText(v);
  return out;
}
