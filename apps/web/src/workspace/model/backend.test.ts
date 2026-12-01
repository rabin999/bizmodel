// @vitest-environment jsdom
// Local single-user mode: the collab repository over the open project's files, the agent
// workspace per revision, and a save round trip that keeps the version history.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { readProjectFiles } from '@bizmodel/exec/node';
import { runCommand, type Files } from '@bizmodel/agent';
import { encodeProject, readLila } from '../../project';
import { POC } from '../review/testing';
import { LocalBackend, openTarget, splitProjectFiles } from './backend';
import { docFromFiles, projectFilesOf } from './files';

vi.setConfig({ testTimeout: 60_000 });

let shop: Files;
beforeAll(async () => { shop = await readProjectFiles(join(POC, 'shop')); });

describe('LocalBackend', () => {
  it('a project without versions is a working model; approving v1 makes the main model read-only', async () => {
    const b = new LocalBackend('shop', shop);
    const changed = vi.fn();
    b.onChange(changed);
    let { ws, list } = await openTarget(b, 'main');
    expect(list.versions).toEqual([]);
    expect(ws.kind).toBe('working');
    expect(b.canWriteMain).toBe(true);
    await runCommand(ws, 'upsert_rule', { id: 'rule-stock-never-negative', rationale: 'Never sell what is not there.' });
    expect(changed).toHaveBeenCalled();
    expect((await b.files('main'))['catalog/rule/rule-stock-never-negative.json']).toContain('Never sell');

    await b.review.setStatus('main', 'under-review');
    const target = await b.review.target('main');
    await b.review.approve('main', target.state.hash!, 'MVP');
    ({ ws, list } = await openTarget(b, 'main'));
    expect(list.versions.map((v) => v.version)).toEqual(['v1']);
    expect(ws.kind).toBe('readonly');
    expect(b.canWriteMain).toBe(false);
    await expect(runCommand(ws, 'upsert_rule', { id: 'rule-stock-never-negative', rationale: 'x' })).rejects.toMatchObject({ code: 'E-IMMUTABLE' });
    await expect(b.store.write('main', [{ path: 'lila-project.json', text: '{}' }])).rejects.toMatchObject({ code: 'E-IMMUTABLE' });
    await expect(b.store.write('v1', [{ path: 'lila-project.json', text: '{}' }])).rejects.toMatchObject({ code: 'E-IMMUTABLE' });
  });

  it('a draft stages, explains and applies; approval with errors is refused with the validation summary', async () => {
    const b = new LocalBackend('shop', shop);
    await b.review.setStatus('main', 'under-review');
    await b.review.approve('main', (await b.review.target('main')).state.hash!, '');
    const { ws } = await openTarget(b, 'main');
    await ws.createDraft('Broken');
    expect(ws.kind).toBe('draft');
    // A rule other objects use, removed: validation reports the broken references as errors.
    await runCommand(ws, 'remove_object', { id: 'rule-user-can-sell' });
    expect(ws.status().staged).toBe(1);
    const e = await ws.explain();
    expect(e.against).toBe('v1');
    await ws.apply(async () => true);
    await b.review.setStatus(ws.ref, 'under-review');
    const hash = (await b.review.target(ws.ref)).state.hash!;
    const validation = await b.review.validation(ws.ref);
    expect(validation.summary.errors).toBeGreaterThan(0);
    const refused = await b.review.approve(ws.ref, hash, '').catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'E-VALIDATION', status: 422 });
    expect((refused as { details: { validation: { errors: number } } }).details.validation.errors).toBe(validation.summary.errors);
    expect((await b.review.versions()).versions).toHaveLength(1);
    await expect(b.review.approve(ws.ref, '0'.repeat(64), '')).rejects.toMatchObject({ code: 'E-HASH-MISMATCH' });
  });

  it('saving keeps the history: the project file carries versions/, and reopening shows the same versions', async () => {
    const b = new LocalBackend('shop', shop);
    await b.review.setStatus('main', 'under-review');
    await b.review.approve('main', (await b.review.target('main')).state.hash!, 'MVP');
    const all = b.snapshot();
    expect(Object.keys(splitProjectFiles(all).versions).some((p) => p.startsWith('versions/approved/v1/'))).toBe(true);
    const doc = docFromFiles(all, null);
    const reopened = readLila(encodeProject(doc));
    const again = new LocalBackend('again', projectFilesOf(reopened));
    const list = await again.review.versions();
    expect(list.versions.map((v) => [v.version, v.intact])).toEqual([['v1', true]]);
    expect(list.main.matches).toBe('v1');
  });
});
