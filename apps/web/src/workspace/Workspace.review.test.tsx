// @vitest-environment jsdom
// The wired shell end to end in jsdom: Review in local single-user mode (the collab repository in
// memory, saved with the project) and in team mode against a REAL collaboration server (login,
// roles); drafts, the explanation before apply, approvals refused with errors, version switching.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProjectDocument, ProjectSessionStore } from '../store/ProjectStore';
import { en as T } from '../strings.en';
import { FakeProvider } from '@bizmodel/agent';
import { R } from './review/strings';
import { reviewFixture, serverFixture, type Fixture, type ServerFixture } from './review/testing';
import { button, click, installReactFlowShims, mount, settle, submit, type, type Mounted } from './testing/dom';
import { W } from './words';
import { Workspace } from './Workspace';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
beforeAll(installReactFlowShims);

function fakeStore(): ProjectSessionStore & { saved: ProjectDocument[] } {
  const saved: ProjectDocument[] = [];
  return {
    saved,
    listProcesses: async () => [], getProcess: async () => null, putProcess: async () => {}, listScenarios: async () => [], putScenario: async () => {}, putRun: async () => {},
    createProject: async (d) => d, openProject: async () => null, saveProject: async (d) => { saved.push(d); return d; },
    restoreSession: () => null, setDirty: vi.fn(), forget: vi.fn(), undoOpen: vi.fn(),
  };
}

async function until(check: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for the UI`);
    await settle(50);
  }
}

let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; localStorage.clear(); });
const text = (): string => m!.host.textContent ?? '';
const enabled = (name: string): boolean => button(m!.host, name)?.disabled === false;
const noServer = (async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch;

describe('Review in local single-user mode', () => {
  it('approves v1, drafts a change (staged, explained, applied), refuses approval with errors, approves v2, and saves the history', async () => {
    const store = fakeStore();
    m = await mount(<Workspace store={store} fetchImpl={noServer} provider={null} />);
    await click(button(m.host, new RegExp(T.ws.welcome.business.shop.title)));
    await until(() => m!.host.querySelector('.ws-target-bar') !== null && text().includes(W.target.working));

    // A project without versions: Review says how to start the history.
    await click(button(m.host, T.ws.modes.review));
    await until(() => text().includes(R.workspace.firstVersion));
    await click(button(m.host, R.workspace.submit));
    await until(() => enabled(R.approval.approve));
    const hash = m.host.querySelector('.ws-review code[data-hash]')?.getAttribute('data-hash') ?? '';
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    await click(button(m.host, R.approval.approve));
    await until(() => text().includes(W.target.readonlyMain('v1')));

    // Approved content is read-only; Build offers a draft.
    await click(button(m.host, T.ws.modes.build));
    await click(button(m.host, T.ws.views.rules));
    expect(button(m.host, W.build.edit)).toBeNull();
    await click(button(m.host, W.target.startDraft));
    await type(m.host.querySelector('#ws-draft-title'), 'Remove a rule');
    await submit(m.host.querySelector('.ws-inline-form'));
    await until(() => text().includes(W.target.draftOf('v1')));

    // An edit is staged; Review and apply shows the explanation first.
    const card = [...m.host.querySelectorAll('article[data-id]')].find((a) => a.getAttribute('data-id') === 'rule-quantity-positive')!;
    await click(button(card as HTMLElement, W.build.edit));
    await type(card.querySelector('.ws-expr textarea'), 'case.quantity >= 1');
    await submit(card.querySelector('.ws-editor-form'));
    await until(() => text().includes(W.staged.count(1)));
    await click(button(m.host, W.staged.review));
    await until(() => m!.host.querySelector('dialog.ws-dialog') !== null);
    expect(m.host.querySelector('dialog')?.textContent).toContain(W.explain.regression);
    expect(m.host.querySelector('dialog')?.textContent).toContain(W.explain.preserved);
    await click(button(m.host.querySelector('dialog')!, W.explain.apply));
    await until(() => !text().includes(W.staged.count(1)) && m!.host.querySelector('dialog') === null);

    // Review the draft: compare against v1, submit; approve.
    await click(button(m.host, T.ws.modes.review));
    await until(() => text().includes(R.workspace.submit));
    expect(text()).toContain(R.compare.title('v1', (m.host.querySelector('.ws-target-select') as HTMLSelectElement).value));
    await click(button(m.host, R.workspace.submit));
    await until(() => enabled(R.approval.approve));
    await click(button(m.host, R.approval.approve));
    await until(() => text().includes(R.workspace.merge('v2')));
    await click(button(m.host, R.workspace.merge('v2')));
    await until(() => text().includes(W.target.readonlyMain('v2')));

    // An older version stays reachable, read-only.
    const select = m.host.querySelector('.ws-target-select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['main', 'v2', 'v1']);
    await type(select, 'v1');
    await until(() => text().includes(W.target.readonlyVersion('v1')));

    // Saving keeps the history inside the project.
    await click(button(m.host, T.ws.save));
    const saved = store.saved.at(-1)!;
    expect(saved.id).toBe('shop-poc');
  });

  it('approval is refused while validation has errors (broken inventory)', async () => {
    m = await mount(<Workspace store={fakeStore()} fetchImpl={noServer} provider={null} />);
    await click(button(m.host, new RegExp(T.ws.welcome.business['broken-inventory'].title)));
    await until(() => m!.host.querySelector('.ws-target-bar') !== null);
    await click(button(m.host, T.ws.modes.review));
    await until(() => button(m!.host, R.workspace.submit) !== null);
    await click(button(m.host, R.workspace.submit));
    await until(() => text().includes(R.approval.blockedErrors));
    expect(button(m.host, R.approval.approve)?.disabled).toBe(true);
    expect(m.host.querySelector('.ws-review .ws-summary')?.getAttribute('data-errors')).not.toBe('0');
  });

  it('adding a comment keeps the Comments tab open and shows the comment (validation gap 6)', async () => {
    m = await mount(<Workspace store={fakeStore()} fetchImpl={noServer} provider={null} />);
    await click(button(m.host, new RegExp(T.ws.welcome.business.shop.title)));
    await until(() => m!.host.querySelector('.ws-target-bar') !== null && text().includes(W.target.working));
    await click(button(m.host, T.ws.modes.review));
    await until(() => button(m!.host, R.workspace.tabs['comments']!) !== null);
    await click(button(m.host, R.workspace.tabs['comments']!));
    const selected = (): string => m!.host.querySelector('.ws-review-workspace [role="tab"][aria-selected="true"]')?.textContent ?? '';
    expect(selected()).toBe(R.workspace.tabs['comments']);
    await type(m.host.querySelector('section[aria-label="Comments"] textarea'), 'Is the stock rule final?');
    await click(button(m.host, R.comments.add));
    await until(() => m!.host.querySelector('li[data-kind="comment"]') !== null);
    expect(m.host.querySelector('li[data-kind="comment"]')?.textContent).toContain('Is the stock rule final?');
    await settle(300);
    expect(selected()).toBe(R.workspace.tabs['comments']);
  });

  it('a citation chip opens the object it names; an approved target refuses the assistant\'s write', async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ name: 'upsert_rule', arguments: { id: 'rule-stock-never-negative', rationale: 'x' } }] },
      { content: 'Not changed: [rule-stock-never-negative] is approved in v1.' },
    ]);
    m = await mount(<Workspace store={fakeStore()} fetchImpl={noServer} provider={provider} />);
    await click(button(m.host, new RegExp(T.ws.welcome.business.shop.title)));
    await until(() => text().includes(W.target.working));
    await click(button(m.host, T.ws.modes.review));
    await until(() => button(m!.host, R.workspace.submit) !== null);
    await click(button(m.host, R.workspace.submit));
    await until(() => enabled(R.approval.approve));
    await click(button(m.host, R.approval.approve));
    await until(() => text().includes(W.target.readonlyMain('v1')));
    if (m.host.querySelector('.ws-composer') === null) await click(button(m.host, T.ws.assistant.show));
    await type(m.host.querySelector('.ws-composer textarea'), 'Explain the stock rule.');
    await submit(m.host.querySelector('.ws-composer'));
    await until(() => m!.host.querySelector('.ws-citation') !== null);
    expect(m.host.querySelector('.ws-tool-error')?.textContent).toContain('E-IMMUTABLE');
    expect(m.host.querySelector('.ws-citation')?.getAttribute('data-label')).toBe('approved');
    await click(m.host.querySelector('.ws-citation'));
    await until(() => m!.host.querySelector('article[data-id="rule-stock-never-negative"][data-focused]') !== null);
  });
});

describe('Review in team mode, against a real server', () => {
  let fx: Fixture;
  let srv: ServerFixture;
  beforeAll(async () => { fx = await reviewFixture(); srv = await serverFixture(fx.dir); });
  afterAll(async () => { await srv.close(); fx.cleanup(); });

  async function signIn(email: string): Promise<void> {
    const f = await srv.fetchAs(email);
    // Signed out first: the login form; then the session cookie of `email` (Node's fetch keeps none).
    let signedIn = false;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/login')) { signedIn = true; return f(url, init); }
      if (url.endsWith('/api/me') && !signedIn) return fetch(url, init);
      return f(url, init);
    }) as typeof fetch;
    m = await mount(<Workspace store={fakeStore()} fetchImpl={fetchImpl} serverUrl={srv.baseUrl} provider={null} />);
    await until(() => text().includes(W.login.title));
    await type(m.host.querySelector('.ws-server input[type="email"]'), email);
    await type(m.host.querySelector('.ws-server input[type="password"]'), 'correct horse battery');
    await submit(m.host.querySelector('.ws-server form'));
    await until(() => text().includes(W.login.projects) && button(m!.host, 'shop') !== null);
    await click(button(m.host, 'shop'));
    await until(() => m!.host.querySelector('.ws-target-bar') !== null && m!.host.querySelector('.ws-user') !== null);
  }

  it('a reviewer sees the role, no draft or edit actions, and the decision buttons', async () => {
    await signIn('rita@example.com');
    expect(m!.host.querySelector('.ws-user')?.textContent).toContain(W.login.roles['reviewer']);
    expect(button(m!.host, W.target.startDraft)).toBeNull();
    await type(m!.host.querySelector('.ws-target-select'), fx.draft);
    await until(() => text().includes(W.target.draftOf('v1')));
    await click(button(m!.host, T.ws.views.rules));
    expect(button(m!.host, W.build.edit)).toBeNull();
    await click(button(m!.host, T.ws.modes.review));
    await until(() => button(m!.host, R.approval.approve) !== null);
    expect(button(m!.host, R.workspace.submit)).toBeNull();
  });

  it('an editor edits a draft on the server through the command layer; the change is explained, then written there', async () => {
    await signIn('ed@example.com');
    const select = m!.host.querySelector('.ws-target-select') as HTMLSelectElement;
    await type(select, fx.draft);
    await until(() => text().includes(W.target.draftOf('v1')));
    await click(button(m!.host, T.ws.views.rules));
    const card = [...m!.host.querySelectorAll('article[data-id]')].find((a) => a.getAttribute('data-id') === 'rule-quantity-positive')!;
    await click(button(card as HTMLElement, W.build.edit));
    await type(card.querySelectorAll('.ws-editor-form textarea')[2]!, 'Server-side rationale.');
    await submit(card.querySelector('.ws-editor-form'));
    await until(() => text().includes(W.staged.count(1)));
    await click(button(m!.host, W.staged.review));
    await until(() => m!.host.querySelector('dialog.ws-dialog') !== null);
    await click(button(m!.host.querySelector('dialog')!, W.explain.apply));
    await until(() => !text().includes(W.staged.count(1)));
    const files = (await (await srv.fetchAs('ed@example.com'))(`${srv.baseUrl}/api/projects/shop/targets/${fx.draft}/files`).then((r) => r.json())) as { files: Record<string, string> };
    expect(files.files['catalog/rule/rule-quantity-positive.json']).toContain('Server-side rationale.');
    // Editors get no decision buttons.
    await click(button(m!.host, T.ws.modes.review));
    await until(() => button(m!.host, R.workspace.submit) !== null || text().includes(R.approval.title));
    expect(m!.host.querySelector('.ws-review-form')).toBeNull();
  });
});
