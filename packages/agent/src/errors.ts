/**
 * Errors of the agent's command and tool layer. Every refusal has a stable code and a plain
 * message; tool calls return them to the model as data (`{ ok: false, error }`), never throw past
 * the loop.
 */
import type { z } from 'zod';

export type AgentErrorCode =
  /** The input does not match the command's schema, or names something that does not exist. */
  | 'E-INPUT'
  /** The target is an approved version (or the main model with approved versions): create a draft first. */
  | 'E-IMMUTABLE'
  /** The operation is not possible in the current state (nothing staged, not explained, explained content changed…). */
  | 'E-STATE'
  /** The change would leave the project unreadable (schema, JSON, manifest). Nothing was applied. */
  | 'E-INVALID-CHANGE'
  /** The person did not confirm the change set. */
  | 'E-NOT-CONFIRMED'
  | 'E-UNKNOWN-TOOL'
  | 'E-NOT-FOUND'
  /** The AI provider failed (network, HTTP error, malformed reply). */
  | 'E-PROVIDER';

export class AgentError extends Error {
  override readonly name = 'AgentError';
  constructor(
    readonly code: AgentErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** A zod failure as one readable line per issue (at most 8). */
export function zodMessage(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((i) => `${i.path.length === 0 ? '(input)' : i.path.join('.')}: ${i.message}`)
    .join('; ');
}

/** Parses `input` with `schema` or throws `E-INPUT` naming every problem. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown, what: string): z.output<S> {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw new AgentError('E-INPUT', `${what}: ${zodMessage(r.error)}`);
  return r.data;
}
