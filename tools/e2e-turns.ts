// Prints the scripted POC conversation (packages/agent/test/fixtures) as JSON, for tools/e2e-workspace.mjs.
import { EXTENSION_TURNS, POC_TURNS } from '../packages/agent/test/fixtures/poc-conversation.js';
process.stdout.write(JSON.stringify({ poc: POC_TURNS, ext: EXTENSION_TURNS }));
