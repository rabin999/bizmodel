// The collaboration server: sessions, roles, the approval flow over HTTP, immutability, and
// hostile input (path traversal, hostile project names, malformed JSON, oversized bodies).
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBizmodelServer, hashPassword, Sessions, UserStore, verifyPassword, type BizmodelServer } from '../src/index.js';

// Validation runs the bounded exploration (about 1 s per run alone); the full suite runs many files at once.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SHOP = fileURLToPath(new URL('../../../examples/poc-business/shop/', import.meta.url));
const CHANGE = fileURLToPath(new URL('../../../examples/poc-business/changes/suspended-cannot-publish/', import.meta.url));
const PASSWORD = 'correct horse battery';

let data: string;
let srv: BizmodelServer;
let base: string;

function readTree(dir: string, filter: (p: string) => boolean = () => true): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else {
        const rel = relative(dir, full).split(sep).join('/');
        if (filter(rel)) out[rel] = readFileSync(full, 'utf8');
      }
    }
  };
  walk(dir);
  return out;
}

interface Res {
  status: number;
  body: Record<string, unknown>;
  cookie: string | null;
}

async function call(method: string, path: string, options: { cookie?: string; body?: unknown; raw?: string; type?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  if (options.cookie !== undefined) headers['cookie'] = options.cookie;
  let body: string | undefined;
  if (options.raw !== undefined || options.body !== undefined) {
    headers['content-type'] = options.type ?? 'application/json';
    body = options.raw ?? JSON.stringify(options.body);
  }
  const r = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body }) });
  const set = r.headers.get('set-cookie');
  return { status: r.status, body: (await r.json()) as Record<string, unknown>, cookie: set === null ? null : set.split(';')[0]! };
}

async function login(email: string): Promise<string> {
  const r = await call('POST', '/api/login', { body: { email, password: PASSWORD } });
  expect(r.status).toBe(200);
  return r.cookie!;
}

let ownerC: string;
let editorC: string;
let reviewerC: string;

beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'bizmodel-server-'));
  const users = new UserStore(data);
  await users.add({ email: 'olga@example.com', name: 'Olga', role: 'owner', password: PASSWORD });
  srv = await createBizmodelServer({ dataDir: data });
  await new Promise<void>((r) => srv.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  ownerC = await login('olga@example.com');
  for (const [email, role] of [['ed@example.com', 'editor'], ['rita@example.com', 'reviewer']]) {
    const r = await call('POST', '/api/users', { cookie: ownerC, body: { email, name: email, role, password: PASSWORD } });
    expect(r.status).toBe(201);
    expect(r.body['user']).not.toHaveProperty('password');
  }
  editorC = await login('ed@example.com');
  reviewerC = await login('rita@example.com');
  const files = readTree(SHOP, (p) => p === 'lila-project.json' || p.startsWith('processes/') || p.startsWith('catalog/'));
  const created = await call('POST', '/api/projects', { cookie: ownerC, body: { name: 'shop', files } });
  expect(created.status).toBe(201);
});

afterAll(async () => {
  await new Promise<void>((r) => srv.server.close(() => r()));
  rmSync(data, { recursive: true, force: true });
});

describe('passwords and sessions', () => {
  it('scrypt hashes verify, and a wrong password does not', async () => {
    const h = await hashPassword('secret password');
    expect(h).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(await verifyPassword('secret password', h)).toBe(true);
    expect(await verifyPassword('secret passwore', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
    const stored = readFileSync(join(data, 'users.json'), 'utf8');
    expect(stored).not.toContain(PASSWORD);
  });

  it('signed cookies: forged, tampered, expired and revoked sessions are refused', () => {
    let now = 1_000;
    const s = new Sessions(Buffer.alloc(32, 7), () => now);
    const c = s.issue('user-1');
    expect(s.verify(c)).toBe('user-1');
    const [payload, sig] = c.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ u: 'user-owner', e: now + 1e9, n: 'x' })).toString('base64url');
    expect(s.verify(`${forged}.${sig}`)).toBeUndefined();
    expect(s.verify(`${payload}.${sig.slice(0, -2)}AA`)).toBeUndefined();
    expect(new Sessions(Buffer.alloc(32, 8), () => now).verify(c)).toBeUndefined();
    expect(s.verify('nodot')).toBeUndefined();
    now += 13 * 60 * 60 * 1000;
    expect(s.verify(c)).toBeUndefined();
    now = 1_000;
    s.revoke(c);
    expect(s.verify(c)).toBeUndefined();
  });

  it('no session → 401 on every protected endpoint; a bad login → 401; logout ends the session', async () => {
    for (const [m, p] of [['GET', '/api/me'], ['GET', '/api/projects'], ['GET', '/api/projects/shop/versions'], ['POST', '/api/projects/shop/drafts'], ['PUT', '/api/projects/shop/targets/main/files'], ['POST', '/api/users']] as const) {
      const r = await call(m, p, m === 'GET' ? {} : { body: {} });
      expect(r.status, `${m} ${p}`).toBe(401);
      expect(r.body['error']).toBe('E-AUTH');
    }
    expect((await call('GET', '/api/me', { cookie: 'bm_session=abc.def' })).status).toBe(401);
    expect((await call('POST', '/api/login', { body: { email: 'olga@example.com', password: 'wrong password!' } })).status).toBe(401);
    expect((await call('POST', '/api/login', { body: { email: 'nobody@example.com', password: PASSWORD } })).status).toBe(401);
    const c = await login('ed@example.com');
    expect((await call('GET', '/api/me', { cookie: c })).body['user']).toMatchObject({ email: 'ed@example.com', role: 'editor' });
    expect((await call('POST', '/api/logout', { cookie: c })).status).toBe(200);
    expect((await call('GET', '/api/me', { cookie: c })).status).toBe(401);
  });

  it('repeated failed logins for one email are throttled', async () => {
    await call('POST', '/api/users', { cookie: ownerC, body: { email: 'temp@example.com', name: 'Temp', role: 'reviewer', password: PASSWORD } });
    for (let i = 0; i < 5; i++) expect((await call('POST', '/api/login', { body: { email: 'temp@example.com', password: 'nope nope nope' } })).status).toBe(401);
    expect((await call('POST', '/api/login', { body: { email: 'temp@example.com', password: PASSWORD } })).status).toBe(429);
  });

  it('only the owner manages users; roles are checked', async () => {
    expect((await call('POST', '/api/users', { cookie: editorC, body: { email: 'x@example.com', name: 'x', role: 'owner', password: PASSWORD } })).status).toBe(403);
    expect((await call('GET', '/api/users', { cookie: reviewerC })).status).toBe(403);
    expect((await call('POST', '/api/users', { cookie: ownerC, body: { email: 'y@example.com', name: 'y', role: 'admin', password: PASSWORD } })).status).toBe(400);
    expect((await call('POST', '/api/users', { cookie: ownerC, body: { email: 'z@example.com', name: 'z', role: 'editor', password: 'short' } })).status).toBe(400);
    expect((await call('POST', '/api/users', { cookie: ownerC, body: { email: 'ed@example.com', name: 'dup', role: 'editor', password: PASSWORD } })).status).toBe(400);
    expect((await call('POST', '/api/projects', { cookie: editorC, body: { name: 'other', files: {} } })).status).toBe(403);
  });
});

describe('the approval flow over HTTP', () => {
  it('MVP → draft → change → impact → regression → refused → requested changes → approved → merge; nobody changes v1', { timeout: 60_000 }, async () => {
    const P = '/api/projects/shop';
    // The reviewer cannot submit; the editor submits; the editor cannot approve; the reviewer approves v1.
    expect((await call('POST', `${P}/targets/main/status`, { cookie: reviewerC, body: { status: 'under-review' } })).status).toBe(403);
    expect((await call('POST', `${P}/targets/main/status`, { cookie: editorC, body: { status: 'under-review' } })).status).toBe(200);
    const main = (await call('GET', `${P}/targets/main`, { cookie: reviewerC })).body as { state: { hash: string; status: string } };
    expect(main.state.status).toBe('under-review');
    const editorApprove = await call('POST', `${P}/targets/main/approve`, { cookie: editorC, body: { hash: main.state.hash } });
    expect(editorApprove.status).toBe(403);
    // Validation gap 6: "an editor", not "a editor".
    expect(JSON.stringify(editorApprove.body)).toContain('an editor may not approve');
    const v1 = await call('POST', `${P}/targets/main/approve`, { cookie: reviewerC, body: { hash: main.state.hash, feedback: 'MVP accepted' } });
    expect(v1.status).toBe(201);
    expect(v1.body).toMatchObject({ version: { version: 'v1', hash: main.state.hash, approvedBy: 'rita@example.com' }, approval: { role: 'reviewer', validation: { errors: 0 } } });
    const v1Files = (await call('GET', `${P}/targets/v1/files`, { cookie: reviewerC })).body as { hash: string; files: Record<string, string> };
    expect(v1Files.hash).toBe(main.state.hash);

    // Draft; the reviewer cannot create or edit drafts.
    expect((await call('POST', `${P}/drafts`, { cookie: reviewerC, body: {} })).status).toBe(403);
    const draft = await call('POST', `${P}/drafts`, { cookie: editorC, body: { title: 'Suspended users cannot publish products' } });
    expect(draft.status).toBe(201);
    const d = draft.body['ref'] as string;
    const step1 = readTree(join(CHANGE, 'step-1'));
    expect((await call('PUT', `${P}/targets/${d}/files`, { cookie: reviewerC, body: { path: Object.keys(step1)[0], text: '{}' } })).status).toBe(403);
    for (const [path, text] of Object.entries(step1)) {
      expect((await call('PUT', `${P}/targets/${d}/files`, { cookie: editorC, body: { path, text } })).status).toBe(200);
    }
    // Comments by stable id, with author and time.
    const cm = await call('POST', `${P}/targets/${d}/comments`, { cookie: reviewerC, body: { anchor: { process: 'process-publish-product', element: 'checkOwner' }, text: 'Suspended users cannot publish products.', kind: 'change-request' } });
    expect(cm.status).toBe(201);
    expect(cm.body).toMatchObject({ author: 'rita@example.com', kind: 'change-request' });
    expect((await call('POST', `${P}/targets/${d}/comments`, { cookie: reviewerC, body: { anchor: { object: 'rule-missing' }, text: 'x' } })).status).toBe(400);

    // Impact and regression mirror the CLI.
    const impact = (await call('GET', `${P}/impact?target=${d}`, { cookie: reviewerC })).body as { against: string; modules: { id: string; processes: string[] }[] };
    expect(impact.against).toBe('v1');
    expect(impact.modules.find((m) => m.id === 'module-inventory')!.processes).toEqual(['process-create-stock', 'process-release-stock', 'process-reserve-stock']);
    const reg = (await call('GET', `${P}/regress?target=${d}`, { cookie: reviewerC })).body as { summary: { regressions: number; changed: number } };
    expect(reg.summary).toMatchObject({ regressions: 1, changed: 1 });
    const diff = (await call('GET', `${P}/diff?from=v1&to=${d}`, { cookie: reviewerC })).body as { summary: object };
    expect(diff.summary).toEqual({ added: 3, removed: 0, modified: 2, renamed: 0 });

    // Under review: refused while validation has errors.
    await call('POST', `${P}/targets/${d}/status`, { cookie: editorC, body: { status: 'under-review' } });
    expect((await call('PUT', `${P}/targets/${d}/files`, { cookie: editorC, body: { path: 'catalog/rule/rule-user-active.json', text: '{}' } })).status).toBe(409);
    const st = (await call('GET', `${P}/targets/${d}`, { cookie: reviewerC })).body as { state: { hash: string } };
    const refused = await call('POST', `${P}/targets/${d}/approve`, { cookie: reviewerC, body: { hash: st.state.hash } });
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ error: 'E-VALIDATION', details: { validation: { errors: 1 } } });
    expect((await call('POST', `${P}/targets/${d}/approve`, { cookie: reviewerC, body: { hash: 'f'.repeat(64) } })).status).toBe(409);
    expect((await call('POST', `${P}/targets/${d}/request-changes`, { cookie: reviewerC, body: { hash: st.state.hash, feedback: 'update the suspended-user scenario' } })).status).toBe(201);

    // Fixed and approved as v2.
    for (const [path, text] of Object.entries(readTree(join(CHANGE, 'step-2')))) {
      expect((await call('PUT', `${P}/targets/${d}/files`, { cookie: editorC, body: { path, text } })).status).toBe(200);
    }
    await call('POST', `${P}/targets/${d}/status`, { cookie: editorC, body: { status: 'under-review' } });
    const st2 = (await call('GET', `${P}/targets/${d}`, { cookie: reviewerC })).body as { state: { hash: string } };
    const v2 = await call('POST', `${P}/targets/${d}/approve`, { cookie: reviewerC, body: { hash: st2.state.hash, feedback: 'ok' } });
    expect(v2.status).toBe(201);
    expect(v2.body).toMatchObject({ version: { version: 'v2', parent: 'v1' } });

    // Nobody can change an approved version or the closed draft — owner and editor get 409, the reviewer 403.
    for (const [cookie, status] of [[ownerC, 409], [editorC, 409], [reviewerC, 403]] as const) {
      for (const ref of ['v1', 'v2', 'latest', d, 'main']) {
        const r = await call('PUT', `${P}/targets/${ref}/files`, { cookie, body: { path: 'catalog/rule/rule-user-active.json', text: '{}' } });
        expect(r.status, `${ref} by ${status}`).toBe(status);
      }
    }
    expect((await call('POST', `${P}/targets/v1/approve`, { cookie: ownerC, body: { hash: v1Files.hash } })).status).toBe(409);
    expect(((await call('GET', `${P}/targets/v1/files`, { cookie: reviewerC })).body as { hash: string }).hash).toBe(v1Files.hash);

    // Merge (editor) and history.
    expect((await call('POST', `${P}/merge`, { cookie: reviewerC, body: { version: 'v2' } })).status).toBe(403);
    const merged = await call('POST', `${P}/merge`, { cookie: editorC, body: { version: 'v2' } });
    expect(merged.body).toMatchObject({ merged: true, fastForward: true, main: { matches: 'v2' } });
    const approvals = (await call('GET', `${P}/approvals`, { cookie: reviewerC })).body as { approvals: { decision: string; approver: string; hash: string; validation: { reportHash: string } }[] };
    expect(approvals.approvals.map((a) => a.decision)).toEqual(['approved', 'changes-requested', 'approved']);
    expect(approvals.approvals.every((a) => /^[0-9a-f]{64}$/.test(a.hash) && /^[0-9a-f]{64}$/.test(a.validation.reportHash))).toBe(true);
    const versions = (await call('GET', `${P}/versions`, { cookie: reviewerC })).body as { versions: { version: string; intact: boolean }[] };
    expect(versions.versions.map((v) => [v.version, v.intact])).toEqual([['v1', true], ['v2', true]]);
    // Restore v1 (main is identical to v2, nothing is lost).
    const restored = await call('POST', `${P}/restore`, { cookie: editorC, body: { version: 'v1' } });
    expect(restored.body).toMatchObject({ matches: 'v1', hash: v1Files.hash });
  });
});

describe('hostile input', () => {
  it('malformed JSON, wrong content type, non-object bodies and oversized bodies are refused', async () => {
    const P = '/api/projects/shop';
    expect((await call('POST', `${P}/drafts`, { cookie: editorC, raw: '{"title": ' })).body).toMatchObject({ error: 'E-JSON' });
    expect((await call('POST', `${P}/drafts`, { cookie: editorC, raw: '[1,2]' })).status).toBe(400);
    expect((await call('POST', `${P}/drafts`, { cookie: editorC, raw: 'null' })).status).toBe(400);
    expect((await call('POST', `${P}/drafts`, { cookie: editorC, raw: 'title=x', type: 'application/x-www-form-urlencoded' })).status).toBe(415);
    expect((await call('POST', '/api/login', { raw: '{{{' })).status).toBe(400);
    expect((await call('POST', `${P}/drafts`, { cookie: editorC, body: { title: 42 } })).status).toBe(400);
    const big = await call('POST', `${P}/drafts`, { cookie: editorC, raw: JSON.stringify({ title: 'x'.repeat(9 * 1024 * 1024) }) });
    expect(big.status).toBe(413);
    expect((await call('GET', '/api/nothing', { cookie: editorC })).status).toBe(404);
    expect((await call('DELETE', '/api/projects', { cookie: editorC })).status).toBe(405);
  });

  it('hostile project names and refs never reach the file system', async () => {
    for (const name of ['..', '%2e%2e', '..%2f..%2fetc', 'Shop', 'a%00b', '%2Ftmp']) {
      const r = await call('GET', `/api/projects/${name}/versions`, { cookie: reviewerC });
      expect([400, 404], name).toContain(r.status);
    }
    expect((await call('GET', '/api/projects/nope/versions', { cookie: reviewerC })).status).toBe(404);
    for (const ref of ['..%2F..%2Fsecret.key', 'draft-..', '%2e%2e', 'v0']) {
      const r = await call('GET', `/api/projects/shop/targets/${ref}/files`, { cookie: reviewerC });
      expect([400, 404], ref).toContain(r.status);
      expect(JSON.stringify(r.body)).not.toMatch(/[0-9a-f]{64}\n/);
    }
    for (const name of ['../escape', 'UPPER', '', 'a'.repeat(65)]) {
      expect((await call('POST', '/api/projects', { cookie: ownerC, body: { name, files: { 'lila-project.json': '{}' } } })).status).toBe(400);
    }
    expect((await call('POST', '/api/projects', { cookie: ownerC, body: { name: 'evil', files: { '../../secret.key': 'x', 'lila-project.json': '{}' } } })).status).toBe(400);
    expect((await call('POST', '/api/projects', { cookie: ownerC, body: { name: 'shop', files: { 'lila-project.json': '{}' } } })).status).toBe(409);
  });

  it('draft writes outside the model are refused', async () => {
    const P = '/api/projects/shop';
    const d = (await call('POST', `${P}/drafts`, { cookie: editorC, body: {} })).body['ref'] as string;
    for (const path of ['../../../secret.key', '/etc/passwd', 'versions/main.json', 'catalog/rule/../../users.json', 'catalog/rule/a.json\u0000']) {
      const r = await call('PUT', `${P}/targets/${d}/files`, { cookie: editorC, body: { path, text: '{}' } });
      expect(r.status, path).toBe(400);
    }
    expect((await call('PUT', `${P}/targets/${d}/files`, { cookie: editorC, body: { path: 'catalog/rule/rule-user-active.json', text: '{ bad' } })).status).toBe(400);
    expect((await call('DELETE', `${P}/targets/${d}/files`, { cookie: editorC, body: { path: 'catalog/rule/nope.json' } })).status).toBe(404);
    expect(readFileSync(join(data, 'secret.key'), 'utf8')).toMatch(/^[0-9a-f]{64}\n$/);
  });
});
