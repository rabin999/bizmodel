/**
 * Structured changes to a draft model (EXT-12): a list of operations on catalog objects, applied
 * all or none to the project's files in memory, then validated. Pure: the caller writes the result
 * (`applyDraftChange` in `@bizmodel/exec/node`, through the model's catalog writer).
 *
 * Operations:
 * - `create`: a new object (`revision` defaults to 1; the id must be free);
 * - `replace`: a whole object that exists (its revision becomes the stored one + 1);
 * - `update`: top-level fields merged into an object (`set`), or removed (`unset`);
 * - `delete`: an object.
 * `baseRevision` (replace, update, delete) refuses the operation when the stored object has
 * another revision: the agent read an older version.
 */
import { catalogPath, isModelType, MODEL_SCHEMAS, parseCatalogFile, serializeCatalogObject, ID_PATTERN, type ModelObject } from '@bizmodel/model';
import { z } from 'zod';
import { loadBusinessProject, type BusinessModel, type ProjectFiles } from '../project.js';
import { validateProject, type Issue } from '../validate.js';

const Id = z.string().regex(ID_PATTERN, 'must match ^[a-z0-9][a-z0-9-]{0,63}$');
const PROTECTED = new Set(['type', 'id', 'revision', 'modelFormat']);
const FieldName = z
  .string()
  .min(1)
  .refine((k) => !PROTECTED.has(k), 'type, id, revision and modelFormat cannot be changed this way')
  .refine((k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype', 'reserved name');

const ObjectInput = z.looseObject({ type: z.string(), id: Id });

export const ChangeOperationSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('create'), object: ObjectInput }),
  z.strictObject({ op: z.literal('replace'), object: ObjectInput, baseRevision: z.int().min(1).optional() }),
  z.strictObject({
    op: z.literal('update'),
    id: Id,
    set: z
      .record(z.string(), z.json())
      .superRefine((rec, ctx) => {
        for (const k of Object.keys(rec)) {
          const r = FieldName.safeParse(k);
          if (!r.success) ctx.addIssue({ code: 'custom', message: `${k}: ${r.error.issues[0]!.message}`, path: [k] });
        }
      })
      .default({}),
    unset: z.array(FieldName).default([]),
    baseRevision: z.int().min(1).optional(),
  }),
  z.strictObject({ op: z.literal('delete'), id: Id, baseRevision: z.int().min(1).optional() }),
]);
export const ChangeSetSchema = z.array(ChangeOperationSchema).min(1).max(200);
export type ChangeOperation = z.output<typeof ChangeOperationSchema>;

export interface ObjectChange {
  readonly index: number;
  readonly op: ChangeOperation['op'];
  readonly id: string;
  readonly type: string;
  readonly path: string;
  readonly before: ModelObject | null;
  readonly after: ModelObject | null;
}

export interface ChangeProblem {
  /** `operations[i]` the problem belongs to. */
  readonly operation: number;
  readonly message: string;
}

export interface IssueKey {
  readonly code: string;
  readonly severity: Issue['severity'];
  readonly message: string;
}

export interface ProposedChange {
  /** True when the operations are well formed and add no validation error. */
  readonly accepted: boolean;
  readonly problems: readonly ChangeProblem[];
  readonly changes: readonly ObjectChange[];
  readonly validation: {
    readonly errorsBefore: number;
    readonly errorsAfter: number;
    readonly warningsAfter: number;
    /** Error and warning issues the change introduces (not present before it). */
    readonly introduced: readonly Issue[];
    /** Issues present before and gone after. */
    readonly resolved: readonly IssueKey[];
    readonly bounded: string;
  } | null;
  /** The project files after the change (only when accepted). */
  readonly files?: Readonly<Record<string, string>>;
}

function manifestVersion(files: ProjectFiles): unknown {
  try {
    return (JSON.parse(files['lila-project.json'] ?? 'null') as { version?: unknown } | null)?.version;
  } catch {
    return undefined;
  }
}

function key(i: Issue): string {
  return `${i.code}|${i.severity}|${JSON.stringify(i.location)}|${i.message}`;
}

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/** The path of the first own key that could reach the prototype chain, anywhere in the value. */
function forbiddenKey(v: unknown, path: string, depth = 0): string | undefined {
  if (depth > 64 || v === null || typeof v !== 'object') return undefined;
  for (const k of Object.keys(v)) {
    const at = Array.isArray(v) ? `${path}[${k}]` : `${path}.${k}`;
    if (!Array.isArray(v) && FORBIDDEN.has(k)) return at;
    const found = forbiddenKey((v as Record<string, unknown>)[k], at, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Applies operations to the files in memory and validates the result. Never writes. */
export async function proposeChange(files: ProjectFiles, operations: unknown, options: { explore?: boolean; before?: BusinessModel } = {}): Promise<ProposedChange> {
  const bad = forbiddenKey(operations, 'operations');
  if (bad !== undefined) return { accepted: false, problems: [{ operation: -1, message: `${bad}: reserved name` }], changes: [], validation: null };
  const parsed = ChangeSetSchema.safeParse(operations);
  if (!parsed.success) {
    const problems = parsed.error.issues.slice(0, 20).map((i) => ({
      operation: typeof i.path[0] === 'number' ? i.path[0] : -1,
      message: `${i.path.length === 0 ? 'operations' : `operations${i.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('')}`}: ${i.message}`,
    }));
    return { accepted: false, problems, changes: [], validation: null };
  }
  if (manifestVersion(files) !== 3) {
    return { accepted: false, problems: [{ operation: -1, message: 'catalog objects are changed only in version 3 projects (lila-project.json version 3)' }], changes: [], validation: null };
  }
  const next: Record<string, string> = { ...files };
  const problems: ChangeProblem[] = [];
  const changes: ObjectChange[] = [];
  // Objects as they are while the operations apply in order (id → { path, object }).
  const current = new Map<string, { path: string; object: ModelObject }>();
  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith('catalog/')) continue;
    const p = parseCatalogFile(path, text);
    if (p.kind === 'object') current.set(p.object.id, { path, object: p.object });
  }
  const occupied = (id: string): boolean => current.has(id) || Object.keys(next).some((p) => p.startsWith('catalog/') && p.endsWith(`/${id}.json`));
  const checkObject = (index: number, raw: Record<string, unknown>): ModelObject | undefined => {
    if (!isModelType(String(raw['type']))) {
      problems.push({ operation: index, message: `type ${JSON.stringify(raw['type'])} is not a model type (${Object.keys(MODEL_SCHEMAS).join(', ')})` });
      return undefined;
    }
    const path = catalogPath({ type: String(raw['type']), id: String(raw['id']) });
    const r = parseCatalogFile(path, serializeCatalogObject(raw));
    if (r.kind !== 'object') {
      problems.push({ operation: index, message: r.kind === 'problem' ? r.problem.message : 'not a model object' });
      return undefined;
    }
    // Keep what the caller sent (defaults are applied on load, not written into the file).
    return raw as unknown as ModelObject;
  };
  const revisionOk = (index: number, id: string, base: number | undefined): { path: string; object: ModelObject } | undefined => {
    const cur = current.get(id);
    if (cur === undefined) {
      problems.push({ operation: index, message: `no object ${id} (known: ${[...current.keys()].sort().join(', ') || 'none'})` });
      return undefined;
    }
    if (base !== undefined && cur.object.revision !== base) {
      problems.push({ operation: index, message: `${id} is at revision ${cur.object.revision}, not ${base}: read it again` });
      return undefined;
    }
    return cur;
  };
  parsed.data.forEach((op, index) => {
    switch (op.op) {
      case 'create': {
        const raw: Record<string, unknown> = { ...op.object };
        raw['revision'] ??= 1;
        raw['modelFormat'] ??= 1;
        if (occupied(op.object.id)) {
          problems.push({ operation: index, message: `id ${op.object.id} is already used` });
          return;
        }
        const o = checkObject(index, raw);
        if (o === undefined) return;
        const path = catalogPath(o);
        next[path] = serializeCatalogObject(o);
        current.set(o.id, { path, object: o });
        changes.push({ index, op: 'create', id: o.id, type: o.type, path, before: null, after: o });
        return;
      }
      case 'replace': {
        const cur = revisionOk(index, op.object.id, op.baseRevision);
        if (cur === undefined) return;
        if (op.object.type !== cur.object.type) {
          problems.push({ operation: index, message: `${op.object.id} is a ${cur.object.type}; its type cannot change` });
          return;
        }
        const raw = { ...op.object, modelFormat: 1, revision: cur.object.revision + 1 } as Record<string, unknown>;
        const o = checkObject(index, raw);
        if (o === undefined) return;
        next[cur.path] = serializeCatalogObject(o);
        current.set(o.id, { path: cur.path, object: o });
        changes.push({ index, op: 'replace', id: o.id, type: o.type, path: cur.path, before: cur.object, after: o });
        return;
      }
      case 'update': {
        const cur = revisionOk(index, op.id, op.baseRevision);
        if (cur === undefined) return;
        const stored = JSON.parse(next[cur.path]!) as Record<string, unknown>;
        const raw: Record<string, unknown> = { ...stored, ...op.set, revision: cur.object.revision + 1 };
        for (const k of op.unset) delete raw[k];
        const o = checkObject(index, raw);
        if (o === undefined) return;
        next[cur.path] = serializeCatalogObject(o);
        current.set(o.id, { path: cur.path, object: o });
        changes.push({ index, op: 'update', id: o.id, type: o.type, path: cur.path, before: cur.object, after: o });
        return;
      }
      case 'delete': {
        const cur = revisionOk(index, op.id, op.baseRevision);
        if (cur === undefined) return;
        delete next[cur.path];
        current.delete(op.id);
        changes.push({ index, op: 'delete', id: op.id, type: cur.object.type, path: cur.path, before: cur.object, after: null });
        return;
      }
    }
  });
  if (problems.length > 0) return { accepted: false, problems, changes, validation: null };

  const explore = options.explore ?? true;
  const before = validateProject(options.before ?? (await loadBusinessProject(files)), { explore });
  const after = validateProject(await loadBusinessProject(next), { explore });
  const had = new Set(before.issues.map(key));
  const has = new Set(after.issues.map(key));
  const introduced = after.issues.filter((i) => i.severity !== 'info' && !had.has(key(i)));
  const resolved = before.issues.filter((i) => !has.has(key(i))).map((i) => ({ code: i.code, severity: i.severity, message: i.message }));
  const newErrors = introduced.filter((i) => i.severity === 'error');
  for (const i of newErrors) problems.push({ operation: -1, message: `the change introduces ${i.code}: ${i.message}` });
  const accepted = newErrors.length === 0;
  return {
    accepted,
    problems,
    changes,
    validation: { errorsBefore: before.errors, errorsAfter: after.errors, warningsAfter: after.warnings, introduced, resolved, bounded: after.bounded.label },
    ...(accepted ? { files: next } : {}),
  };
}
