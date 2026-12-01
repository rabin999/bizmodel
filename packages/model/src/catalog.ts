/**
 * The model's catalog: objects indexed by id, and reading/writing them as v3 catalog files
 * (`catalog/<type>/<id>.json`, `docs/REPOSITORY_CONTRACT.md` § 2). Pure: it turns text into
 * objects and objects into text; whoever reads the folder or the archive passes the text in.
 */
import {
  ID_PATTERN,
  isModelType,
  MODEL_SCHEMAS,
  type EntityObject,
  type ModelObject,
  type ModelType,
  type ModuleObject,
  type ProcessBindingObject,
  type RuleObject,
  type ScenarioObject,
  type StateMachineObject,
} from './schema.js';

export interface LoadProblem {
  readonly code: 'E-CATALOG-JSON' | 'E-CATALOG-SCHEMA' | 'E-CATALOG-PATH' | 'E-CATALOG-DUPLICATE' | 'E-MANIFEST';
  readonly path: string;
  readonly message: string;
}

const CATALOG_PATH = /^catalog\/([a-z][a-z0-9-]{0,31})\/([^/]+)\.json$/;

/** `catalog/<type>/<id>.json` → `{ type, id }`, or undefined when the path is not a catalog object. */
export function catalogPathParts(path: string): { type: string; id: string } | undefined {
  const m = CATALOG_PATH.exec(path);
  return m === null ? undefined : { type: m[1]!, id: m[2]! };
}

export function catalogPath(obj: { type: string; id: string }): string {
  return `catalog/${obj.type}/${obj.id}.json`;
}

/** Two-space JSON with a final newline, like the contract asks. Keys keep their order. */
export function serializeCatalogObject(obj: unknown): string {
  return `${JSON.stringify(obj, null, 2)}\n`;
}

export type ParsedCatalogFile =
  | { readonly kind: 'object'; readonly object: ModelObject; readonly raw: unknown }
  | { readonly kind: 'foreign'; readonly type: string; readonly id: string }
  | { readonly kind: 'problem'; readonly problem: LoadProblem };

/**
 * Reads one catalog file. Objects of types this package does not know (`role`, `system`, …) come
 * back as `foreign`: they are kept by the folder, not interpreted here.
 */
export function parseCatalogFile(path: string, text: string): ParsedCatalogFile {
  const parts = catalogPathParts(path);
  if (parts === undefined) {
    return { kind: 'problem', problem: { code: 'E-CATALOG-PATH', path, message: 'not a catalog/<type>/<id>.json path' } };
  }
  if (!isModelType(parts.type)) return { kind: 'foreign', type: parts.type, id: parts.id };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { kind: 'problem', problem: { code: 'E-CATALOG-JSON', path, message: `not valid JSON: ${(e as Error).message}` } };
  }
  const schema = MODEL_SCHEMAS[parts.type as ModelType];
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return { kind: 'problem', problem: { code: 'E-CATALOG-SCHEMA', path, message: detail } };
  }
  const object = parsed.data as ModelObject;
  if (object.type !== parts.type || object.id !== parts.id) {
    return {
      kind: 'problem',
      problem: { code: 'E-CATALOG-PATH', path, message: `type/id (${object.type}/${object.id}) do not match the path` },
    };
  }
  return { kind: 'object', object, raw };
}

/** All model objects, indexed. Ids are unique across the whole catalog. */
export class ModelCatalog {
  readonly modules = new Map<string, ModuleObject>();
  readonly entities = new Map<string, EntityObject>();
  readonly machines = new Map<string, StateMachineObject>();
  readonly rules = new Map<string, RuleObject>();
  readonly bindings = new Map<string, ProcessBindingObject>();
  readonly scenarios = new Map<string, ScenarioObject>();
  readonly problems: LoadProblem[] = [];
  private readonly all = new Map<string, ModelObject>();
  private readonly machineByEntity = new Map<string, StateMachineObject>();
  private readonly bindingByProcess = new Map<string, ProcessBindingObject>();

  constructor(objects: Iterable<ModelObject>) {
    const sorted = [...objects].sort((a, b) => (a.type === b.type ? cmp(a.id, b.id) : cmp(a.type, b.type)));
    for (const o of sorted) {
      if (this.all.has(o.id)) {
        this.problems.push({ code: 'E-CATALOG-DUPLICATE', path: catalogPath(o), message: `id ${o.id} is used by more than one object` });
        continue;
      }
      this.all.set(o.id, o);
      switch (o.type) {
        case 'module':
          this.modules.set(o.id, o);
          break;
        case 'entity':
          this.entities.set(o.id, o);
          break;
        case 'state-machine':
          this.machines.set(o.id, o);
          if (!this.machineByEntity.has(o.entity)) this.machineByEntity.set(o.entity, o);
          break;
        case 'rule':
          this.rules.set(o.id, o);
          break;
        case 'process-binding':
          this.bindings.set(o.id, o);
          if (!this.bindingByProcess.has(o.process)) this.bindingByProcess.set(o.process, o);
          break;
        case 'scenario':
          this.scenarios.set(o.id, o);
          break;
      }
    }
  }

  get(id: string): ModelObject | undefined {
    return this.all.get(id);
  }

  objects(): ModelObject[] {
    return [...this.all.values()];
  }

  machineOf(entityId: string): StateMachineObject | undefined {
    return this.machineByEntity.get(entityId);
  }

  bindingOf(processId: string): ProcessBindingObject | undefined {
    return this.bindingByProcess.get(processId);
  }

  /** The owning module of an object (`module` itself for a module). */
  moduleOf(id: string): string | undefined {
    const o = this.all.get(id);
    if (o === undefined) return undefined;
    return o.type === 'module' ? o.id : o.module;
  }

  label(id: string): string {
    const o = this.all.get(id);
    return o === undefined ? id : `${o.name} (${id})`;
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A fresh `<type>-<12 random [0-9a-z]>` id (contract § 2.3). Only editors call this; runs never do. */
export function newObjectId(type: string): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  const bytes = new Uint8Array(12);
  (globalThis as unknown as { crypto: { getRandomValues(a: Uint8Array): Uint8Array } }).crypto.getRandomValues(bytes);
  let suffix = '';
  for (const b of bytes) suffix += alphabet[b % 36];
  const id = `${type}-${suffix}`;
  if (!ID_PATTERN.test(id)) throw new Error(`cannot build an id for type ${type}`);
  return id;
}
