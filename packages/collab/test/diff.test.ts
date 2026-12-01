// Diff by stable id: renames are renames, not add + remove; element-level BPMN changes; layout only.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { loadBusinessProject } from '@bizmodel/exec';
import { asText, contentHash, diffModels, isModelPath, modelFiles } from '../src/index.js';
import { readModelFiles } from '../src/node/index.js';
import { cleanup, copyProject, readJson, writeJson } from './helpers.js';

// Validation runs the bounded exploration (about 1 s per run alone); the full suite runs many files at once.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterAll(cleanup);

async function load(dir: string) {
  const files = await readModelFiles(dir);
  return { files, model: await loadBusinessProject(asText(files)) };
}

describe('content hash and canonical files', () => {
  it('the hash covers the manifest, BPMN and catalog only, and changes with any byte of them', async () => {
    const dir = copyProject();
    const a = await readModelFiles(dir);
    expect(Object.keys(a).some((p) => p.startsWith('golden/') || p.startsWith('outlines/'))).toBe(false);
    const h = await contentHash(a);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await contentHash({ ...a, 'golden/x.json': '{}', 'versions/main.json': '{}' })).toBe(h);
    const rule = 'catalog/rule/rule-user-active.json';
    const changed = { ...a, [rule]: new Uint8Array([...a[rule]!, 0x20]) };
    expect(await contentHash(changed)).not.toBe(h);
  });

  it('only canonical paths are model paths (no traversal, no hidden or foreign files)', () => {
    for (const ok of ['lila-project.json', 'model.bpmn', 'processes/orders/model.bpmn', 'catalog/rule/rule-a.json', 'catalog/role/role-x.json']) expect(isModelPath(ok)).toBe(true);
    for (const bad of ['../lila-project.json', '/etc/passwd', 'catalog/rule/../../x.json', 'catalog/rule/Rule.json', 'catalog/rule/a/b.json', 'processes/../x.bpmn', 'processes/a/../../b.bpmn', 'versions/main.json', 'catalog\\rule\\a.json', '.git/config', 'catalog/rule/a.json\0', 'processes/a/.bpmn', '']) {
      expect(isModelPath(bad), bad).toBe(false);
    }
    expect(Object.keys(modelFiles({ 'x/../lila-project.json': 'a', 'lila-project.json': 'b' }))).toEqual(['lila-project.json']);
  });
});

describe('diffModels', () => {
  it('an identical copy has no changes', async () => {
    const a = await load(copyProject());
    expect(diffModels(a.files, a.files).changes).toEqual([]);
  });

  it('renaming a rule is a rename of the same id; editing its expression lists the field', async () => {
    const before = await load(copyProject());
    const dir = copyProject();
    const path = join(dir, 'catalog/rule/rule-user-active.json');
    writeJson(path, { ...readJson(path), name: 'Account is active', expression: 'lookup(@entity-user, case.userId).state == "active"' });
    const after = await load(dir);
    const d = diffModels(before.files, after.files, { before: before.model, after: after.model });
    expect(d.changes).toHaveLength(1);
    expect(d.changes[0]).toMatchObject({ key: 'catalog:rule-user-active', kind: 'rule', change: 'modified', name: 'Account is active', previousName: 'User is active', renamed: true, fields: ['expression', 'name'], module: 'module-auth' });
    expect(d.summary).toEqual({ added: 0, removed: 0, modified: 1, renamed: 1 });
  });

  it('a process renamed and moved to a new slug is the same process (by its stable id), with its renamed step', async () => {
    const before = await load(copyProject());
    const dir = copyProject();
    const manifestPath = join(dir, 'lila-project.json');
    const m = readJson(manifestPath) as { processes: { id: string; slug: string; name: string }[] };
    const p = m.processes.find((x) => x.id === 'process-publish-product')!;
    p.slug = 'go-live';
    p.name = 'Put product on sale';
    writeJson(manifestPath, m);
    renameSync(join(dir, 'processes/publish-product'), join(dir, 'processes/go-live'));
    const bpmn = join(dir, 'processes/go-live/model.bpmn');
    writeFileSync(bpmn, readFileSync(bpmn, 'utf8').replace('<bpmn:task id="publish" name="Publish product">', '<bpmn:task id="publish" name="Go live">'));
    const after = await load(dir);
    const d = diffModels(before.files, after.files, { before: before.model, after: after.model });
    const processChanges = d.changes.filter((c) => c.kind === 'process');
    expect(processChanges).toHaveLength(1);
    const c = processChanges[0]!;
    expect(c).toMatchObject({ id: 'process-publish-product', change: 'modified', renamed: true, previousName: 'Publish product', name: 'Put product on sale' });
    expect(c.fields).toEqual(['bpmn', 'name', 'slug']);
    expect(c.elements).toEqual([{ id: 'publish', kind: 'node', change: 'modified', name: 'Go live', previousName: 'Publish product', renamed: true, fields: ['name'] }]);
    expect(d.changes.filter((x) => x.change === 'added' || x.change === 'removed')).toEqual([]);
  });

  it('added and removed objects and BPMN elements; a diagram-only move is marked layout only', async () => {
    const before = await load(copyProject());
    const dir = copyProject();
    const rule = readJson(join(dir, 'catalog/rule/rule-user-active.json'));
    writeJson(join(dir, 'catalog/rule/rule-user-new.json'), { ...rule, id: 'rule-user-new', name: 'New' });
    const { rmSync } = await import('node:fs');
    rmSync(join(dir, 'catalog/scenario/scenario-suspend-user.json'));
    const bpmn = join(dir, 'processes/register/model.bpmn');
    const xml = readFileSync(bpmn, 'utf8');
    const moved = xml.replace(/(<dc:Bounds x=")(\d+)/, (_m, a: string, x: string) => `${a}${Number(x) + 40}`);
    expect(moved).not.toBe(xml);
    writeFileSync(bpmn, moved);
    const after = await load(dir);
    const d = diffModels(before.files, after.files, { before: before.model, after: after.model });
    expect(d.changes.map((c) => [c.key, c.change])).toEqual([
      ['catalog:rule-user-new', 'added'],
      ['catalog:scenario-suspend-user', 'removed'],
      ['process:process-register', 'modified'],
    ]);
    expect(d.changes[2]).toMatchObject({ fields: ['bpmn'], elements: [], layoutOnly: true });
  });

  it('element added, removed and rewired are listed by element id', async () => {
    const before = await load(copyProject());
    const dir = copyProject();
    const bpmn = join(dir, 'processes/publish-product/model.bpmn');
    const xml = readFileSync(bpmn, 'utf8')
      .replace('<bpmn:outgoing>Flow_checkOwner_publish</bpmn:outgoing>', '<bpmn:outgoing>Flow_checkOwner_notify</bpmn:outgoing>')
      .replace('<bpmn:incoming>Flow_checkOwner_publish</bpmn:incoming>', '<bpmn:incoming>Flow_notify_publish</bpmn:incoming>')
      .replace(
        '<bpmn:sequenceFlow id="Flow_checkOwner_publish" sourceRef="checkOwner" targetRef="publish" />',
        '<bpmn:task id="notify" name="Notify seller"><bpmn:incoming>Flow_checkOwner_notify</bpmn:incoming><bpmn:outgoing>Flow_notify_publish</bpmn:outgoing></bpmn:task>\n    <bpmn:sequenceFlow id="Flow_checkOwner_notify" sourceRef="checkOwner" targetRef="notify" />\n    <bpmn:sequenceFlow id="Flow_notify_publish" sourceRef="notify" targetRef="publish" />',
      );
    writeFileSync(bpmn, xml);
    const after = await load(dir);
    const d = diffModels(before.files, after.files, { before: before.model, after: after.model });
    const els = d.changes[0]!.elements!.map((e) => `${e.change} ${e.kind} ${e.id}${e.fields.length > 0 ? ` [${e.fields.join(',')}]` : ''}`);
    expect(els).toEqual([
      'modified node checkOwner [outgoing]',
      'added node notify',
      'modified node publish [incoming]',
      'added flow Flow_checkOwner_notify',
      'removed flow Flow_checkOwner_publish',
      'added flow Flow_notify_publish',
    ]);
  });

  it('a broken catalog file is still compared (as content) and never crashes the diff', async () => {
    const before = await load(copyProject());
    const dir = copyProject();
    writeFileSync(join(dir, 'catalog/rule/rule-user-active.json'), '{ not json');
    const after = await load(dir);
    const d = diffModels(before.files, after.files, { before: before.model, after: after.model });
    expect(d.changes).toMatchObject([{ key: 'catalog:rule-user-active', change: 'modified', fields: ['content'] }]);
  });
});
