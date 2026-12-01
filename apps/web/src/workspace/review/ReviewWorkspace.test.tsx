// @vitest-environment jsdom
// ReviewWorkspace end to end: the components, the API client and a REAL collaboration server over
// HTTP (owner, editor, reviewer). The reviewer sees the regression, cannot approve while validation
// has errors, requests changes; after the fix the reviewer approves v2 through the UI.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { button, click, mount, settle, type, type Mounted } from '../testing/dom';
import { createReviewClient, ReviewApiError, ReviewWorkspace } from './index';
import { R } from './strings';
import { POC, reviewFixture, serverFixture, type Fixture, type ServerFixture } from './testing';

// Validation runs the bounded exploration (about 1 s per run alone); the full suite runs many files at once.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let fx: Fixture;
let srv: ServerFixture;
let m: Mounted | null = null;

beforeAll(async () => {
  fx = await reviewFixture();
  srv = await serverFixture(fx.dir);
}, 30_000);
afterAll(async () => {
  await srv.close();
  fx.cleanup();
});
afterEach(async () => {
  await m?.unmount();
  m = null;
});

async function until(check: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for the UI');
    await settle(50);
  }
}

describe('ReviewWorkspace over the real server', () => {
  it('the API client reports server errors with their codes', async () => {
    const anon = createReviewClient({ baseUrl: srv.baseUrl, project: 'shop', fetch: globalThis.fetch });
    await expect(anon.versions()).rejects.toMatchObject({ status: 401, code: 'E-AUTH' });
    const ed = createReviewClient({ baseUrl: srv.baseUrl, project: 'shop', fetch: await srv.fetchAs('ed@example.com') });
    const e = await ed.approve(fx.draft, '0'.repeat(64), '').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReviewApiError);
    expect(e).toMatchObject({ status: 403, code: 'E-FORBIDDEN' });
  });

  it('reviewer: sees the impact and the regression, is refused while errors remain, requests changes, then approves', { timeout: 60_000 }, async () => {
    const ed = createReviewClient({ baseUrl: srv.baseUrl, project: 'shop', fetch: await srv.fetchAs('ed@example.com') });
    await ed.setStatus(fx.draft, 'under-review');
    const api = createReviewClient({ baseUrl: srv.baseUrl, project: 'shop', fetch: await srv.fetchAs('rita@example.com') });
    m = await mount(<ReviewWorkspace api={api} role="reviewer" />);
    await until(() => (m!.host.textContent ?? '').includes(R.approval.blockedErrors));
    expect(m.host.querySelector('select')!.value).toBe(fx.draft);
    expect(m.host.textContent).toContain(R.compare.summary(3, 0, 2, 0));
    expect(button(m.host, R.approval.approve)!.disabled).toBe(true);

    await click(button(m.host, R.workspace.tabs['impact']!));
    expect(m.host.querySelector('[data-module="module-inventory"]')).not.toBeNull();
    await click(button(m.host, R.workspace.tabs['regress']!));
    expect(m.host.querySelector('[data-scenario="scenario-create-product-suspended"]')!.getAttribute('data-mark')).toBe('regression');

    // Comment by stable id through the UI.
    await click(button(m.host, R.workspace.tabs['comments']!));
    await type(m.host.querySelector('section[aria-label="Comments"] select'), 'rule-user-can-sell');
    await type(m.host.querySelector('section[aria-label="Comments"] textarea'), 'Why may suspended users still sell?');
    await click(button(m.host, R.comments.add));
    await until(() => m!.host.querySelector('li[data-kind="comment"]') !== null);
    const comment = m.host.querySelector('li[data-kind="comment"]')!;
    expect(comment.textContent).toContain('Why may suspended users still sell?');
    expect(comment.textContent).toContain('rita@example.com');
    expect(comment.textContent).toContain('User may sell');

    // Request changes.
    await type(m.host.querySelector('section[aria-label="Decision"] textarea'), 'Update the suspended-user scenario');
    await click(button(m.host, R.approval.requestChanges));
    await until(() => m!.host.querySelector('section[aria-label="Decision"] .ws-review-status')?.getAttribute('data-status') === 'draft');

    // The editor applies the fix (as files on disk would, through the API) and resubmits.
    const fix = 'catalog/scenario/scenario-create-product-suspended.json';
    await (await srv.fetchAs('ed@example.com'))(`${srv.baseUrl}/api/projects/shop/targets/${fx.draft}/files`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: fix, text: readFileSync(join(POC, 'changes/suspended-cannot-publish/step-2', fix), 'utf8') }),
    });
    await ed.setStatus(fx.draft, 'under-review');
    await m.unmount();
    m = await mount(<ReviewWorkspace api={api} role="reviewer" initialTarget={fx.draft} />);
    await until(() => (m!.host.textContent ?? '').includes(R.approval.validation(0, 0)));
    expect(button(m.host, R.approval.approve)!.disabled).toBe(false);
    await type(m.host.querySelector('section[aria-label="Decision"] textarea'), 'Accepted');
    await click(button(m.host, R.approval.approve));
    await until(() => (m!.host.querySelector('select')?.value ?? '') === 'main' && (m!.host.textContent ?? '').includes(R.status['approved']!));
    const versions = await api.versions();
    expect(versions.versions.map((v) => [v.version, v.approvedBy])).toEqual([['v1', 'rita@example.com'], ['v2', 'rita@example.com']]);
    const history = await api.target(fx.draft);
    expect(history.approvals.map((a) => a.decision)).toEqual(['changes-requested', 'approved']);
  });

  it('editor: no decision buttons, and history offers new drafts', async () => {
    const api = createReviewClient({ baseUrl: srv.baseUrl, project: 'shop', fetch: await srv.fetchAs('ed@example.com') });
    m = await mount(<ReviewWorkspace api={api} role="editor" initialTarget="main" />);
    await until(() => m!.host.querySelector('section[aria-label="Decision"]') !== null);
    expect(button(m.host, R.approval.approve)).toBeNull();
    await click(button(m.host, R.workspace.tabs['history']!));
    expect(m.host.querySelector('[data-version="v2"]')).not.toBeNull();
    expect(button(m.host, R.versions.newDraft)).not.toBeNull();
  });
});
