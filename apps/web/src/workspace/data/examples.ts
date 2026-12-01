/**
 * The business example projects, built into the app so they open in one click from the welcome
 * screen: the proof of concept (`examples/poc-business`: `shop`, three modules — users, products,
 * inventory — and `broken-inventory`, a deliberate invariant defect the validation finds) and
 * Consultant Trade Rewards (`examples/consultant-trade-rewards`, the first real-world case).
 */
import { readProjectFiles } from '../../project';
import type { ProjectDocument } from '../../store/ProjectStore';

const SHOP = import.meta.glob(['../../../../../examples/poc-business/shop/lila-project.json', '../../../../../examples/poc-business/shop/processes/**/*.bpmn', '../../../../../examples/poc-business/shop/catalog/**/*.json'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const BROKEN = import.meta.glob(['../../../../../examples/poc-business/broken-inventory/lila-project.json', '../../../../../examples/poc-business/broken-inventory/processes/**/*.bpmn', '../../../../../examples/poc-business/broken-inventory/catalog/**/*.json'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const CTR = import.meta.glob(['../../../../../examples/consultant-trade-rewards/lila-project.json', '../../../../../examples/consultant-trade-rewards/processes/**/*.bpmn', '../../../../../examples/consultant-trade-rewards/catalog/**/*.json'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

export const BUSINESS_EXAMPLES = ['shop', 'broken-inventory', 'consultant-trade-rewards'] as const;
export type BusinessExampleId = (typeof BUSINESS_EXAMPLES)[number];

/** Glob keys → project-relative paths. */
function relative(files: Record<string, string>, folder: string): Record<string, string> {
  const marker = `/${folder}/`;
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k.slice(k.indexOf(marker) + marker.length), v]));
}

export function businessExampleFiles(id: BusinessExampleId): Readonly<Record<string, string>> {
  if (id === 'consultant-trade-rewards') return relative(CTR, 'examples/consultant-trade-rewards');
  return relative(id === 'shop' ? SHOP : BROKEN, `examples/poc-business/${id}`);
}

export function businessExample(id: BusinessExampleId): ProjectDocument {
  return readProjectFiles(businessExampleFiles(id));
}
