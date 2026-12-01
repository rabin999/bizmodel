/**
 * The optional collaboration server: a JSON API over `@bizmodel/collab`'s folder store. Every
 * operation is the same `Repository` method the CLI calls; this file only adds authentication,
 * the role check (`can`), input decoding and HTTP status codes (ADR-0006).
 *
 * Data folder: `secret.key`, `users.json`, `projects/<name>/` (each a project folder with its
 * own `versions/`).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { can, isModelPath, type Permission, type ReviewStatus } from '@bizmodel/collab';
import { CollabError, Repository, replaceModelFiles, type Actor } from '@bizmodel/collab/node';
import { ID_PATTERN } from '@bizmodel/model';
import { COOKIE, dummyVerify, loadSecret, publicUser, readCookie, Sessions, SESSION_MS, UserStore, validEmail, verifyPassword, type User } from './auth.js';

export interface ServerOptions {
  readonly dataDir: string;
  /** Mark the cookie `Secure` (serve behind HTTPS). */
  readonly secureCookie?: boolean;
  /** Largest request body in bytes (default 8 MB). */
  readonly maxBody?: number;
  readonly now?: () => string;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

interface Ctx {
  req: IncomingMessage;
  url: URL;
  params: Record<string, string>;
  user: User | undefined;
  body: () => Promise<Record<string, unknown>>;
}

type Handler = (ctx: Ctx) => Promise<{ status?: number; body: unknown; headers?: Record<string, string> }>;

interface Route {
  method: string;
  pattern: RegExp;
  names: string[];
  permission: Permission | 'public' | 'session';
  handler: Handler;
}

const FAIL_LIMIT = 5;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

function str(body: Record<string, unknown>, key: string, required = true): string | undefined {
  const v = body[key];
  if (v === undefined || v === null) {
    if (required) throw new HttpError(400, 'E-INPUT', `${key} is required`);
    return undefined;
  }
  if (typeof v !== 'string') throw new HttpError(400, 'E-INPUT', `${key} must be text`);
  return v;
}

export interface BizmodelServer {
  readonly server: Server;
  readonly handle: (req: IncomingMessage, res: ServerResponse) => void;
}

export async function createBizmodelServer(options: ServerOptions): Promise<BizmodelServer> {
  const dataDir = options.dataDir;
  const projectsDir = join(dataDir, 'projects');
  await mkdir(projectsDir, { recursive: true });
  const users = new UserStore(dataDir);
  const sessions = new Sessions(await loadSecret(dataDir));
  const maxBody = options.maxBody ?? 8 * 1024 * 1024;
  const failures = new Map<string, number[]>();
  const repoOptions = options.now === undefined ? {} : { now: options.now };

  const project = async (name: string): Promise<Repository> => {
    if (!ID_PATTERN.test(name)) throw new HttpError(400, 'E-INPUT', 'a project name is lowercase letters, digits and dashes');
    try {
      return await Repository.open(join(projectsDir, name), repoOptions);
    } catch (e) {
      if (e instanceof CollabError && e.code === 'E-NOT-FOUND') throw new HttpError(404, 'E-NOT-FOUND', `no project ${name}`);
      throw e;
    }
  };
  const actor = (ctx: Ctx): Actor => ({ name: ctx.user!.email, role: ctx.user!.role });
  const cookie = (value: string, maxAge: number): string =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${options.secureCookie === true ? '; Secure' : ''}`;

  const routes: Route[] = [];
  const route = (method: string, path: string, permission: Route['permission'], handler: Handler): void => {
    const names: string[] = [];
    const pattern = new RegExp(`^${path.replace(/:([a-z]+)/g, (_m, n: string) => {
      names.push(n);
      return '([^/]+)';
    })}$`);
    routes.push({ method, pattern, names, permission, handler });
  };

  /* ---------------------------------------------------------------- session */

  route('POST', '/api/login', 'public', async (ctx) => {
    const b = await ctx.body();
    const email = str(b, 'email')!.trim().toLowerCase();
    const password = str(b, 'password')!;
    const now = Date.now();
    const recent = (failures.get(email) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
    if (recent.length >= FAIL_LIMIT) throw new HttpError(429, 'E-THROTTLED', 'too many failed logins for this email; wait 15 minutes');
    const user = validEmail(email) ? await users.byEmail(email) : undefined;
    const ok = user === undefined ? (await dummyVerify(password), false) : await verifyPassword(password, user.password);
    if (!ok || user === undefined) {
      failures.set(email, [...recent, now]);
      throw new HttpError(401, 'E-LOGIN', 'wrong email or password');
    }
    failures.delete(email);
    return { body: { user: publicUser(user) }, headers: { 'Set-Cookie': cookie(sessions.issue(user.id), SESSION_MS / 1000) } };
  });
  route('POST', '/api/logout', 'public', async (ctx) => {
    sessions.revoke(readCookie(ctx.req.headers.cookie, COOKIE));
    return { body: { ok: true }, headers: { 'Set-Cookie': cookie('', 0) } };
  });
  route('GET', '/api/me', 'session', async (ctx) => ({ body: { user: publicUser(ctx.user!) } }));

  /* ------------------------------------------------------------------ users */

  route('GET', '/api/users', 'manage-users', async () => ({ body: { users: (await users.all()).map(publicUser) } }));
  route('POST', '/api/users', 'manage-users', async (ctx) => {
    const b = await ctx.body();
    try {
      const u = await users.add({ email: str(b, 'email')!, name: str(b, 'name')!, role: str(b, 'role')! as User['role'], password: str(b, 'password')! });
      return { status: 201, body: { user: u } };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, 'E-INPUT', (e as Error).message);
    }
  });

  /* --------------------------------------------------------------- projects */

  route('GET', '/api/projects', 'read', async () => {
    const names = (await readdir(projectsDir, { withFileTypes: true })).filter((d) => d.isDirectory() && ID_PATTERN.test(d.name)).map((d) => d.name).sort();
    return { body: { projects: names } };
  });
  route('POST', '/api/projects', 'create-project', async (ctx) => {
    const b = await ctx.body();
    const name = str(b, 'name')!;
    if (!ID_PATTERN.test(name)) throw new HttpError(400, 'E-INPUT', 'a project name is lowercase letters, digits and dashes (at most 64)');
    const files = b['files'];
    if (files === null || typeof files !== 'object' || Array.isArray(files)) throw new HttpError(400, 'E-INPUT', 'files must be an object of path → text');
    const out: Record<string, Uint8Array> = {};
    for (const [path, text] of Object.entries(files as Record<string, unknown>)) {
      if (!isModelPath(path)) throw new HttpError(400, 'E-INPUT', `not a model file path: ${JSON.stringify(path).slice(0, 120)}`);
      if (typeof text !== 'string') throw new HttpError(400, 'E-INPUT', `${path}: content must be text`);
      out[path] = Buffer.from(text, 'utf8');
    }
    if (out['lila-project.json'] === undefined) throw new HttpError(400, 'E-INPUT', 'a project needs lila-project.json');
    const dir = join(projectsDir, name);
    try {
      await mkdir(dir);
    } catch {
      throw new HttpError(409, 'E-EXISTS', `project ${name} exists`);
    }
    await replaceModelFiles(dir, out);
    return { status: 201, body: { project: name } };
  });

  /* -------------------------------------------------------- versions, review */

  route('GET', '/api/projects/:project/versions', 'read', async (ctx) => ({ body: await (await project(ctx.params['project']!)).listVersions() }));
  route('POST', '/api/projects/:project/drafts', 'create-draft', async (ctx) => {
    const b = await ctx.body();
    const from = str(b, 'from', false);
    const title = str(b, 'title', false);
    const d = await (await project(ctx.params['project']!)).createDraft(actor(ctx), { ...(from === undefined ? {} : { from }), ...(title === undefined ? {} : { title }) });
    return { status: 201, body: d };
  });
  route('GET', '/api/projects/:project/targets/:ref', 'read', async (ctx) => {
    const repo = await project(ctx.params['project']!);
    const ref = ctx.params['ref']!;
    return { body: { state: await repo.status(ref), comments: await repo.comments(ref), approvals: await repo.approvals(ref) } };
  });
  route('GET', '/api/projects/:project/targets/:ref/validation', 'read', async (ctx) => ({ body: await (await project(ctx.params['project']!)).validate(ctx.params['ref']!) }));
  route('GET', '/api/projects/:project/targets/:ref/files', 'read', async (ctx) => ({ body: await (await project(ctx.params['project']!)).files(ctx.params['ref']!) }));
  route('PUT', '/api/projects/:project/targets/:ref/files', 'edit-draft', async (ctx) => {
    const b = await ctx.body();
    return { body: await (await project(ctx.params['project']!)).writeDraftFile(actor(ctx), ctx.params['ref']!, str(b, 'path')!, str(b, 'text')!) };
  });
  route('DELETE', '/api/projects/:project/targets/:ref/files', 'edit-draft', async (ctx) => {
    const b = await ctx.body();
    return { body: await (await project(ctx.params['project']!)).deleteDraftFile(actor(ctx), ctx.params['ref']!, str(b, 'path')!) };
  });
  route('POST', '/api/projects/:project/targets/:ref/status', 'submit', async (ctx) => {
    const b = await ctx.body();
    const status = str(b, 'status')!;
    return { body: await (await project(ctx.params['project']!)).setStatus(actor(ctx), ctx.params['ref']!, status as ReviewStatus, str(b, 'note', false) ?? '') };
  });
  route('GET', '/api/projects/:project/targets/:ref/comments', 'read', async (ctx) => ({ body: { comments: await (await project(ctx.params['project']!)).comments(ctx.params['ref']!) } }));
  route('POST', '/api/projects/:project/targets/:ref/comments', 'comment', async (ctx) => {
    const b = await ctx.body();
    const anchor = b['anchor'] ?? {};
    if (anchor === null || typeof anchor !== 'object' || Array.isArray(anchor)) throw new HttpError(400, 'E-INPUT', 'anchor must be an object');
    const kind = str(b, 'kind', false) ?? 'comment';
    if (kind !== 'comment' && kind !== 'change-request') throw new HttpError(400, 'E-INPUT', 'kind is comment or change-request');
    const c = await (await project(ctx.params['project']!)).comment(actor(ctx), ctx.params['ref']!, anchor, str(b, 'text')!, kind);
    return { status: 201, body: c };
  });
  route('POST', '/api/projects/:project/targets/:ref/approve', 'approve', async (ctx) => {
    const b = await ctx.body();
    return { status: 201, body: await (await project(ctx.params['project']!)).approve(actor(ctx), ctx.params['ref']!, str(b, 'hash')!, str(b, 'feedback', false) ?? '') };
  });
  route('POST', '/api/projects/:project/targets/:ref/request-changes', 'request-changes', async (ctx) => {
    const b = await ctx.body();
    return { status: 201, body: await (await project(ctx.params['project']!)).requestChanges(actor(ctx), ctx.params['ref']!, str(b, 'hash')!, str(b, 'feedback')!) };
  });
  route('GET', '/api/projects/:project/approvals', 'read', async (ctx) => ({ body: { approvals: await (await project(ctx.params['project']!)).approvals() } }));

  /* ----------------------------------------------- diff, impact, regression */

  const q = (ctx: Ctx, key: string, required = true): string | undefined => {
    const v = ctx.url.searchParams.get(key);
    if (v === null || v === '') {
      if (required) throw new HttpError(400, 'E-INPUT', `query parameter ${key} is required`);
      return undefined;
    }
    return v;
  };
  route('GET', '/api/projects/:project/diff', 'read', async (ctx) => ({ body: await (await project(ctx.params['project']!)).diff(q(ctx, 'from')!, q(ctx, 'to')!) }));
  route('GET', '/api/projects/:project/impact', 'read', async (ctx) => ({ body: await (await project(ctx.params['project']!)).impact(q(ctx, 'target')!, q(ctx, 'against', false)) }));
  route('GET', '/api/projects/:project/regress', 'read', async (ctx) => {
    const against = q(ctx, 'against', false);
    return { body: await (await project(ctx.params['project']!)).regress(q(ctx, 'target')!, { ...(against === undefined ? {} : { against }), all: ctx.url.searchParams.get('all') === '1' }) };
  });

  /* -------------------------------------------------------- restore, merge */

  route('POST', '/api/projects/:project/restore', 'restore', async (ctx) => {
    const b = await ctx.body();
    const force = b['force'];
    if (force !== undefined && typeof force !== 'boolean') throw new HttpError(400, 'E-INPUT', 'force must be true or false');
    return { body: await (await project(ctx.params['project']!)).restore(actor(ctx), str(b, 'version')!, { force: force === true }) };
  });
  route('POST', '/api/projects/:project/merge', 'merge', async (ctx) => {
    const b = await ctx.body();
    const resolutions = b['resolutions'] ?? {};
    if (resolutions === null || typeof resolutions !== 'object' || Array.isArray(resolutions)) throw new HttpError(400, 'E-INPUT', 'resolutions must be an object of id → ours|theirs');
    return { body: await (await project(ctx.params['project']!)).merge(actor(ctx), str(b, 'version')!, resolutions as Record<string, 'ours' | 'theirs'>) };
  });

  /* --------------------------------------------------------------- dispatch */

  const readBody = (req: IncomingMessage): (() => Promise<Record<string, unknown>>) => {
    let cached: Promise<Record<string, unknown>> | undefined;
    return () =>
      (cached ??= new Promise((resolve, reject) => {
        const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
        if (type !== 'application/json') {
          reject(new HttpError(415, 'E-CONTENT-TYPE', 'send the request body as application/json'));
          req.resume();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let failed = false;
        req.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBody && !failed) {
            failed = true;
            reject(new HttpError(413, 'E-TOO-LARGE', `request body larger than ${maxBody} bytes`));
          }
          if (!failed) chunks.push(c);
        });
        req.on('end', () => {
          if (failed) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            reject(new HttpError(400, 'E-JSON', 'the request body is not valid JSON'));
            return;
          }
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            reject(new HttpError(400, 'E-JSON', 'the request body must be a JSON object'));
            return;
          }
          resolve(parsed as Record<string, unknown>);
        });
        req.on('error', reject);
      }));
  };

  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
    const text = JSON.stringify(body as Json);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    });
    res.end(text);
  };

  const dispatch = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      send(res, 400, { error: 'E-INPUT', message: 'bad request line' });
      return;
    }
    const method = req.method ?? 'GET';
    let matched: { route: Route; params: Record<string, string> } | undefined;
    let pathKnown = false;
    for (const r of routes) {
      const m = r.pattern.exec(url.pathname);
      if (m === null) continue;
      pathKnown = true;
      if (r.method !== method) continue;
      const params: Record<string, string> = {};
      try {
        r.names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1]!)));
      } catch {
        send(res, 400, { error: 'E-INPUT', message: 'bad path encoding' });
        return;
      }
      matched = { route: r, params };
      break;
    }
    if (matched === undefined) {
      send(res, pathKnown ? 405 : 404, { error: pathKnown ? 'E-METHOD' : 'E-NOT-FOUND', message: pathKnown ? 'method not allowed' : 'no such endpoint' });
      return;
    }
    try {
      const { route: r, params } = matched;
      let user: User | undefined;
      if (r.permission !== 'public') {
        const uid = sessions.verify(readCookie(req.headers.cookie, COOKIE));
        user = uid === undefined ? undefined : await users.byId(uid);
        if (user === undefined) throw new HttpError(401, 'E-AUTH', 'log in first');
        if (r.permission !== 'session' && !can(user.role, r.permission)) {
          throw new HttpError(403, 'E-FORBIDDEN', `${/^[aeiou]/i.test(user.role) ? 'an' : 'a'} ${user.role} may not ${r.permission.replace('-', ' ')}`);
        }
      }
      const out = await r.handler({ req, url, params, user, body: readBody(req) });
      send(res, out.status ?? 200, out.body, out.headers);
    } catch (e) {
      if (e instanceof HttpError) send(res, e.status, { error: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) });
      else if (e instanceof CollabError) send(res, e.status, { error: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) });
      else {
        process.stderr.write(`bizmodel-server: ${(e as Error).stack ?? String(e)}\n`);
        send(res, 500, { error: 'E-INTERNAL', message: 'internal error' });
      }
    }
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    void dispatch(req, res);
  };
  return { server: createServer(handle), handle };
}
