/**
 * The references between model objects, read from the catalog and the bindings: who uses what.
 * Processes are not catalog objects; they appear as `process` targets (the manifest id). Broken
 * references and expressions that do not parse are skipped here (`validateProject` reports them).
 */
import { expressionRefs, parseExpression, type ModelObject } from '@bizmodel/model';
import type { BusinessModel } from '../project.js';

export type RefKind = 'module' | 'entity' | 'state-machine' | 'rule' | 'process-binding' | 'process' | 'scenario';

export interface Reference {
  /** The referenced id. */
  readonly to: string;
  /** What `to` is, when it exists (`missing` otherwise). */
  readonly kind: RefKind | 'missing';
  /** Where in the referencing object (`elements.reserve.actions[1].entity`). */
  readonly path: string;
}

function exprIds(source: string): string[] {
  try {
    return [...expressionRefs(parseExpression(source)).ids];
  } catch {
    return [];
  }
}

/** Every id an object names, in the order they appear in the object. */
export function objectReferences(model: BusinessModel, o: ModelObject): Reference[] {
  const raw: { to: string; path: string }[] = [];
  const add = (to: string | undefined, path: string): void => {
    if (to !== undefined) raw.push({ to, path });
  };
  const expr = (source: string | undefined, path: string): void => {
    if (source === undefined) return;
    for (const id of exprIds(source)) add(id, path);
  };
  const exprMap = (m: Readonly<Record<string, string>> | undefined, path: string): void => {
    for (const [k, v] of Object.entries(m ?? {})) expr(v, `${path}.${k}`);
  };
  if (o.type !== 'module') add(o.module, 'module');
  switch (o.type) {
    case 'module':
      o.dependencies.forEach((d, i) => add(d, `dependencies[${i}]`));
      break;
    case 'entity':
      o.fields.forEach((f, i) => add(f.reference?.entity, `fields[${i}].reference.entity`));
      o.validations.forEach((r, i) => add(r, `validations[${i}]`));
      break;
    case 'state-machine':
      add(o.entity, 'entity');
      o.transitions.forEach((t, i) => {
        add(t.guard, `transitions[${i}].guard`);
        t.actions.forEach((a, j) => expr(a.value, `transitions[${i}].actions[${j}].value`));
      });
      break;
    case 'rule':
      add(o.entity, 'entity');
      expr(o.expression, 'expression');
      break;
    case 'process-binding':
      add(o.process, 'process');
      for (const [el, b] of Object.entries(o.elements)) {
        const at = `elements.${el}`;
        b.actions.forEach((a, i) => {
          const p = `${at}.actions[${i}]`;
          switch (a.kind) {
            case 'create':
              add(a.entity, `${p}.entity`);
              exprMap(a.values, `${p}.values`);
              break;
            case 'read':
            case 'delete':
              add(a.entity, `${p}.entity`);
              expr(a.id, `${p}.id`);
              break;
            case 'update':
              add(a.entity, `${p}.entity`);
              expr(a.id, `${p}.id`);
              exprMap(a.values, `${p}.values`);
              break;
            case 'transition':
              add(a.machine, `${p}.machine`);
              expr(a.id, `${p}.id`);
              break;
            case 'calculate':
              add(a.rule, `${p}.rule`);
              expr(a.expression, `${p}.expression`);
              break;
            case 'validate':
              add(a.rule, `${p}.rule`);
              break;
            case 'externalCall':
              exprMap(a.request, `${p}.request`);
              break;
            case 'humanInput':
            case 'fail':
              break;
          }
        });
        if (b.call !== undefined) {
          add(b.call.process, `${at}.call.process`);
          exprMap(b.call.inputs, `${at}.call.inputs`);
          exprMap(b.call.outputs, `${at}.call.outputs`);
        }
        expr(b.timer?.date, `${at}.timer.date`);
        if (b.message !== undefined) {
          expr(b.message.correlation, `${at}.message.correlation`);
          exprMap(b.message.payload, `${at}.message.payload`);
          exprMap(b.message.outputs, `${at}.message.outputs`);
        }
        add(b.loop?.condition, `${at}.loop.condition`);
        expr(b.multiInstance?.collection, `${at}.multiInstance.collection`);
        expr(b.multiInstance?.output?.value, `${at}.multiInstance.output.value`);
      }
      for (const [flow, f] of Object.entries(o.flows)) add(f.condition, `flows.${flow}.condition`);
      break;
    case 'scenario':
      add(o.process, 'process');
      for (const entity of Object.keys(o.initialStore)) add(entity, `initialStore.${entity}`);
      for (const entity of Object.keys(o.expected?.store ?? {})) add(entity, `expected.store.${entity}`);
      break;
  }
  return raw.map((r) => ({ ...r, kind: kindOf(model, r.to) }));
}

export function kindOf(model: BusinessModel, id: string): RefKind | 'missing' {
  const o = model.catalog.get(id);
  if (o !== undefined) return o.type;
  return model.processes.has(id) ? 'process' : 'missing';
}

/** The module that owns an id: the object's module, or the module of a process's binding. */
export function ownerModule(model: BusinessModel, id: string): string | undefined {
  if (model.processes.has(id) && model.catalog.get(id) === undefined) return model.catalog.bindingOf(id)?.module;
  return model.catalog.moduleOf(id);
}
