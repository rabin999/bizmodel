// The folder store: immutable approved versions, drafts, review states, approval rules,
// comments, restore, merge, and hostile input.
import { appendFileSync, chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { readProjectFiles } from '@bizmodel/exec/node';
import { contentHash } from '../src/index.js';
import { CollabError, readModelFiles, Repository } from '../src/node/index.js';
import { applyStep, approveMvp, cleanup, copyProject, editor, openRepo, owner, readJson, reviewer, SHOP } from './helpers.js';

// Validation runs the bounded exploration (about 1 s per run alone); the full suite runs many files at once.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterAll(cleanup);

async function refused(p: Promise<unknown>, code: string): Promise<CollabError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(CollabError);
    expect((e as CollabError).code).toBe(code);
    return e as CollabError;
  }
  throw new Error(`expected ${code}, but it succeeded`);
}

function snapshotBytes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else out[p] = readFileSync(join(dir, p)).toString('base64');
    }
  };
  walk('');
  return out;
}

describe('approved versions are immutable', () => {
  it('v1 is a byte-identical, read-only copy whose hash never changes; every write to it is refused', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    const hash = await approveMvp(repo);
    const v1 = join(dir, 'versions/approved/v1');
    const before = snapshotBytes(v1);
    expect(await contentHash(await readModelFiles(v1))).toBe(hash);
    expect(await contentHash(await readModelFiles(SHOP))).toBe(hash);
    expect(readFileSync(join(v1, 'catalog/rule/rule-user-can-sell.json'))).toEqual(readFileSync(join(SHOP, 'catalog/rule/rule-user-can-sell.json')));
    expect(statSync(join(v1, 'catalog/rule/rule-user-can-sell.json')).mode & 0o222).toBe(0);
    const rec = readJson(join(dir, 'versions/approved/v1.json'));
    expect(rec).toMatchObject({ version: 'v1', number: 1, hash, parent: null, source: 'main', approvedBy: reviewer.name });

    for (const ref of ['v1', 'latest', 'main']) {
      await refused(repo.writeDraftFile(owner, ref, 'catalog/rule/rule-user-can-sell.json', '{}'), 'E-IMMUTABLE');
      await refused(repo.deleteDraftFile(owner, ref, 'catalog/rule/rule-user-can-sell.json'), 'E-IMMUTABLE');
    }
    await refused(repo.setStatus(owner, 'v1', 'draft'), 'E-IMMUTABLE');
    await refused(repo.approve(reviewer, 'v1', hash), 'E-IMMUTABLE');
    await refused(repo.requestChanges(reviewer, 'v1', hash, 'no'), 'E-IMMUTABLE');
    // Approving the same content again does not create a second version.
    await repo.setStatus(owner, 'main', 'draft').catch(() => undefined);
    const m = await repo.status('main');
    expect(m).toMatchObject({ status: 'approved', matches: 'v1', base: 'v1' });
    await refused(repo.setStatus(owner, 'main', 'approved'), 'E-STATE');

    // A draft approved as a version is closed: it cannot be written any more.
    const d = await repo.createDraft(editor, { title: 'small' });
    await repo.writeDraftFile(editor, d.ref, 'catalog/rule/rule-user-active.json', readFileSync(join(SHOP, 'catalog/rule/rule-user-active.json'), 'utf8').replace('not pending', 'not pending,'));
    await repo.setStatus(editor, d.ref, 'under-review');
    const dh = (await repo.target(d.ref)).hash;
    const { version } = await repo.approve(reviewer, d.ref, dh);
    expect(version.version).toBe('v2');
    expect(existsSync(join(dir, 'versions/drafts', d.ref))).toBe(false);
    await refused(repo.writeDraftFile(editor, d.ref, 'catalog/rule/rule-user-active.json', '{}'), 'E-IMMUTABLE');
    await refused(repo.approve(reviewer, d.ref, dh), 'E-IMMUTABLE');
    await refused(repo.target(d.ref), 'E-STATE');

    expect(snapshotBytes(v1)).toEqual(before);
    // The main model's own reader never picks up snapshot or draft files.
    expect(Object.keys(await readProjectFiles(dir)).filter((p) => p.startsWith('versions/'))).toEqual([]);
    expect((await repo.listVersions()).versions.map((v) => [v.version, v.hash, v.intact])).toEqual([
      ['v1', hash, true],
      ['v2', dh, true],
    ]);
  });

  it('a version changed on disk behind the tool is detected and never used', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const f = join(dir, 'versions/approved/v1/catalog/rule/rule-user-active.json');
    chmodSync(f, 0o644);
    appendFileSync(f, ' ');
    expect((await repo.listVersions()).versions[0]!.intact).toBe(false);
    await refused(repo.target('v1'), 'E-TAMPERED');
    await refused(repo.createDraft(editor), 'E-TAMPERED');
    await refused(repo.restore(owner, 'v1'), 'E-TAMPERED');
  });
});

describe('crash safety', () => {
  it('a snapshot folder left without its record by a crashed approval is not a version and is replaced', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'versions/approved/v1/catalog'), { recursive: true });
    writeFileSync(join(dir, 'versions/approved/v1/catalog/junk.json'), '{}');
    expect((await repo.listVersions()).versions).toEqual([]);
    const hash = await approveMvp(repo);
    expect(existsSync(join(dir, 'versions/approved/v1/catalog/junk.json'))).toBe(false);
    expect((await repo.target('v1')).hash).toBe(hash);
  });
});

describe('drafts and review', () => {
  it('a draft needs an approved version; it starts as an exact copy with base v1', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await refused(repo.createDraft(editor), 'E-NOT-FOUND');
    const hash = await approveMvp(repo);
    const d = await repo.createDraft(editor, { title: '  Suspended users  ' });
    expect(d).toMatchObject({ kind: 'draft', title: 'Suspended users', status: 'draft', base: 'v1', hash });
    expect(d.ref).toMatch(/^draft-[0-9a-z]{12}$/);
    expect(d.history).toMatchObject([{ action: 'created', by: editor.name, version: 'v1' }]);
  });

  it('approval rules: exact revision, under review, no validation errors; warnings allowed and recorded', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const d = (await repo.createDraft(editor)).ref;
    applyStep('step-1', join(dir, 'versions/drafts', d));
    const h1 = (await repo.target(d)).hash;
    // Not under review yet.
    await refused(repo.approve(reviewer, d, h1), 'E-STATE');
    await repo.setStatus(editor, d, 'under-review', 'ready');
    // Editing under review is refused through the store.
    await refused(repo.writeDraftFile(editor, d, 'catalog/rule/rule-user-active.json', '{}'), 'E-STATE');
    // Not the exact revision.
    await refused(repo.approve(reviewer, d, '0'.repeat(64)), 'E-HASH-MISMATCH');
    await refused(repo.approve(reviewer, d, 'abc'), 'E-INPUT');
    // Validation errors (the suspended-user scenario now misses its expectation) block approval.
    const e = await refused(repo.approve(reviewer, d, h1), 'E-VALIDATION');
    expect((e.details as { validation: { errors: number; codes: { code: string }[] } }).validation).toMatchObject({ errors: 1, codes: [{ code: 'E-SCENARIO-MISMATCH' }] });
    expect(await repo.approvals(d)).toEqual([]);
    // The reviewer sends it back with feedback; the validation summary is recorded with its hash.
    const rc = await repo.requestChanges(reviewer, d, h1, 'scenario-create-product-suspended now fails');
    expect(rc).toMatchObject({ decision: 'changes-requested', hash: h1, version: null, approver: reviewer.name, role: 'reviewer', validation: { errors: 1, warnings: 0 } });
    expect(rc.validation.reportHash).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(join(dir, 'versions/reports', `${rc.validation.reportHash}.json`))).toBe(true);
    expect((await repo.status(d)).status).toBe('draft');

    // Fixed, plus a copy of a rule under an id without its type prefix: two warnings, which do not block.
    applyStep('step-2', join(dir, 'versions/drafts', d));
    const odd = readJson(join(SHOP, 'catalog/rule/rule-user-active.json'));
    await repo.writeDraftFile(editor, d, 'catalog/rule/active-check.json', `${JSON.stringify({ ...odd, id: 'active-check' }, null, 2)}\n`);
    await repo.setStatus(editor, d, 'under-review');
    const h2 = (await repo.target(d)).hash;
    // A change after the review started invalidates the review status (local edits bypass the store).
    writeFileSync(join(dir, 'versions/drafts', d, 'catalog/rule/active-check.json'), `${JSON.stringify({ ...odd, id: 'active-check', name: 'x' }, null, 2)}\n`);
    expect(await repo.status(d)).toMatchObject({ status: 'draft', changedSinceStatus: true });
    await refused(repo.approve(reviewer, d, h2), 'E-HASH-MISMATCH');
    await repo.setStatus(editor, d, 'under-review');
    const h3 = (await repo.target(d)).hash;
    const { approval, version } = await repo.approve(reviewer, d, h3, 'Accepted with warnings');
    expect(approval).toMatchObject({ decision: 'approved', hash: h3, version: 'v2', validation: { errors: 0, warnings: 2, codes: [{ code: 'W-ID-PREFIX', severity: 'warning', count: 1 }, { code: 'W-RULE-DUPLICATE', severity: 'warning', count: 1 }] }, feedback: 'Accepted with warnings' });
    expect(version).toMatchObject({ version: 'v2', parent: 'v1', source: d, hash: h3 });
    expect((await repo.approvals()).map((a) => [a.seq, a.decision, a.target])).toEqual([
      [1, 'approved', 'main'],
      [2, 'changes-requested', d],
      [3, 'approved', d],
    ]);
    expect((await repo.status(d)).history.map((h) => h.action)).toEqual(['created', 'status', 'changes-requested', 'status', 'status', 'approved']);
  });

  it('a draft can add a module and extend a process; the diff and the approval see both', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const d = (await repo.createDraft(editor, { title: 'Billing' })).ref;
    await repo.writeDraftFile(editor, d, 'catalog/module/module-billing.json', `${JSON.stringify({ type: 'module', id: 'module-billing', name: 'Billing', revision: 1, modelFormat: 1, dependencies: ['module-product'] }, null, 2)}\n`);
    const bpmnPath = 'processes/publish-product/model.bpmn';
    const xml = readFileSync(join(SHOP, bpmnPath), 'utf8')
      .replace('<bpmn:outgoing>Flow_checkOwner_publish</bpmn:outgoing>', '<bpmn:outgoing>Flow_checkOwner_notify</bpmn:outgoing>')
      .replace('<bpmn:incoming>Flow_checkOwner_publish</bpmn:incoming>', '<bpmn:incoming>Flow_notify_publish</bpmn:incoming>')
      .replace(
        '<bpmn:sequenceFlow id="Flow_checkOwner_publish" sourceRef="checkOwner" targetRef="publish" />',
        '<bpmn:task id="notify" name="Notify followers"><bpmn:incoming>Flow_checkOwner_notify</bpmn:incoming><bpmn:outgoing>Flow_notify_publish</bpmn:outgoing></bpmn:task>\n    <bpmn:sequenceFlow id="Flow_checkOwner_notify" sourceRef="checkOwner" targetRef="notify" />\n    <bpmn:sequenceFlow id="Flow_notify_publish" sourceRef="notify" targetRef="publish" />',
      );
    await repo.writeDraftFile(editor, d, bpmnPath, xml);
    const diff = await repo.diff('v1', d);
    expect(diff.changes.map((c) => [c.key, c.change])).toEqual([
      ['catalog:module-billing', 'added'],
      ['process:process-publish-product', 'modified'],
    ]);
    expect(diff.changes[1]!.elements!.filter((e) => e.change === 'added').map((e) => e.id)).toEqual(['notify', 'Flow_checkOwner_notify', 'Flow_notify_publish']);
    const impact = await repo.impact(d);
    expect(impact.processes.map((p) => p.id)).toContain('process-publish-product');
    const reg = await repo.regress(d);
    expect(reg.summary.regressions).toBe(0);
    expect(reg.scenarios.find((s) => s.scenario === 'scenario-publish-product')!.changes).toEqual(['path: now visits notify']);
    await repo.setStatus(editor, d, 'under-review');
    const { version } = await repo.approve(reviewer, d, (await repo.target(d)).hash);
    expect(version.files['catalog/module/module-billing.json']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('comments and change requests are anchored on stable ids that must exist', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const d = (await repo.createDraft(editor)).ref;
    const c1 = await repo.comment(reviewer, d, { object: 'rule-user-can-sell' }, 'Suspended sellers should still prepare products.');
    const c2 = await repo.comment(reviewer, d, { process: 'process-publish-product', element: 'checkOwner' }, 'Suspended users cannot publish products.', 'change-request');
    const c3 = await repo.comment(reviewer, d, { object: 'scenario-publish-product' }, 'Keep this one.');
    expect(c2).toMatchObject({ kind: 'change-request', target: d, anchor: { process: 'process-publish-product', element: 'checkOwner' }, author: reviewer.name });
    expect(c1.revision).toBe((await repo.target(d)).hash);
    expect((await repo.comments(d)).map((c) => c.id)).toEqual([c1.id, c2.id, c3.id]);
    await refused(repo.comment(reviewer, d, { object: 'rule-nope' }, 'x'), 'E-INPUT');
    await refused(repo.comment(reviewer, d, { process: 'process-publish-product', element: 'Nope' }, 'x'), 'E-INPUT');
    await refused(repo.comment(reviewer, d, { element: 'checkOwner' }, 'x'), 'E-INPUT');
    await refused(repo.comment(reviewer, d, { object: '../../etc/passwd' }, 'x'), 'E-INPUT');
    await refused(repo.comment(reviewer, d, {}, '   '), 'E-INPUT');
    await refused(repo.comment(reviewer, d, {}, 'x'.repeat(10_001)), 'E-INPUT');
    await refused(repo.comment(reviewer, d, {}, 'x', 'shout' as 'comment'), 'E-INPUT');
  });
});

describe('restore and merge', () => {
  it('restores a previous version byte for byte; refuses to drop unapproved work unless forced', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    const h1 = await approveMvp(repo);
    const d = (await repo.createDraft(editor)).ref;
    applyStep('step-1', join(dir, 'versions/drafts', d));
    applyStep('step-2', join(dir, 'versions/drafts', d));
    await repo.setStatus(editor, d, 'under-review');
    const h2 = (await repo.target(d)).hash;
    await repo.approve(reviewer, d, h2);
    const merged = await repo.merge(editor, 'v2');
    expect(merged).toMatchObject({ merged: true, fastForward: true, main: { status: 'approved', matches: 'v2', base: 'v2' } });
    expect(merged.taken).toEqual(['catalog:process-binding-publish-product', 'catalog:rule-seller-not-suspended', 'catalog:rule-user-can-sell', 'catalog:rule-user-suspended', 'catalog:scenario-create-product-suspended', 'catalog:scenario-publish-suspended-rejected']);
    expect((await repo.target('main')).hash).toBe(h2);
    // The non-model files of the folder are untouched.
    expect(existsSync(join(dir, 'golden/scenario-create-product.json'))).toBe(true);

    const restored = await repo.restore(owner, 'v1');
    expect(restored).toMatchObject({ status: 'approved', matches: 'v1', base: 'v1', hash: h1 });
    expect(snapshotBytes(join(dir, 'catalog'))).toEqual(snapshotBytes(join(SHOP, 'catalog')));
    expect(existsSync(join(dir, 'catalog/rule/rule-user-suspended.json'))).toBe(false);

    // Unapproved work in main.
    writeFileSync(join(dir, 'catalog/rule/rule-user-active.json'), readFileSync(join(dir, 'catalog/rule/rule-user-active.json'), 'utf8').replace('closed', 'closed or deleted'));
    expect((await repo.status('main')).matches).toBeNull();
    await refused(repo.restore(owner, 'v2'), 'E-DIRTY');
    expect((await repo.restore(owner, 'v2', { force: true })).hash).toBe(h2);
    await refused(repo.restore(owner, 'v9'), 'E-NOT-FOUND');
    await refused(repo.restore(owner, '../v1'), 'E-INPUT');
  });

  it('merging two drafts of v1 into main: different objects combine; the same object changed in both is a conflict', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const a = (await repo.createDraft(editor, { title: 'A' })).ref;
    const b = (await repo.createDraft(editor, { title: 'B' })).ref;
    const rule = (n: string): string => readFileSync(join(SHOP, `catalog/rule/${n}.json`), 'utf8');
    await repo.writeDraftFile(editor, a, 'catalog/rule/rule-user-active.json', rule('rule-user-active').replace('not pending', 'neither pending'));
    await repo.writeDraftFile(editor, b, 'catalog/rule/rule-user-authorized.json', rule('rule-user-authorized').replace('Only sellers', 'Only real sellers'));
    for (const d of [a, b]) {
      await repo.setStatus(editor, d, 'under-review');
      await repo.approve(reviewer, d, (await repo.target(d)).hash);
    }
    await repo.merge(editor, 'v2');
    const r = await repo.merge(editor, 'v3');
    expect(r.fastForward).toBe(false);
    expect(r.taken).toEqual(['catalog:rule-user-authorized']);
    expect(r.main).toMatchObject({ status: 'draft', matches: null, base: 'v3' });
    expect(readFileSync(join(dir, 'catalog/rule/rule-user-active.json'), 'utf8')).toContain('neither pending');
    expect(readFileSync(join(dir, 'catalog/rule/rule-user-authorized.json'), 'utf8')).toContain('Only real sellers');

    // A third draft of v1 changes the same rule as draft A did.
    const c = (await repo.createDraft(editor, { title: 'C', from: 'v1' })).ref;
    await repo.writeDraftFile(editor, c, 'catalog/rule/rule-user-active.json', rule('rule-user-active').replace('not pending', 'never pending'));
    await repo.setStatus(editor, c, 'under-review');
    await repo.approve(reviewer, c, (await repo.target(c)).hash);
    const mainBefore = (await repo.target('main')).hash;
    const e = await refused(repo.merge(editor, 'v4'), 'E-CONFLICT');
    expect((e.details as { conflicts: { id: string; ours: string; theirs: string }[] }).conflicts).toMatchObject([{ id: 'rule-user-active', ours: 'modified', theirs: 'modified' }]);
    expect((await repo.target('main')).hash).toBe(mainBefore);
    // Settled explicitly.
    const ok = await repo.merge(editor, 'v4', { 'rule-user-active': 'theirs' });
    expect(ok.resolved).toEqual(['catalog:rule-user-active']);
    expect(readFileSync(join(dir, 'catalog/rule/rule-user-active.json'), 'utf8')).toContain('never pending');
    await refused(repo.merge(editor, 'v4', { x: 'mine' as 'ours' }), 'E-INPUT');
  });
});

describe('hostile input', () => {
  it('draft file paths outside the model are refused, and nothing is written outside the draft', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const d = (await repo.createDraft(editor)).ref;
    for (const path of ['../lila-project.json', '../../evil.json', '/etc/passwd', 'catalog/rule/../../../versions/main.json', 'versions/approved/v1/lila-project.json', 'catalog/rule/x.json/../../y.json', 'golden/x.json', 'catalog\\rule\\x.json', 'processes/a/../../b.bpmn', 'catalog/rule/a.json\0.txt']) {
      await refused(repo.writeDraftFile(editor, d, path, '{}'), 'E-INPUT');
    }
    await refused(repo.writeDraftFile(editor, d, 'catalog/rule/rule-user-active.json', '{ not json'), 'E-INPUT');
    await refused(repo.writeDraftFile(editor, d, 'catalog/rule/rule-user-active.json', 'x'.repeat(2 * 1024 * 1024 + 1)), 'E-INPUT');
    expect(existsSync(join(dir, '..', 'evil.json'))).toBe(false);
  });

  it('hostile refs are refused before they reach the file system', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    for (const ref of ['../../etc', 'draft-../../x', 'draft-A', 'v0', 'v1/../v2', '', 'draft-' + 'a'.repeat(80)]) {
      const e = await refused(repo.target(ref), ref.startsWith('draft-') && ref.length < 70 && /^[a-z0-9-]+$/.test(ref) ? 'E-NOT-FOUND' : 'E-INPUT');
      expect(e.message.length).toBeLessThan(200);
    }
    await refused(repo.target('draft-zzzzzzzzzzzz'), 'E-NOT-FOUND');
    await refused(repo.target('v7'), 'E-NOT-FOUND');
    await refused(Repository.open(join(dir, 'catalog')), 'E-NOT-FOUND');
  });

  it('a broken draft (bad JSON written behind the tool) is reported by validation, never approved', async () => {
    const dir = copyProject();
    const repo = await openRepo(dir);
    await approveMvp(repo);
    const d = (await repo.createDraft(editor)).ref;
    writeFileSync(join(dir, 'versions/drafts', d, 'catalog/rule/rule-user-active.json'), '{ broken');
    const impact = await repo.impact(d);
    expect(impact.problems.some((p) => p.kind === 'load' && p.new)).toBe(true);
    await repo.setStatus(editor, d, 'under-review');
    await refused(repo.approve(reviewer, d, (await repo.target(d)).hash), 'E-VALIDATION');
  });
});
