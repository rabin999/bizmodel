/**
 * Where a business project's versions, drafts, reviews and approvals live, behind one interface:
 *
 * - `LocalBackend` (single-user mode): the `@bizmodel/collab` repository over the open project's
 *   files in memory (`MemoryStorage`). The person is the owner. Everything is saved with the
 *   project (`versions/` inside the `.lila`), in the same layout as the CLI's project folder.
 * - `ServerBackend` (team mode): the collaboration server (`packages/server`) on the same origin,
 *   with its login and roles (owner / editor / reviewer).
 *
 * Both give the shell the same three things: a `ReviewApi` (the Review pieces talk to it), the
 * files of a target, and a `DraftStore` for the agent's one command layer. Nothing here changes
 * a model by itself; approved versions refuse writes in the repository, whichever side runs it.
 */
import { CollabError, MemoryStorage, ModelRepository, asText, isModelPath, type Actor, type Role, type VersionList } from '@bizmodel/collab';
import { AgentError, AgentWorkspace, type DraftStore, type FileEdit, type Files } from '@bizmodel/agent';
import { createReviewClient, ReviewApiError, type ReviewApi } from '../review/api';

export interface ProjectUser {
  readonly name: string;
  readonly email?: string;
  readonly role: Role;
}

export interface ProjectBackend {
  readonly mode: 'local' | 'server';
  /** The project's name on the server, or the open project's name. */
  readonly project: string;
  readonly user: ProjectUser;
  readonly review: ReviewApi;
  /** The canonical files of `main`, `v<N>` or a draft. */
  files(ref: string): Promise<Files>;
  /** Where the agent's command layer writes (drafts, and the main model before any approval). */
  readonly store: DraftStore;
  /** The main model can be written directly (local mode, before the first approval). */
  readonly canWriteMain: boolean;
}

/** A collab error as the review client reports a server error, so the UI shows both the same way. */
function asApiError(e: unknown): never {
  if (e instanceof CollabError) throw new ReviewApiError(e.status, e.code, e.message, e.details);
  throw e;
}

function asAgentError(e: unknown): never {
  if (e instanceof CollabError || e instanceof ReviewApiError) {
    const code = e.code === 'E-IMMUTABLE' ? 'E-IMMUTABLE' : e.code === 'E-NOT-FOUND' ? 'E-NOT-FOUND' : e.code === 'E-INPUT' ? 'E-INPUT' : 'E-STATE';
    throw new AgentError(code, e.message);
  }
  throw e;
}

const VERSIONS = 'versions/';

/** The project's files split into the model (`main`) and its `versions/` history. */
export function splitProjectFiles(files: Files): { main: Record<string, string>; versions: Record<string, string> } {
  const main: Record<string, string> = {};
  const versions: Record<string, string> = {};
  for (const [p, t] of Object.entries(files)) {
    if (p.startsWith(VERSIONS)) versions[p] = t;
    else if (isModelPath(p)) main[p] = t;
  }
  return { main, versions };
}

/** Single-user mode: the repository over the open project's files, in memory. */
export class LocalBackend implements ProjectBackend {
  readonly mode = 'local' as const;
  readonly project: string;
  readonly user: ProjectUser;
  readonly storage: MemoryStorage;
  readonly repo: ModelRepository;
  readonly review: ReviewApi;
  readonly store: DraftStore;
  private readonly actor: Actor;
  private readonly listeners = new Set<() => void>();
  private hasVersions = false;

  /** `files`: the model and, when it has a history, its `versions/` files. */
  constructor(project: string, files: Files, options: { user?: string; now?: () => string } = {}) {
    this.project = project;
    this.user = { name: options.user ?? 'You', role: 'owner' };
    this.actor = { name: this.user.name, role: 'owner' };
    this.storage = new MemoryStorage(project, files);
    this.repo = new ModelRepository(this.storage, options.now === undefined ? {} : { now: options.now });
    this.hasVersions = Object.keys(files).some((p) => p.startsWith('versions/approved/'));
    const repo = this.repo;
    const actor = this.actor;
    const wrap = <A extends unknown[], T>(fn: (...a: A) => Promise<T>, changes: boolean) => async (...a: A): Promise<T> => {
      try {
        const out = await fn(...a);
        if (changes) this.changed();
        return out;
      } catch (e) {
        return asApiError(e);
      }
    };
    this.review = {
      versions: wrap(() => repo.listVersions(), false),
      target: wrap(async (ref: string) => ({ state: await repo.status(ref), comments: await repo.comments(ref), approvals: await repo.approvals(ref) }), false),
      validation: wrap((ref: string) => repo.validate(ref), false),
      diff: wrap((from: string, to: string) => repo.diff(from, to), false),
      impact: wrap((target: string, against?: string) => repo.impact(target, against), false),
      regress: wrap((target: string, against?: string, all?: boolean) => repo.regress(target, { ...(against === undefined ? {} : { against }), ...(all === undefined ? {} : { all }) }), false),
      createDraft: wrap((from?: string, title?: string) => repo.createDraft(actor, { ...(from === undefined ? {} : { from }), ...(title === undefined ? {} : { title }) }), true),
      setStatus: wrap((ref, status, note) => repo.setStatus(actor, ref, status, note), true),
      comment: wrap((ref, anchor, text, kind) => repo.comment(actor, ref, anchor, text, kind), true),
      approve: wrap(async (ref: string, hash: string, feedback: string) => {
        const r = await repo.approve(actor, ref, hash, feedback);
        this.hasVersions = true;
        return r;
      }, true),
      requestChanges: wrap((ref, hash, feedback) => repo.requestChanges(actor, ref, hash, feedback), true),
      restore: wrap((version, force) => repo.restore(actor, version, force === undefined ? {} : { force }), true),
      merge: wrap((version, resolutions) => repo.merge(actor, version, resolutions), true),
    };
    this.store = {
      createDraft: async (from: string, title: string) => {
        try {
          const state = await repo.createDraft(actor, { from, title });
          this.changed();
          return { ref: state.ref, files: asText((await repo.target(state.ref)).files) };
        } catch (e) {
          return asAgentError(e);
        }
      },
      write: async (ref: string, edits: readonly FileEdit[]) => {
        try {
          if (ref === 'main') {
            if (this.hasVersions) throw new AgentError('E-IMMUTABLE', 'the main model changes only by merging or restoring an approved version; work in a draft');
            for (const e of edits) {
              if (!isModelPath(e.path)) throw new AgentError('E-INPUT', `not a model file path: ${JSON.stringify(e.path).slice(0, 120)}`);
              if (e.text === null) await this.storage.remove(e.path);
              else await this.storage.write(e.path, e.text);
            }
          } else {
            for (const e of edits) {
              if (e.text === null) await repo.deleteDraftFile(actor, ref, e.path);
              else await repo.writeDraftFile(actor, ref, e.path, e.text);
            }
          }
          this.changed();
        } catch (e) {
          if (e instanceof AgentError) throw e;
          asAgentError(e);
        }
      },
    };
  }

  get canWriteMain(): boolean {
    return !this.hasVersions;
  }

  async files(ref: string): Promise<Files> {
    try {
      return asText((await this.repo.target(ref)).files);
    } catch (e) {
      return asApiError(e);
    }
  }

  /** Everything to save with the project: the model and its `versions/` history. */
  snapshot(): Record<string, string> {
    return this.storage.snapshot();
  }

  /** Called after every change (the project then has unsaved changes). */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const l of this.listeners) {
      try {
        l();
      } catch {
        /* a listener's failure is not the change's */
      }
    }
  }
}

/** Team mode: the collaboration server on the same origin (cookie session). */
export class ServerBackend implements ProjectBackend {
  readonly mode = 'server' as const;
  readonly project: string;
  readonly user: ProjectUser;
  readonly review: ReviewApi;
  readonly store: DraftStore;
  readonly canWriteMain = false;
  private readonly fetch: typeof fetch;
  private readonly base: string;

  constructor(project: string, user: ProjectUser, options: { baseUrl?: string; fetch?: typeof fetch } = {}) {
    this.project = project;
    this.user = user;
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.base = `${options.baseUrl ?? ''}/api/projects/${encodeURIComponent(project)}`;
    this.review = createReviewClient({ project, ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }), fetch: this.fetch });
    this.store = {
      createDraft: async (from: string, title: string) => {
        try {
          const state = await this.review.createDraft(from, title);
          return { ref: state.ref, files: await this.files(state.ref) };
        } catch (e) {
          return asAgentError(e);
        }
      },
      write: async (ref: string, edits: readonly FileEdit[]) => {
        if (ref === 'main') throw new AgentError('E-IMMUTABLE', 'on the server the main model changes only by approving, merging or restoring; work in a draft');
        try {
          for (const e of edits) await this.call(e.text === null ? 'DELETE' : 'PUT', `/targets/${encodeURIComponent(ref)}/files`, e.text === null ? { path: e.path } : { path: e.path, text: e.text });
        } catch (e) {
          asAgentError(e);
        }
      },
    };
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.fetch(`${this.base}${path}`, {
      method,
      credentials: 'include',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await r.json().catch(() => ({}))) as { error?: string; message?: string; details?: unknown };
    if (!r.ok) throw new ReviewApiError(r.status, data.error ?? 'E-HTTP', data.message ?? `HTTP ${r.status}`, data.details);
    return data as T;
  }

  async files(ref: string): Promise<Files> {
    return (await this.call<{ files: Record<string, string> }>('GET', `/targets/${encodeURIComponent(ref)}/files`)).files;
  }
}

/** What is open: a target of the project and the agent workspace over it. */
export interface OpenTarget {
  readonly list: VersionList;
  readonly ws: AgentWorkspace;
}

const VERSION_REF = /^v[1-9][0-9]*$/;

/**
 * The agent workspace for `ref` (as the CLI's `openProjectWorkspace`): the main model with no
 * approved version is a working model (local mode writes it directly); once versions exist the
 * main model and every version are read-only and changes go into a draft, staged and explained
 * against its approved base before they are written.
 */
export async function openTarget(backend: ProjectBackend, ref: string): Promise<OpenTarget> {
  const list = await backend.review.versions();
  const versions = list.versions.filter((v) => v.intact);
  if (ref === 'main') {
    const files = await backend.files('main');
    if (versions.length === 0) {
      return {
        list,
        ws: new AgentWorkspace({ ref: 'main', kind: 'working', files, store: backend.store }),
      };
    }
    const base = list.main.base ?? versions.at(-1)!.version;
    return {
      list,
      ws: new AgentWorkspace({
        ref: 'main',
        kind: 'readonly',
        files,
        baseline: { ref: base, files: await backend.files(base) },
        store: backend.store,
        readonlyReason: 'the main model changes only by merging or restoring an approved version',
      }),
    };
  }
  if (VERSION_REF.test(ref)) {
    const files = await backend.files(ref);
    return { list, ws: new AgentWorkspace({ ref, kind: 'readonly', files, baseline: { ref, files }, store: backend.store, readonlyReason: `${ref} is an approved version` }) };
  }
  const state = list.drafts.find((d) => d.ref === ref);
  if (state === undefined) throw new AgentError('E-NOT-FOUND', `no draft ${ref}`);
  const base = state.base ?? versions.at(-1)?.version;
  if (base === undefined) throw new AgentError('E-STATE', `draft ${ref} has no approved base version`);
  const files = await backend.files(ref);
  if (state.status === 'under-review') {
    return { list, ws: new AgentWorkspace({ ref, kind: 'readonly', files, baseline: { ref: base, files: await backend.files(base) }, store: backend.store, readonlyReason: 'it is under review; set it back to draft to change it' }) };
  }
  return { list, ws: new AgentWorkspace({ ref, kind: 'draft', files, baseline: { ref: base, files: await backend.files(base) }, store: backend.store }) };
}

/** The signed-in user of the same-origin server, `null` when signed out, `undefined` when there is no server. */
export async function serverUser(fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis), baseUrl = ''): Promise<ProjectUser | null | undefined> {
  try {
    const r = await fetchImpl(`${baseUrl}/api/me`, { credentials: 'include' });
    const type = r.headers.get('content-type') ?? '';
    if (!type.includes('application/json')) return undefined;
    if (r.status === 401) return null;
    if (!r.ok) return undefined;
    const u = ((await r.json()) as { user?: { name?: string; email?: string; role?: Role } }).user;
    return u?.role === undefined ? undefined : { name: u.name ?? u.email ?? '', ...(u.email === undefined ? {} : { email: u.email }), role: u.role };
  } catch {
    return undefined;
  }
}

export async function serverLogin(email: string, password: string, fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis), baseUrl = ''): Promise<ProjectUser> {
  const r = await fetchImpl(`${baseUrl}/api/login`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const data = (await r.json().catch(() => ({}))) as { user?: { name?: string; email?: string; role?: Role }; error?: string; message?: string };
  if (!r.ok || data.user?.role === undefined) throw new ReviewApiError(r.status, data.error ?? 'E-HTTP', data.message ?? `HTTP ${r.status}`);
  return { name: data.user.name ?? email, email: data.user.email ?? email, role: data.user.role };
}

export async function serverLogout(fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis), baseUrl = ''): Promise<void> {
  await fetchImpl(`${baseUrl}/api/logout`, { method: 'POST', credentials: 'include' }).catch(() => undefined);
}

export async function serverProjects(fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis), baseUrl = ''): Promise<string[]> {
  const r = await fetchImpl(`${baseUrl}/api/projects`, { credentials: 'include' });
  const data = (await r.json().catch(() => ({}))) as { projects?: string[]; error?: string; message?: string };
  if (!r.ok) throw new ReviewApiError(r.status, data.error ?? 'E-HTTP', data.message ?? `HTTP ${r.status}`);
  return data.projects ?? [];
}
