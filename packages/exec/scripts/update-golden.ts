/**
 * Rewrites the golden traces of the proof-of-concept projects:
 * `examples/poc-business/<project>/golden/<scenario>.json` (the `RunResult` as JSON).
 * Run: npm run golden:update --workspace @bizmodel/exec
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRun } from '../src/index.js';
import { loadBusinessProject } from '../src/node.js';

const root = fileURLToPath(new URL('../../../examples/poc-business/', import.meta.url));
for (const project of ['shop', 'broken-inventory']) {
  const dir = join(root, project);
  const model = await loadBusinessProject(dir);
  await mkdir(join(dir, 'golden'), { recursive: true });
  for (const id of model.catalog.scenarios.keys()) {
    const result = createRun(model, id).runToEnd();
    await writeFile(join(dir, 'golden', `${id}.json`), `${JSON.stringify(result, null, 2)}\n`);
  }
}
