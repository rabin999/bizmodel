/**
 * The open business project's state in the shell: its backend, the target on screen (main model,
 * a draft or an approved version), the version list, and the agent workspace over that target.
 * Every change to the model goes through `runCommand` on this workspace (the one command layer);
 * the shell only re-reads it afterwards (`touch`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentError, runCommand, type AgentWorkspace, type ChangeSet } from '@bizmodel/agent';
import type { VersionList } from '@bizmodel/collab';
import { openTarget, type ProjectBackend } from './backend';

export interface TargetState {
  readonly target: string;
  readonly list: VersionList | null;
  readonly ws: AgentWorkspace | null;
  /** Bumped whenever the workspace's content or kind changed. */
  readonly rev: number;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface TargetControl extends TargetState {
  open(ref: string): Promise<void>;
  /** Re-reads the version list and reopens the target (after a review action). */
  refresh(next?: string): Promise<void>;
  /** The workspace changed (a command, an agent turn, an apply): re-render, follow a new draft. */
  touch(): void;
  /** Runs one command of the command layer; returns its change set or throws an `AgentError`. */
  command(name: string, input: unknown): Promise<ChangeSet>;
  /** Opens a draft from the approved version on screen. */
  startDraft(title: string): Promise<void>;
}

export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function useTarget(backend: ProjectBackend | null, initial = 'main'): TargetControl {
  const [state, setState] = useState<TargetState>({ target: initial, list: null, ws: null, rev: 0, loading: backend !== null, error: null });
  const wsRef = useRef<AgentWorkspace | null>(null);
  const seq = useRef(0);

  const load = useCallback(async (ref: string) => {
    if (backend === null) return;
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const { list, ws } = await openTarget(backend, ref);
      if (n !== seq.current) return;
      wsRef.current = ws;
      setState((s) => ({ target: ws.ref, list, ws, rev: s.rev + 1, loading: false, error: null }));
    } catch (e) {
      if (n !== seq.current) return;
      // A target that no longer exists (a draft approved meanwhile): fall back to the main model.
      if (ref !== 'main') {
        try {
          const { list, ws } = await openTarget(backend, 'main');
          wsRef.current = ws;
          setState((s) => ({ target: 'main', list, ws, rev: s.rev + 1, loading: false, error: messageOf(e) }));
          return;
        } catch { /* reported below */ }
      }
      setState((s) => ({ ...s, loading: false, error: messageOf(e) }));
    }
  }, [backend]);

  useEffect(() => {
    wsRef.current = null;
    setState({ target: initial, list: null, ws: null, rev: 0, loading: backend !== null, error: null });
    if (backend !== null) void load(initial);
    // `initial` only matters when the backend changes.
  }, [backend, load]);

  const touch = useCallback(() => {
    const ws = wsRef.current;
    if (ws === null) return;
    setState((s) => {
      if (ws.ref !== s.target && backend !== null) {
        // The agent (or the person) opened a draft: list it.
        void backend.review.versions().then((list) => setState((x) => ({ ...x, list }))).catch(() => undefined);
      }
      return { ...s, target: ws.ref, rev: s.rev + 1 };
    });
  }, [backend]);

  const command = useCallback(async (name: string, input: unknown): Promise<ChangeSet> => {
    const ws = wsRef.current;
    if (ws === null) throw new AgentError('E-STATE', 'no project is open');
    try {
      return await runCommand(ws, name, input);
    } finally {
      touch();
    }
  }, [touch]);

  const startDraft = useCallback(async (title: string) => {
    const ws = wsRef.current;
    if (ws === null) return;
    await ws.createDraft(title);
    touch();
  }, [touch]);

  return {
    ...state,
    open: load,
    refresh: async (next?: string) => load(next ?? wsRef.current?.ref ?? state.target),
    touch,
    command,
    startDraft,
  };
}
