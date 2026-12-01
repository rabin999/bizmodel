// Plays the scripted POC conversation (fake LLM, real commands and engine) and prints the
// transcript and the result. Run after `npm run build`:  npx tsx packages/agent/scripts/poc-demo.ts [out-dir]
// With an out-dir, the resulting project is written there.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkScenario, loadBusinessProject, validateProject } from '@bizmodel/exec';
import { AgentSession, AgentWorkspace, emptyProject, FakeProvider, turnText } from '../src/index.js';
import { POC_TURNS } from '../test/fixtures/poc-conversation.js';

const ws = new AgentWorkspace({ ref: 'working', kind: 'working', files: emptyProject('Shop (built by the agent)') });
const provider = new FakeProvider([]);
const session = new AgentSession(ws, provider);
for (const t of POC_TURNS) {
  provider.push(...t.replies);
  console.log(`\n> ${t.user}`);
  const turn = await session.send(t.user);
  console.log(`[${turn.kind}, ${turn.rounds} round(s), ${turn.toolCalls.length} tool call(s)]`);
  for (const l of turnText(turn)) console.log(l);
}
const model = await loadBusinessProject(ws.view());
const report = validateProject(model, { explore: true });
const scenarios = [...model.catalog.scenarios.keys()];
const passed = scenarios.filter((id) => checkScenario(model, id).passed).length;
console.log(`\nResult: ${model.catalog.modules.size} modules, ${model.catalog.entities.size} entities, ${model.catalog.machines.size} state machines, ${model.catalog.rules.size} rules, ${model.processes.size} processes, ${scenarios.length} scenarios.`);
console.log(`validateProject: ${report.errors} error(s), ${report.warnings} warning(s); ${report.bounded.label}`);
for (const i of report.issues) console.log(`  ${i.severity} ${i.code}: ${i.message}`);
console.log(`checkScenario: ${passed}/${scenarios.length} meet their expectation.`);
const out = process.argv[2];
if (out !== undefined) {
  for (const [p, text] of Object.entries(ws.view())) {
    mkdirSync(dirname(join(out, p)), { recursive: true });
    writeFileSync(join(out, p), text);
  }
  console.log(`Project written to ${out}`);
}
