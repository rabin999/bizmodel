// Plays the scripted Consultant Trade Rewards conversation (fake LLM, real commands and engine),
// prints the transcript and the result, and writes the project. Run after `npm run build`:
//   npx tsx packages/agent/scripts/build-ctr.ts [out-dir]
// The committed example is examples/consultant-trade-rewards/ (out-dir defaults to it).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkScenario, loadBusinessProject, validateProject } from '@bizmodel/exec';
import { AgentSession, AgentWorkspace, emptyProject, FakeProvider, turnText } from '../src/index.js';
import { CTR_TURNS } from '../test/fixtures/ctr-conversation.js';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? join(here, '../../../examples/consultant-trade-rewards'));
const ws = new AgentWorkspace({ ref: 'working', kind: 'working', files: emptyProject('Consultant Trade Rewards') });
const provider = new FakeProvider([]);
const session = new AgentSession(ws, provider);
for (const t of CTR_TURNS) {
  provider.push(...t.replies);
  console.log(`\n> ${t.user}`);
  const turn = await session.send(t.user);
  console.log(`[${turn.kind}, ${turn.rounds} round(s), ${turn.toolCalls.length} tool call(s)]`);
  for (const l of turnText(turn)) console.log(l);
}
const model = await loadBusinessProject(ws.view());
const report = validateProject(model, { explore: true, projectPath: 'examples/consultant-trade-rewards' });
const scenarios = [...model.catalog.scenarios.keys()];
const passed = scenarios.filter((id) => checkScenario(model, id).passed).length;
console.log(`\nResult: ${model.catalog.modules.size} modules, ${model.catalog.entities.size} entities, ${model.catalog.machines.size} state machines, ${model.catalog.rules.size} rules, ${model.processes.size} processes, ${scenarios.length} scenarios.`);
console.log(`validateProject: ${report.errors} error(s), ${report.warnings} warning(s); ${report.bounded.label}`);
for (const i of report.issues) console.log(`  ${i.severity} ${i.code}: ${i.message}`);
console.log(`checkScenario: ${passed}/${scenarios.length} meet their expectation.`);
for (const p of ['catalog', 'processes', 'lila-project.json']) rmSync(join(out, p), { recursive: true, force: true });
for (const [p, text] of Object.entries(ws.view())) {
  mkdirSync(dirname(join(out, p)), { recursive: true });
  writeFileSync(join(out, p), text);
}
console.log(`Project written to ${out}`);
