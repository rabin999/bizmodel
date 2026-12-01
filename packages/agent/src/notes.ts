/**
 * Assumptions and open decisions as model objects (EXT-01). They are v3 catalog objects of two new
 * types, `catalog/assumption/<id>.json` and `catalog/decision/<id>.json`: additive, since a
 * version 3 reader keeps catalog types it does not interpret (`@bizmodel/exec` lists them in
 * `model.foreign`), and collab versions, diffs and merges them like any catalog object. They
 * carry no behaviour; the engine never reads them.
 */
import { z } from 'zod';
import { catalogPathParts, Id, MODEL_FORMAT, serializeCatalogObject } from '@bizmodel/model';

const envelope = {
  id: Id,
  name: z.string().refine((s) => s.trim().length > 0, 'must not be empty'),
  description: z.string().optional(),
  revision: z.int().min(1),
  modelFormat: z.literal(MODEL_FORMAT),
  /** Owning module, when the note is about one module. */
  module: Id.optional(),
  /** Ids of the objects (or processes) the note is about. */
  about: z.array(z.string().min(1).max(100)).default([]),
};

export const ASSUMPTION_STATUSES = ['open', 'confirmed', 'rejected'] as const;
export const DECISION_STATUSES = ['open', 'resolved'] as const;

export const AssumptionSchema = z.looseObject({
  type: z.literal('assumption'),
  ...envelope,
  /** What was assumed, in plain words. */
  statement: z.string().min(1).max(2000),
  /** `open` until the person confirms or rejects it. */
  status: z.enum(ASSUMPTION_STATUSES).default('open'),
});

export const DecisionSchema = z
  .looseObject({
    type: z.literal('decision'),
    ...envelope,
    /** The question the model cannot answer by itself. */
    question: z.string().min(1).max(2000),
    options: z.array(z.string().min(1).max(500)).default([]),
    status: z.enum(DECISION_STATUSES).default('open'),
    /** What was decided (required once resolved). */
    resolution: z.string().max(2000).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.status === 'resolved' && (d.resolution === undefined || d.resolution.trim() === '')) {
      ctx.addIssue({ code: 'custom', message: 'a resolved decision needs its resolution', path: ['resolution'] });
    }
  });

export type AssumptionObject = z.output<typeof AssumptionSchema>;
export type DecisionObject = z.output<typeof DecisionSchema>;
export type NoteObject = AssumptionObject | DecisionObject;

export const NOTE_TYPES = ['assumption', 'decision'] as const;

/** The assumptions and decisions among `files` (unreadable ones are skipped; validation is the command's job). */
export function readNotes(files: Readonly<Record<string, string>>): NoteObject[] {
  const out: NoteObject[] = [];
  for (const path of Object.keys(files).sort()) {
    const parts = catalogPathParts(path);
    if (parts === undefined || (parts.type !== 'assumption' && parts.type !== 'decision')) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(files[path]!);
    } catch {
      continue;
    }
    const r = (parts.type === 'assumption' ? AssumptionSchema : DecisionSchema).safeParse(raw);
    if (r.success && r.data.id === parts.id) out.push(r.data as NoteObject);
  }
  return out;
}

export function serializeNote(note: NoteObject): string {
  return serializeCatalogObject(note);
}
