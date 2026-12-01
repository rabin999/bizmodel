/**
 * Test-only: real review data. A temporary copy of `examples/poc-business/shop` with v1 approved
 * and the "suspended users cannot publish products" draft, read through the real folder store,
 * and a running collaboration server with an owner, an editor and a reviewer. No mocks.
 */
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Repository, type Actor } from '@bizmodel/collab/node';
import { createBizmodelServer, UserStore } from '@bizmodel/server';

// Not `new URL(literal, import.meta.url)`: Vite rewrites that into an http URL.
export const POC = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../examples/poc-business');
const editor: Actor = { name: 'ed@example.com', role: 'editor' };
const reviewer: Actor = { name: 'rita@example.com', role: 'reviewer' };

export interface Fixture {
  readonly dir: string;
  readonly repo: Repository;
  readonly draft: string;
  cleanup(): void;
}

let tick = Date.UTC(2026, 11, 1, 9, 0, 0);
const now = (): string => new Date((tick += 1000)).toISOString();

/** v1 approved from the shop; a draft with step 1 of the change (so validation has one error). */
export async function reviewFixture(): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), 'bizmodel-review-ui-'));
  const dir = join(root, 'shop');
  cpSync(join(POC, 'shop'), dir, { recursive: true });
  const repo = await Repository.open(dir, { now });
  await repo.setStatus(editor, 'main', 'under-review');
  await repo.approve(reviewer, 'main', (await repo.target('main')).hash, 'MVP accepted');
  const draft = (await repo.createDraft(editor, { title: 'Suspended users cannot publish products' })).ref;
  cpSync(join(POC, 'changes/suspended-cannot-publish/step-1'), join(dir, 'versions/drafts', draft), { recursive: true });
  return { dir, repo, draft, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

export const PASSWORD = 'correct horse battery';

export interface ServerFixture {
  readonly baseUrl: string;
  /** A `fetch` that sends the session cookie of `email` (Node's fetch keeps no cookies). */
  fetchAs(email: string): Promise<typeof fetch>;
  close(): Promise<void>;
}

/** A real server whose project `shop` is the fixture's folder. */
export async function serverFixture(projectDir: string): Promise<ServerFixture> {
  const data = mkdtempSync(join(tmpdir(), 'bizmodel-review-srv-'));
  const users = new UserStore(data);
  await users.add({ email: 'olga@example.com', name: 'Olga', role: 'owner', password: PASSWORD });
  await users.add({ email: 'ed@example.com', name: 'Ed', role: 'editor', password: PASSWORD });
  await users.add({ email: 'rita@example.com', name: 'Rita', role: 'reviewer', password: PASSWORD });
  cpSync(projectDir, join(data, 'projects', 'shop'), { recursive: true });
  const srv = await createBizmodelServer({ dataDir: data, now });
  await new Promise<void>((r) => srv.server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    async fetchAs(email) {
      const r = await fetch(`${baseUrl}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
      const cookie = r.headers.get('set-cookie')!.split(';')[0]!;
      return ((url: string, init: RequestInit = {}) => fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } })) as typeof fetch;
    },
    close: () =>
      new Promise<void>((r) => {
        srv.server.close(() => {
          rmSync(data, { recursive: true, force: true });
          r();
        });
      }),
  };
}
