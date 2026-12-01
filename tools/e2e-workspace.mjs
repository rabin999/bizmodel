#!/usr/bin/env node
/**
 * The workspace end to end in Chromium, in local single-user mode: the POC built through the
 * assistant (a scripted OpenAI-compatible provider answered by the test on the same origin; the
 * agent, commands, engine and repository are real), simulated, approved as v1, changed in a draft
 * by the assistant (refused on approved content, explained, confirmed), reviewed (compare, impact,
 * regression) and approved as v2. Fails on any page error.
 *
 *   PLAYWRIGHT_MODULE=<path to playwright-core> CHROME_PATH=<chromium> \
 *     node tools/e2e-workspace.mjs [--url http://localhost:5197/] [--shots docs/platform/screenshots]
 *
 * The web app must already run (`npm run dev -w @lila-modeler/web -- --port 5197`).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const url = arg('--url', 'http://localhost:5197/');
const shots = arg('--shots', null);
/** README pictures (light, 1440×900): flow, simulation mid-run, validation, impact / regression, the explanation. */
const readme = arg('--readme', null);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const turns = JSON.parse(execFileSync('npx', ['tsx', 'tools/e2e-turns.ts'], { cwd: root, encoding: 'utf8' }));

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const errors = [];
const log = (m) => process.stdout.write(`${m}\n`);

/** The scripted provider: one queued reply per chat completion, in the OpenAI wire format. */
const queue = [];
let calls = 0;
const reply = (step) => ({
  choices: [{ message: { role: 'assistant', content: step.content ?? null, ...(step.toolCalls ? { tool_calls: step.toolCalls.map((c) => ({ id: `call_${++calls}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) } : {}) } }],
});

async function newPage(width, height, theme) {
  const context = await browser.newContext({ viewport: { width, height } });
  await context.addInitScript((t) => {
    localStorage.setItem('bizmodel.theme', t);
    localStorage.setItem('bizmodel.assistant.provider', JSON.stringify({ baseUrl: `${location.origin}/llm-test/v1`, model: 'scripted', apiKey: '' }));
  }, theme);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${width}x${height} ${theme}: ${e}`));
  await page.route('**/llm-test/v1/chat/completions', async (route) => {
    const step = queue.shift();
    if (step === undefined) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'script ended' } }) });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(reply(step)) });
  });
  return page;
}

async function shot(page, name) {
  if (shots === null) return;
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(shots, `${name}.png`) });
  log(`  screenshot ${name}`);
}

async function turnsShown(page) {
  return page.locator('.ws-entry[data-kind="turn"], .ws-entry[data-kind="note"]').count();
}

async function readmeShot(page, name) {
  if (readme === null) return;
  mkdirSync(readme, { recursive: true });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(readme, `${name}.png`) });
  log(`  readme ${name}`);
}

async function say(page, text, steps, { wait = true } = {}) {
  queue.push(...steps);
  const before = await turnsShown(page);
  const box = page.locator('.ws-composer textarea');
  await box.fill(text);
  await box.press('Enter');
  if (wait) await waitTurn(page, before);
}

async function waitTurn(page, before) {
  await page.waitForFunction((n) => document.querySelectorAll('.ws-entry[data-kind="turn"], .ws-entry[data-kind="note"]').length > n, before, { timeout: 180_000 });
}

/** Answers the explanation dialog with `choice` when it opens (the assistant's apply_changes waits on it). */
async function answerDialog(page, choice) {
  await page.locator('dialog.ws-dialog').waitFor({ timeout: 120_000 });
  await page.getByRole('button', { name: choice, exact: true }).click();
}

async function approveWhenReady(page) {
  const approve = page.getByRole('button', { name: 'Approve this revision' });
  try {
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Approve this revision' && !b.disabled), null, { timeout: 90_000 });
  } catch (e) {
    await page.screenshot({ path: '/tmp/e2e-failure.png' });
    log(await page.locator('.ws-view').innerText());
    throw e;
  }
  await approve.click();
}

const page = await newPage(1440, 900, 'light');
await page.goto(url);
await page.getByRole('button', { name: 'New project' }).click();
await page.waitForSelector('.ws-composer textarea');
await shot(page, 'desktop-light-new-project');

// ── Build: the POC conversation ────────────────────────────────────────────────────────────────
for (const [i, t] of turns.poc.entries()) {
  log(`build turn ${i + 1}/${turns.poc.length}`);
  await say(page, t.user, t.replies);
  if (i === 0) {
    if (await page.locator('.ws-question').count() === 0) log(await page.locator('.ws-messages').innerText());
    assert.ok(await page.locator('.ws-question').count() > 0, 'the agent asks first');
    await shot(page, 'desktop-light-assistant-question');
  }
}
assert.equal(queue.length, 0, 'every scripted reply was used');
await page.locator('.ws-change-card').first().waitFor();
const cards = await page.locator('.ws-change-card').count();
log(`  ${cards} change cards`);
assert.ok(cards >= 20);
await page.getByRole('button', { name: /Processes/ }).first().waitFor();
await page.locator('.ws-tree-item', { hasText: 'Create product' }).first().click();
await page.locator('.ws-graph .react-flow__node').first().waitFor();
await shot(page, 'desktop-light-build-flow');
await page.locator('.ws-citation').first().click();
await page.waitForTimeout(400);
await shot(page, 'desktop-light-citation-opened');

// Rules: why this rule, live expression check.
await page.getByRole('tab', { name: 'Rules' }).click();
await page.getByRole('button', { name: 'Why this rule?' }).first().click();
await page.getByRole('button', { name: 'Edit' }).first().click();
await page.locator('.ws-expr textarea').first().fill('case.quantity >');
await page.locator('.ws-expr-check[data-ok="false"]').first().waitFor();
await page.locator('.ws-editor-form').first().getByRole('button', { name: 'Cancel' }).click();
await shot(page, 'desktop-light-rules-why');

// ── Simulate ───────────────────────────────────────────────────────────────────────────────────
await page.getByRole('radio', { name: 'Simulate' }).click();
await page.getByRole('button', { name: 'Run to end' }).first().click().catch(async () => {
  await page.getByRole('button', { name: 'Run scenario' }).first().click();
});
await page.waitForTimeout(1500);
await shot(page, 'desktop-light-simulate');

// ── Review: approve v1 ─────────────────────────────────────────────────────────────────────────
await page.getByRole('radio', { name: 'Review' }).click();
await page.getByRole('button', { name: 'Submit for review' }).click();
await page.getByRole('button', { name: 'Approve this revision' }).waitFor();
await approveWhenReady(page);
await page.locator('.ws-target-bar', { hasText: 'read-only' }).waitFor({ timeout: 60_000 });
log('approved v1');
await shot(page, 'desktop-light-review-v1');

// ── The new requirement, by the assistant, in a draft ──────────────────────────────────────────
const [ext1, ext2] = turns.ext;
await say(page, ext1.user, ext1.replies);
assert.ok(await page.locator('.ws-tool-error', { hasText: 'E-IMMUTABLE' }).count() > 0, 'the approved version refuses the change');
await page.locator('.ws-option').first().waitFor();
await shot(page, 'desktop-light-assistant-refused-and-asks');
queue.push(...ext2.replies);
const before = await turnsShown(page);
await page.locator('.ws-option').first().click();
await page.locator('dialog.ws-dialog').waitFor({ timeout: 120_000 });
await shot(page, 'desktop-light-explain-before-apply');
await readmeShot(page, 'assistant-explains-change');
await answerDialog(page, 'Apply');
await waitTurn(page, before);
log('applied to the draft');

// Review the draft: compare, impact, regression; then approve v2.
await page.getByRole('radio', { name: 'Review' }).click();
await page.getByRole('tab', { name: 'Compare' }).waitFor();
await shot(page, 'desktop-light-review-compare');
await page.getByRole('tab', { name: 'Impact' }).click();
await shot(page, 'desktop-light-review-impact');
await readmeShot(page, 'review-impact-v1-v2');
await page.getByRole('tab', { name: 'Scenarios' }).click();
await shot(page, 'desktop-light-review-regression');
await readmeShot(page, 'review-regression-v1-v2');
await page.getByRole('button', { name: 'Submit for review' }).click();
await page.getByRole('button', { name: 'Approve this revision' }).waitFor();
await approveWhenReady(page);
await page.getByRole('button', { name: /Make v2 the main model/ }).click({ timeout: 60_000 });
await page.locator('.ws-target-bar', { hasText: 'v2' }).waitFor({ timeout: 60_000 });
await page.getByRole('tab', { name: 'History' }).click();
await shot(page, 'desktop-light-review-history');
log('approved v2 and merged it');

// Replay the approved scenario on v1 from a later revision: the version switcher (read-only).
await page.locator('.ws-target-select').selectOption('v1');
await page.locator('.ws-target-bar', { hasText: 'v1 is approved and read-only' }).waitFor();
await page.getByRole('radio', { name: 'Build' }).click();
await page.getByRole('tab', { name: 'Rules' }).click();
assert.equal(await page.getByRole('button', { name: 'Edit', exact: true }).count(), 0, 'an approved version has no editors');
await page.locator('.ws-target-select').selectOption('main');

// ── README pictures on the POC shop and the broken inventory ───────────────────────────────────
if (readme !== null) {
  const p = await newPage(1440, 900, 'light');
  await p.goto(url);
  await p.getByText('Online shop').click();
  await p.locator('.ws-target-bar').waitFor();
  await p.locator('.ws-tree-item', { hasText: 'Create product' }).first().click();
  await p.locator('.ws-graph .react-flow__node').first().waitFor();
  await readmeShot(p, 'business-flow');
  await p.getByRole('radio', { name: 'Simulate' }).click();
  await p.locator('.ws-sim select').first().selectOption('scenario-create-product-suspended');
  for (let i = 0; i < 4; i++) await p.getByRole('button', { name: 'Step', exact: true }).first().click();
  await readmeShot(p, 'simulation-suspended-user');
  await p.goto(url);
  await p.getByText('Inventory with a defect').click();
  await p.locator('.ws-target-bar').waitFor();
  await p.getByRole('radio', { name: 'Review' }).click();
  await p.getByRole('tab', { name: 'Validation' }).click();
  await p.locator('.ws-issue', { hasText: 'Stock never negative' }).first().waitFor({ timeout: 60_000 });
  await p.locator('.ws-issue', { hasText: 'Stock never negative' }).first().scrollIntoViewIfNeeded();
  await readmeShot(p, 'validation-stock-invariant');
  await p.context().close();
}

// ── Other sizes and the dark theme (the same flows, read-only views) ───────────────────────────
await page.context().close();
for (const [w, h, theme, prefix] of [[1440, 900, 'dark', 'desktop-dark'], [390, 844, 'light', 'phone-light'], [390, 844, 'dark', 'phone-dark']]) {
  const p = await newPage(w, h, theme);
  await p.goto(url);
  await shot(p, `${prefix}-welcome`);
  await p.getByText('Online shop').click();
  await p.locator('.ws-target-bar').waitFor();
  if (w < 800) await p.getByRole('button', { name: 'Hide the assistant' }).click().catch(() => undefined);
  await shot(p, `${prefix}-overview`);
  if (w < 800) { await p.getByRole('button', { name: 'Show the project tree' }).click(); await shot(p, `${prefix}-tree`); }
  await p.locator('.ws-tree-item', { hasText: 'Create product' }).first().click();
  await p.locator('.ws-graph .react-flow__node').first().waitFor();
  await shot(p, `${prefix}-build-flow`);
  await p.getByRole('radio', { name: 'Simulate' }).click();
  await p.getByRole('button', { name: 'Run to end' }).first().click().catch(() => undefined);
  await p.waitForTimeout(800);
  await shot(p, `${prefix}-simulate`);
  await p.getByRole('radio', { name: 'Review' }).click();
  await p.getByRole('button', { name: 'Submit for review' }).waitFor();
  await shot(p, `${prefix}-review`);
  if (w < 800) {
    await p.getByRole('button', { name: 'Show the assistant' }).click();
    await shot(p, `${prefix}-assistant`);
  }
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  assert.equal(overflow, false, `${prefix}: no horizontal scroll`);
  await p.context().close();
}

await browser.close();
if (errors.length > 0) { log(errors.join('\n')); process.exit(1); }
log('0 page errors');
