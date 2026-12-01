/**
 * The business proof-of-concept projects (`examples/poc-business`), built into the app so they open
 * in one click from the welcome screen: `shop` (three modules: users, products, inventory) and
 * `broken-inventory` (a deliberate invariant defect the validation finds).
 */
import { readProjectFiles } from '../../project';
import type { ProjectDocument } from '../../store/ProjectStore';

const SHOP = import.meta.glob(['../../../../../examples/poc-business/shop/lila-project.json', '../../../../../examples/poc-business/shop/processes/**/*.bpmn', '../../../../../examples/poc-business/shop/catalog/**/*.json'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const BROKEN = import.meta.glob(['../../../../../examples/poc-business/broken-inventory/lila-project.json', '../../../../../examples/poc-business/broken-inventory/processes/**/*.bpmn', '../../../../../examples/poc-business/broken-inventory/catalog/**/*.json'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

export const BUSINESS_EXAMPLES = ['shop', 'broken-inventory'] as const;
export type BusinessExampleId = (typeof BUSINESS_EXAMPLES)[number];

/** Glob keys → project-relative paths. */
function relative(files: Record<string, string>, folder: string): Record<string, string> {
  const marker = `/examples/poc-business/${folder}/`;
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k.slice(k.indexOf(marker) + marker.length), v]));
}

export function businessExampleFiles(id: BusinessExampleId): Readonly<Record<string, string>> {
  return relative(id === 'shop' ? SHOP : BROKEN, id);
}

export function businessExample(id: BusinessExampleId): ProjectDocument {
  return readProjectFiles(businessExampleFiles(id));
}
