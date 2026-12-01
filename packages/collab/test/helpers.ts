/** Test helpers: a fresh copy of the proof-of-concept shop, a fixed clock, file edits. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Repository, type Actor } from '../src/node/index.js';

export const POC = fileURLToPath(new URL('../../../examples/poc-business/', import.meta.url));
export const SHOP = join(POC, 'shop');
export const CHANGE = join(POC, 'changes', 'suspended-cannot-publish');

export const owner: Actor = { name: 'olga@example.com', role: 'owner' };
export const editor: Actor = { name: 'ed@example.com', role: 'editor' };
export const reviewer: Actor = { name: 'rita@example.com', role: 'reviewer' };

const dirs: string[] = [];

/** A temporary copy of the shop (or of `source`). */
export function copyProject(source = SHOP): string {
  const dir = mkdtempSync(join(tmpdir(), 'bizmodel-collab-'));
  dirs.push(dir);
  cpSync(source, join(dir, 'shop'), { recursive: true });
  return join(dir, 'shop');
}

export function cleanup(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

/** A clock that advances one second per call, from a fixed instant. */
export function clock(start = Date.UTC(2026, 11, 1, 9, 0, 0)): () => string {
  let t = start;
  return () => new Date((t += 1000)).toISOString();
}

export async function openRepo(dir: string): Promise<Repository> {
  return Repository.open(dir, { now: clock() });
}

/** Approves the main model as v1 (the MVP). */
export async function approveMvp(repo: Repository): Promise<string> {
  await repo.setStatus(owner, 'main', 'under-review');
  const { hash } = await repo.target('main');
  await repo.approve(reviewer, 'main', hash, 'MVP accepted');
  return hash;
}

export function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Copies every file of a change step (`catalog/...`) into `target`. */
export function applyStep(step: 'step-1' | 'step-2', target: string): void {
  cpSync(join(CHANGE, step), target, { recursive: true });
}
