// Generates each project's BPMN files from the outlines in `<project>/outlines/*.json` with the
// upstream outline → BPMN tool (auto layout), and adds `calledElement` to call activities.
// Run after `npm run build`:  node examples/poc-business/build-bpmn.mjs
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { outlineToBpmn } from '../../packages/engine/dist/bpmn/outline.js';

const here = dirname(fileURLToPath(import.meta.url));
for (const project of ['shop', 'broken-inventory']) {
  const dir = join(here, project);
  for (const file of (await readdir(join(dir, 'outlines'))).sort()) {
    const spec = JSON.parse(await readFile(join(dir, 'outlines', file), 'utf8'));
    const { xml } = await outlineToBpmn(spec.outline, { processId: spec.processId });
    let out = xml;
    for (const [id, called] of Object.entries(spec.calledElements ?? {})) {
      out = out.replace(`<bpmn:callActivity id="${id}"`, `<bpmn:callActivity id="${id}" calledElement="${called}"`);
    }
    const slug = file.replace(/\.json$/, '');
    await mkdir(join(dir, 'processes', slug), { recursive: true });
    await writeFile(join(dir, 'processes', slug, 'model.bpmn'), out);
  }
}
