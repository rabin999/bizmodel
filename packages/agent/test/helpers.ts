/** Test helpers: workspaces in memory, the scripted POC conversation, temporary project folders. */
import { cpSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readProjectFiles } from '@bizmodel/exec/node';
import { AgentSession, AgentWorkspace, emptyProject, FakeProvider, MemoryDraftStore, type Files, type SessionOptions, type TurnResult } from '../src/index.js';
import type { ScriptedTurn } from './fixtures/poc-conversation.js';

export const SHOP = fileURLToPath(new URL('../../../examples/poc-business/shop/', import.meta.url));

export function workingWorkspace(files: Files = emptyProject('Shop')): AgentWorkspace {
  return new AgentWorkspace({ ref: 'working', kind: 'working', files, store: new MemoryDraftStore({ working: files }) });
}

/** A workspace on approved version `v1` with these files (read-only; drafts go to memory). */
export function approvedWorkspace(files: Files): { ws: AgentWorkspace; store: MemoryDraftStore } {
  const store = new MemoryDraftStore({ versions: { v1: files } });
  const ws = new AgentWorkspace({ ref: 'v1', kind: 'readonly', files, baseline: { ref: 'v1', files }, store, readonlyReason: 'v1 is an approved version' });
  return { ws, store };
}

export async function shopFiles(): Promise<Record<string, string>> {
  return readProjectFiles(SHOP);
}

/** Plays scripted turns: queues each turn's replies, sends the user message, collects results. */
export async function play(session: AgentSession, provider: FakeProvider, turns: readonly ScriptedTurn[]): Promise<TurnResult[]> {
  const out: TurnResult[] = [];
  for (const t of turns) {
    provider.push(...t.replies);
    out.push(await session.send(t.user));
    if (provider.remaining !== 0) throw new Error(`turn "${t.user.slice(0, 40)}" left ${provider.remaining} scripted replies unused`);
  }
  return out;
}

export function session(ws: AgentWorkspace, provider: FakeProvider | null, options: SessionOptions = {}): AgentSession {
  return new AgentSession(ws, provider, options);
}

const dirs: string[] = [];

/** Writes `files` into a new temporary project folder. */
export function tempProject(files: Files, name = 'project'): string {
  const root = mkdtempSync(join(tmpdir(), 'bizmodel-agent-'));
  dirs.push(root);
  const dir = join(root, name);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return dir;
}

export function copyShop(): string {
  const root = mkdtempSync(join(tmpdir(), 'bizmodel-agent-'));
  dirs.push(root);
  cpSync(SHOP, join(root, 'shop'), { recursive: true });
  return join(root, 'shop');
}

export function cleanup(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}
