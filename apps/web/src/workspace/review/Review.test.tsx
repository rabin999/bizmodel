// @vitest-environment jsdom
// The review pieces on REAL data: the POC shop with v1 approved and the "suspended users cannot
// publish products" draft, computed by @bizmodel/collab (no hand-made fixtures).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DiffResult, ImpactResult, RegressResult, VersionList } from '@bizmodel/collab';
import { ViewKindContext } from '../common';
import { button, click, mount, settle, type, type Mounted } from '../testing/dom';
import { ApprovalHistory, ApprovalPanel, CommentsPanel, CompareView, ImpactList, RegressionResults, VersionHistory, anchorsFrom } from './index';
import { R } from './strings';
import { reviewFixture, type Fixture } from './testing';

// Validation runs the bounded exploration (about 1 s per run alone); the full suite runs many files at once.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let fx: Fixture;
let diff: DiffResult;
let impact: ImpactResult;
let regress: RegressResult;
let list: VersionList;
let m: Mounted | null = null;

beforeAll(async () => {
  fx = await reviewFixture();
  impact = await fx.repo.impact(fx.draft);
  diff = await fx.repo.diff('v1', fx.draft);
  regress = await fx.repo.regress(fx.draft);
  list = await fx.repo.listVersions();
}, 30_000);
afterAll(() => fx.cleanup());
afterEach(async () => {
  await m?.unmount();
  m = null;
});

const text = (): string => m!.host.textContent ?? '';

describe('CompareView', () => {
  it('lists the draft\'s changes by kind, with the changed fields', async () => {
    m = await mount(<CompareView diff={diff} />);
    expect(text()).toContain(R.compare.title('v1', fx.draft));
    expect(text()).toContain(R.compare.summary(3, 0, 2, 0));
    const rule = m.host.querySelector('[data-key="catalog:rule-user-can-sell"]')!;
    expect(rule.getAttribute('data-change')).toBe('modified');
    expect(rule.textContent).toContain('changed: explanation, expression, rationale, revision');
    expect(m.host.querySelector('[data-key="catalog:rule-user-suspended"]')!.getAttribute('data-change')).toBe('added');
  });

  it('shows a rename as a rename of the same object, with renamed steps', async () => {
    const d2 = (await fx.repo.createDraft({ name: 'ed', role: 'editor' })).ref;
    const dir = join(fx.dir, 'versions/drafts', d2);
    const rule = join(dir, 'catalog/rule/rule-user-active.json');
    writeFileSync(rule, readFileSync(rule, 'utf8').replace('"User is active"', '"Account is active"'));
    const bpmn = join(dir, 'processes/publish-product/model.bpmn');
    writeFileSync(bpmn, readFileSync(bpmn, 'utf8').replace('<bpmn:task id="publish" name="Publish product">', '<bpmn:task id="publish" name="Go live">'));
    const renamed = await fx.repo.diff('v1', d2);
    m = await mount(<ViewKindContext.Provider value="technical"><CompareView diff={renamed} /></ViewKindContext.Provider>);
    expect(text()).toContain(R.compare.summary(0, 0, 2, 1));
    expect(m.host.querySelector('[data-key="catalog:rule-user-active"]')!.textContent).toContain(R.compare.renamed('User is active'));
    const step = m.host.querySelector('[data-key="process:process-publish-product"] [data-element="publish"]')!;
    expect(step.textContent).toContain('Go live');
    expect(step.textContent).toContain(R.compare.renamed('Publish product'));
  });
});

describe('ImpactList', () => {
  it('lists Product and Inventory processes, direct and indirect, with why', async () => {
    m = await mount(<ImpactList impact={impact} />);
    const inventory = m.host.querySelector('[data-module="module-inventory"]')!;
    expect(inventory.textContent).toContain(R.impact.indirect);
    expect(inventory.textContent).toContain('Create stock');
    expect(inventory.textContent).toContain('Reserve stock');
    expect(m.host.querySelector('[data-module="module-product"]')!.textContent).toContain(R.impact.direct);
    const stock = m.host.querySelector('[data-id="process-create-stock"]')!;
    expect(stock.getAttribute('data-reason')).toBe('data');
    expect(stock.textContent).toContain('entity-product (records)');
    expect(text()).toContain(R.impact.noProblems);
    expect(m.host.querySelector('[data-id="process-register"]')).toBeNull();
  });
});

describe('RegressionResults', () => {
  it('puts the regression first, with its outcome before and after', async () => {
    m = await mount(<RegressionResults report={regress} />);
    expect(text()).toContain(R.regress.summary(16, 1, 1, 5));
    const rows = [...m.host.querySelectorAll('[data-scenario]')];
    expect(rows[0]!.getAttribute('data-scenario')).toBe('scenario-create-product-suspended');
    expect(rows[0]!.getAttribute('data-mark')).toBe('regression');
    expect(rows[0]!.textContent).toContain('failed (E-VALIDATION-FAILED)');
    expect(rows[0]!.textContent).toContain('completed');
    expect(rows[0]!.textContent).toContain('outcome: failed → completed');
    expect(m.host.querySelector('[data-scenario="scenario-publish-suspended-rejected"]')!.getAttribute('data-mark')).toBe('added');
    expect(m.host.querySelectorAll('li[data-mark="same"]').length).toBe(14);
  });
});

describe('ApprovalPanel and history', () => {
  it('approval is blocked while validation has errors; request changes needs feedback', async () => {
    await fx.repo.setStatus({ name: 'ed', role: 'editor' }, fx.draft, 'under-review');
    const state = await fx.repo.status(fx.draft);
    const v = await fx.repo.validate(fx.draft);
    expect(v.summary.errors).toBe(1);
    const onApprove = vi.fn();
    const onRequestChanges = vi.fn();
    m = await mount(<ApprovalPanel state={state} validation={v.summary} canDecide onApprove={onApprove} onRequestChanges={onRequestChanges} />);
    expect(text()).toContain(R.approval.blockedErrors);
    expect(button(m.host, R.approval.approve)!.disabled).toBe(true);
    await click(button(m.host, R.approval.requestChanges));
    expect(text()).toContain(R.approval.needFeedback);
    expect(onRequestChanges).not.toHaveBeenCalled();
    await type(m.host.querySelector('textarea'), 'Update the suspended-user scenario');
    await click(button(m.host, R.approval.requestChanges));
    expect(onRequestChanges).toHaveBeenCalledWith(state.hash, 'Update the suspended-user scenario');
    expect(m.host.querySelector('[data-hash]')!.getAttribute('data-hash')).toBe(state.hash);
  });

  it('a clean revision under review can be approved with the exact hash shown; editors see no buttons', async () => {
    const state = await fx.repo.status(fx.draft);
    const onApprove = vi.fn();
    m = await mount(<ApprovalPanel state={state} validation={{ errors: 0, warnings: 1 }} canDecide onApprove={onApprove} onRequestChanges={() => undefined} />);
    await type(m.host.querySelector('textarea'), 'ok');
    await click(button(m.host, R.approval.approve));
    expect(onApprove).toHaveBeenCalledWith(state.hash, 'ok');
    await m.unmount();
    m = await mount(<ApprovalPanel state={state} validation={{ errors: 0, warnings: 0 }} canDecide={false} onApprove={onApprove} onRequestChanges={() => undefined} />);
    expect(button(m.host, R.approval.approve)).toBeNull();
  });

  it('the history shows each decision with revision, approver, validation and report hash', async () => {
    const approvals = await fx.repo.approvals();
    m = await mount(<ApprovalHistory approvals={approvals} />);
    const row = m.host.querySelector('[data-decision="approved"]')!;
    expect(row.textContent).toContain('v1');
    expect(row.textContent).toContain('rita@example.com (reviewer)');
    expect(row.textContent).toContain(R.approval.validation(0, 0));
    expect(row.textContent).toContain(approvals[0]!.validation.reportHash.slice(0, 12));
    expect(row.textContent).toContain('MVP accepted');
  });
});

describe('VersionHistory and comments', () => {
  it('lists v1, the main model and the drafts; restore and new-draft buttons call back', async () => {
    const onCreateDraft = vi.fn();
    const onRestore = vi.fn();
    m = await mount(<VersionHistory list={list} onCreateDraft={onCreateDraft} onRestore={onRestore} />);
    expect(m.host.querySelector('[data-version="v1"]')!.textContent).toContain(R.versions.parent(null));
    expect(text()).toContain(R.versions.identical('v1'));
    expect(m.host.querySelector(`[data-ref="${fx.draft}"]`)!.textContent).toContain('Suspended users cannot publish products');
    await click(button(m.host, R.versions.newDraft));
    expect(onCreateDraft).toHaveBeenCalledWith('v1');
    // main is identical to v1: nothing to restore.
    expect(button(m.host, R.versions.restore)).toBeNull();
    expect(onRestore).not.toHaveBeenCalled();
  });

  it('adds a change request anchored on a changed rule', async () => {
    const onAdd = vi.fn();
    const anchors = anchorsFrom(impact, diff);
    expect(anchors.map((a) => a.label)).toContain('User may sell');
    m = await mount(<CommentsPanel comments={await fx.repo.comments(fx.draft)} anchors={anchors} onAdd={onAdd} />);
    expect(text()).toContain(R.comments.none);
    await type(m.host.querySelector('select'), 'rule-user-can-sell');
    await type(m.host.querySelector('textarea'), 'Suspended users cannot publish products.');
    await click(m.host.querySelector('input[type="checkbox"]'));
    await click(button(m.host, R.comments.add));
    await settle();
    expect(onAdd).toHaveBeenCalledWith({ object: 'rule-user-can-sell' }, 'Suspended users cannot publish products.', 'change-request');
  });
});
