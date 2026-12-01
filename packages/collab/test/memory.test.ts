// The same repository over memory (the web app's local mode): the folder layout, approvals,
// immutability and a round trip through the saved files.
import { afterAll, describe, expect, it, vi } from 'vitest';
import { readProjectFiles } from '@bizmodel/exec/node';
import { CollabError, MemoryStorage, ModelRepository, contentHash } from '../src/index.js';
import { cleanup, clock, editor, reviewer, SHOP } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
afterAll(cleanup);

async function shopRepo(): Promise<{ storage: MemoryStorage; repo: ModelRepository }> {
  const files = await readProjectFiles(SHOP);
  const storage = new MemoryStorage('shop', files);
  return { storage, repo: new ModelRepository(storage, { now: clock() }) };
}

describe('ModelRepository over MemoryStorage', () => {
  it('approves v1, drafts, refuses writes to approved content, approves v2 and merges it', async () => {
    const { storage, repo } = await shopRepo();
    expect((await repo.listVersions()).versions).toEqual([]);
    await repo.setStatus(editor, 'main', 'under-review');
    const main = await repo.target('main');
    const { version } = await repo.approve(reviewer, 'main', main.hash, 'MVP');
    expect(version.version).toBe('v1');
    expect(version.hash).toBe(main.hash);
    expect(await contentHash(await storage.readModelFiles('versions/approved/v1'))).toBe(main.hash);

    // The snapshot cannot be written, through the repository or behind it.
    await expect(repo.writeDraftFile(editor, 'v1', 'catalog/rule/rule-x.json', '{}')).rejects.toMatchObject({ code: 'E-IMMUTABLE' });
    await expect(storage.write('versions/approved/v1/lila-project.json', 'x')).rejects.toThrow(/read-only/);

    const draft = (await repo.createDraft(editor, { title: 'Rename' })).ref;
    const manifest = JSON.parse(new TextDecoder().decode((await repo.target(draft)).files['lila-project.json']!)) as { name: string };
    await repo.writeDraftFile(editor, draft, 'lila-project.json', `${JSON.stringify({ ...manifest, name: 'Shop 2' }, null, 2)}\n`);
    const diff = await repo.diff('v1', draft);
    expect(diff.summary.modified).toBeGreaterThan(0);
    await repo.setStatus(editor, draft, 'under-review');
    const head = await repo.target(draft);
    const v2 = await repo.approve(reviewer, draft, head.hash, 'ok');
    expect(v2.version.version).toBe('v2');
    await expect(repo.target(draft)).rejects.toBeInstanceOf(CollabError);
    const merged = await repo.merge(editor, 'v2');
    expect(merged.merged).toBe(true);
    expect((await repo.target('main')).hash).toBe(head.hash);

    // Saved and loaded again (the web app keeps `versions/` with the project): the same history.
    const again = new ModelRepository(new MemoryStorage('again', storage.snapshot()), { now: clock() });
    const list = await again.listVersions();
    expect(list.versions.map((v) => [v.version, v.intact])).toEqual([['v1', true], ['v2', true]]);
    expect(list.main.matches).toBe('v2');
    expect((await again.approvals()).map((a) => a.decision)).toEqual(['approved', 'approved']);
    await expect(again.fs.write('versions/approved/v1/lila-project.json', 'x')).rejects.toThrow(/read-only/);
  });

  it('an approval with validation errors is refused with the summary', async () => {
    const { repo } = await shopRepo();
    await repo.setStatus(editor, 'main', 'under-review');
    await repo.approve(reviewer, 'main', (await repo.target('main')).hash);
    const draft = (await repo.createDraft(editor, {})).ref;
    await repo.writeDraftFile(editor, draft, 'catalog/rule/rule-broken.json', JSON.stringify({ type: 'rule', id: 'rule-broken', modelFormat: 1, revision: 1, name: 'Broken', module: 'module-nowhere', kind: 'condition', expression: 'missing_field > 1' }));
    await repo.setStatus(editor, draft, 'under-review');
    const e = await repo.approve(reviewer, draft, (await repo.target(draft)).hash).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CollabError);
    expect((e as CollabError).code).toBe('E-VALIDATION');
    expect(((e as CollabError).details as { validation: { errors: number } }).validation.errors).toBeGreaterThan(0);
  });
});
