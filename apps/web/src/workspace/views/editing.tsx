/**
 * What the model views need to edit and explore a business project: the agent workspace of the
 * revision on screen and the one command layer. Given through context so the views stay plain;
 * without it (legacy projects, tests of the plain views) they are read-only.
 */
import { createContext, useContext, useState } from 'react';
import type { AgentWorkspace, ChangeSet } from '@bizmodel/agent';
import { W } from '../words';

export interface ModelEditing {
  readonly ws: AgentWorkspace | null;
  /** Edits are allowed: Build mode, an editable revision, a role that edits. */
  readonly canEdit: boolean;
  /** Runs one command of the command layer (validated against the model; refused with a reason). */
  command(name: string, input: unknown): Promise<ChangeSet>;
  /** Open an object, a process (`process-…` id or slug) or a module. */
  navigate(id: string): void;
  /** Bumped on every change, so derived reads refresh. */
  readonly rev: number;
}

export const ModelEditingContext = createContext<ModelEditing | null>(null);
export const useEditing = (): ModelEditing | null => useContext(ModelEditingContext);

/** Runs commands for a form: busy flag, the refusal (in words) and the last summary. */
export function useCommand(): {
  busy: boolean;
  problem: string | null;
  done: string | null;
  run: (name: string, input: unknown) => Promise<ChangeSet | null>;
  clear: () => void;
} {
  const editing = useEditing();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return {
    busy,
    problem,
    done,
    clear: () => { setProblem(null); setDone(null); },
    run: async (name, input) => {
      if (editing === null) return null;
      setBusy(true);
      setProblem(null);
      setDone(null);
      try {
        const c = await editing.command(name, input);
        const introduced = c.validation.introduced;
        setDone(introduced.length === 0 ? c.summary : `${c.summary} · ${introduced.map((i) => `${i.code}: ${i.message}`).join(' · ')}`);
        return c;
      } catch (e) {
        setProblem(e instanceof Error ? e.message : String(e));
        return null;
      } finally {
        setBusy(false);
      }
    },
  };
}

export function CommandFeedback({ problem, done }: { problem: string | null; done: string | null }): React.JSX.Element | null {
  if (problem !== null) return <p className="ws-alert" role="alert"><strong>{W.build.refused}</strong> {problem}</p>;
  if (done !== null) return <p className="ws-done ws-small" role="status">{done}</p>;
  return null;
}
