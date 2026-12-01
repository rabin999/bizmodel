// Three-way merge by stable id: one-sided changes merge, equal changes merge, the same object
// changed differently on both sides is a reported conflict, never a silent overwrite.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeModels, mergedText, toBytes, toText } from '../src/index.js';
import { SHOP } from './helpers.js';

const read = (p: string): string => readFileSync(join(SHOP, p), 'utf8');
const MANIFEST = read('lila-project.json');
const RULE_A = 'catalog/rule/rule-user-active.json';
const RULE_B = 'catalog/rule/rule-user-authorized.json';
const BPMN = 'processes/register/model.bpmn';

function base(): Record<string, string> {
  return { 'lila-project.json': MANIFEST, [RULE_A]: read(RULE_A), [RULE_B]: read(RULE_B), [BPMN]: read(BPMN) };
}

function edit(text: string, change: Record<string, unknown>): string {
  return `${JSON.stringify({ ...(JSON.parse(text) as object), ...change }, null, 2)}\n`;
}

describe('mergeModels', () => {
  it('fast-forwards when the main model did not change: the result is exactly theirs', () => {
    const b = base();
    const theirs = { ...b, [RULE_A]: edit(b[RULE_A]!, { explanation: 'new' }) };
    const r = mergeModels(b, b, theirs);
    expect(r.fastForward).toBe(true);
    expect(r.conflicts).toEqual([]);
    expect(r.taken).toEqual(['catalog:rule-user-active']);
    expect(mergedText(r.files!)).toEqual(theirs);
  });

  it('combines changes to different objects, keeping the manifest bytes when it did not change', () => {
    const b = base();
    const ours = { ...b, [RULE_B]: edit(b[RULE_B]!, { explanation: 'ours' }) };
    const theirs = { ...b, [RULE_A]: edit(b[RULE_A]!, { explanation: 'theirs' }) };
    const r = mergeModels(b, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(r.fastForward).toBe(false);
    const out = mergedText(r.files!);
    expect(out[RULE_A]).toBe(theirs[RULE_A]);
    expect(out[RULE_B]).toBe(ours[RULE_B]);
    expect(out['lila-project.json']).toBe(MANIFEST);
  });

  it('the same object changed differently on both sides is a conflict; nothing is written', () => {
    const b = base();
    const ours = { ...b, [RULE_A]: edit(b[RULE_A]!, { expression: 'true' }) };
    const theirs = { ...b, [RULE_A]: edit(b[RULE_A]!, { expression: 'false' }), [RULE_B]: edit(b[RULE_B]!, { explanation: 'fine' }) };
    const r = mergeModels(b, ours, theirs);
    expect(r.files).toBeNull();
    expect(r.conflicts).toEqual([
      { key: 'catalog:rule-user-active', kind: 'rule', id: 'rule-user-active', name: 'User is active', ours: 'modified', theirs: 'modified', message: 'rule rule-user-active (User is active) was modified in the main model and modified in the approved version' },
    ]);
  });

  it('the same change on both sides is not a conflict', () => {
    const b = base();
    const same = { ...b, [RULE_A]: edit(b[RULE_A]!, { expression: 'true' }) };
    const r = mergeModels(b, same, { ...same });
    expect(r.conflicts).toEqual([]);
    expect(mergedText(r.files!)[RULE_A]).toBe(same[RULE_A]);
  });

  it('modified on one side and removed on the other is a conflict', () => {
    const b = base();
    const ours = { ...b, [RULE_A]: edit(b[RULE_A]!, { expression: 'true' }) };
    const theirs = { ...b };
    delete theirs[RULE_A];
    const r = mergeModels(b, ours, theirs);
    expect(r.conflicts).toMatchObject([{ id: 'rule-user-active', ours: 'modified', theirs: 'removed' }]);
  });

  it('an explicit resolution settles a conflict, by id or by key; resolutions never apply to non-conflicts', () => {
    const b = base();
    const ours = { ...b, [RULE_A]: edit(b[RULE_A]!, { expression: 'true' }) };
    const theirs = { ...b, [RULE_A]: edit(b[RULE_A]!, { expression: 'false' }), [RULE_B]: edit(b[RULE_B]!, { explanation: 'theirs' }) };
    const r1 = mergeModels(b, ours, theirs, { 'rule-user-active': 'theirs', 'rule-user-authorized': 'ours' });
    expect(r1.resolved).toEqual(['catalog:rule-user-active']);
    expect(mergedText(r1.files!)[RULE_A]).toBe(theirs[RULE_A]);
    expect(mergedText(r1.files!)[RULE_B]).toBe(theirs[RULE_B]); // not a conflict: theirs is taken
    const r2 = mergeModels(b, ours, theirs, { 'catalog:rule-user-active': 'ours' });
    expect(mergedText(r2.files!)[RULE_A]).toBe(ours[RULE_A]);
  });

  it('processes added on both sides end up in the manifest, ours first; a removed process disappears', () => {
    const b = base();
    const m = JSON.parse(MANIFEST) as { processes: { id: string; slug: string; name: string; model: { id: string; name: string; revision: number } }[] };
    const add = (id: string, slug: string): { id: string; slug: string; name: string; model: { id: string; name: string; revision: number }; scenarioRevisions: object } => ({ id, slug, name: slug, model: { id: `P_${slug}`, name: 'model.bpmn', revision: 1 }, scenarioRevisions: {} });
    const ours = { ...b, 'lila-project.json': `${JSON.stringify({ ...m, processes: [...m.processes, add('process-ours', 'ours-flow')] }, null, 2)}\n`, 'processes/ours-flow/model.bpmn': b[BPMN]! };
    const theirsProcesses = m.processes.filter((p) => p.id !== 'process-release-stock');
    const theirs = { ...b, 'lila-project.json': `${JSON.stringify({ ...m, processes: [...theirsProcesses, add('process-theirs', 'theirs-flow')] }, null, 2)}\n`, 'processes/theirs-flow/model.bpmn': b[BPMN]! };
    const r = mergeModels(b, ours, theirs);
    expect(r.conflicts).toEqual([]);
    const out = mergedText(r.files!);
    const merged = JSON.parse(out['lila-project.json']!) as { processes: { id: string }[]; name: string };
    expect(merged.name).toBe('Shop (proof of concept)');
    expect(merged.processes.map((p) => p.id)).toEqual([...theirsProcesses.map((p) => p.id), 'process-ours', 'process-theirs']);
    expect(Object.keys(out)).toEqual(expect.arrayContaining(['processes/ours-flow/model.bpmn', 'processes/theirs-flow/model.bpmn']));
    // Key order and formatting of the manifest are kept.
    expect(Object.keys(merged)).toEqual(Object.keys(JSON.parse(MANIFEST) as object));
  });

  it('one process renamed on one side and its BPMN edited on the other is a conflict on that process', () => {
    const b = base();
    const m = JSON.parse(MANIFEST) as { processes: { id: string; name: string }[] };
    const renamed = { ...m, processes: m.processes.map((p) => (p.id === 'process-register' ? { ...p, name: 'Sign up' } : p)) };
    const ours = { ...b, 'lila-project.json': `${JSON.stringify(renamed, null, 2)}\n` };
    const theirs = { ...b, [BPMN]: b[BPMN]!.replace('name="Register user"', 'name="Register a user"') };
    expect(theirs[BPMN]).not.toBe(b[BPMN]);
    const r = mergeModels(b, ours, theirs);
    expect(r.conflicts).toMatchObject([{ key: 'process:process-register', ours: 'modified', theirs: 'modified' }]);
  });

  it('bytes round-trip exactly (no re-encoding of untouched files)', () => {
    const b = base();
    const weird = `${b[RULE_A]!.trimEnd()}  \r\n`;
    const theirs = { ...b, [RULE_A]: weird };
    const r = mergeModels(b, { ...b, [RULE_B]: edit(b[RULE_B]!, { explanation: 'x' }) }, theirs);
    expect(toText(r.files![RULE_A]!)).toBe(weird);
    expect([...r.files![BPMN]!]).toEqual([...toBytes(b[BPMN]!)]);
  });
});
