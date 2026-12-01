/**
 * Build mode editors over catalog objects, and the exploration panels. Every save is one command
 * of the agent's command layer (`upsert_rule`, `upsert_entity`, `upsert_state_machine`,
 * `upsert_scenario`): validated against the model, refused with the reason, applied at once on a
 * working model or staged in a draft (then explained before it is applied). No second write path.
 */
import { useEffect, useMemo, useState } from 'react';
import { catalogIndex, explainLifecycle, explainRule, readRaw, type Files } from '@bizmodel/agent';
import { expressionRefs, ExpressionError, FIELD_TYPES, FUNCTIONS, OUTCOMES, parseExpression, RULE_KINDS } from '@bizmodel/model';
import { Icon } from '../Icon';
import { W } from '../words';
import { CommandFeedback, useCommand, useEditing } from './editing';

type Raw = Record<string, unknown>;

/** The raw JSON of catalog object `id` in `files`. */
export function rawObject(files: Files, id: string): Raw | undefined {
  const path = catalogIndex(files).get(id);
  return path === undefined ? undefined : readRaw(files, path);
}

const names = (files: Files, type: string): { id: string; name: string }[] =>
  [...catalogIndex(files).entries()].filter(([, p]) => p.startsWith(`catalog/${type}/`)).map(([id]) => ({ id, name: String(rawObject(files, id)?.['name'] ?? id) }));

/* ------------------------------------------------------------------ live expression check */

export interface ExpressionCheck {
  readonly ok: boolean;
  readonly message: string;
  readonly reads: readonly string[];
  readonly uses: readonly string[];
}

/** Parses an expression and checks what it names against the model, as `upsert_rule` will. */
export function checkExpressionLive(expr: string, files: Files, self?: string): ExpressionCheck {
  try {
    const ast = parseExpression(expr);
    const refs = expressionRefs(ast);
    const index = catalogIndex(files);
    for (const fn of refs.functions) if (!FUNCTIONS.includes(fn)) return { ok: false, message: W.build.unknownFunction(fn), reads: [], uses: [] };
    for (const n of refs.names) if (!['case', 'record', 'it', 'result'].includes(n)) return { ok: false, message: W.build.unknownName(n), reads: [], uses: [] };
    const uses: string[] = [];
    for (const id of refs.ids) {
      const path = index.get(id);
      if (id !== self && (path === undefined || !/^catalog\/(rule|entity)\//.test(path))) return { ok: false, message: W.build.unknownRef(id), reads: [], uses: [] };
      uses.push(String(rawObject(files, id)?.['name'] ?? id));
    }
    return { ok: true, message: W.build.expressionOk, reads: refs.caseFields.map((f) => `case.${f}`), uses };
  } catch (e) {
    return { ok: false, message: e instanceof ExpressionError ? `${e.code}: ${e.message}` : String(e), reads: [], uses: [] };
  }
}

function ExpressionField({ value, onChange, files, self }: { value: string; onChange: (v: string) => void; files: Files; self?: string }): React.JSX.Element {
  const check = useMemo(() => checkExpressionLive(value, files, self), [value, files, self]);
  return (
    <div className="ws-expr">
      <label className="ws-label">{W.build.expression}
        <textarea className="ws-input ws-mono" rows={2} value={value} spellCheck={false} aria-invalid={!check.ok}
          aria-describedby="ws-expr-check" onChange={(e) => onChange(e.currentTarget.value)} />
      </label>
      <p id="ws-expr-check" className="ws-small ws-expr-check" data-ok={String(check.ok)} role="status">
        <Icon name={check.ok ? 'check' : 'alert'} />
        <span>{check.message}{check.reads.length > 0 && ` · ${W.build.reads(check.reads.join(', '))}`}{check.uses.length > 0 && ` · ${W.build.uses(check.uses.join(', '))}`}</span>
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ rule */

export function RuleEditor({ id, onDone }: { id: string; onDone: () => void }): React.JSX.Element | null {
  const editing = useEditing();
  const files = editing?.ws?.view() ?? {};
  const raw = rawObject(files, id);
  const [name, setName] = useState(String(raw?.['name'] ?? ''));
  const [kind, setKind] = useState(String(raw?.['kind'] ?? 'condition'));
  const [expression, setExpression] = useState(String(raw?.['expression'] ?? ''));
  const [explanation, setExplanation] = useState(String(raw?.['explanation'] ?? ''));
  const [rationale, setRationale] = useState(String(raw?.['rationale'] ?? ''));
  const cmd = useCommand();
  if (raw === undefined || editing === null) return null;
  const valid = checkExpressionLive(expression, files, id).ok && name.trim() !== '';
  return (
    <form className="ws-form ws-editor-form" aria-label={W.build.edit}
      onSubmit={(e) => {
        e.preventDefault();
        void cmd.run('upsert_rule', {
          id, name: name.trim(), kind, expression,
          ...(explanation.trim() === '' ? {} : { explanation: explanation.trim() }),
          ...(rationale.trim() === '' ? {} : { rationale: rationale.trim() }),
        }).then((c) => { if (c !== null) onDone(); });
      }}>
      <label className="ws-label">{W.build.name}<input className="ws-input" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={200} /></label>
      <label className="ws-label">{W.build.kind}
        <select className="ws-input" value={kind} onChange={(e) => setKind(e.currentTarget.value)}>
          {RULE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </label>
      <ExpressionField value={expression} onChange={setExpression} files={files} self={id} />
      <label className="ws-label">{W.build.description}<textarea className="ws-input" rows={2} value={explanation} onChange={(e) => setExplanation(e.currentTarget.value)} /></label>
      <label className="ws-label">{W.build.rationale}<textarea className="ws-input" rows={2} value={rationale} onChange={(e) => setRationale(e.currentTarget.value)} /></label>
      <CommandFeedback problem={cmd.problem} done={cmd.done} />
      <div className="ws-row">
        <button type="submit" className="ws-button ws-primary" disabled={!valid || cmd.busy}>{cmd.busy ? W.build.saving : W.build.save}</button>
        <button type="button" className="ws-button ws-quiet" onClick={onDone}>{W.build.cancel}</button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ entity fields */

interface FieldRow { key: string; name: string; type: string; required: boolean; unique: boolean; reference: string; values: string; isNew: boolean }

function rowOf(f: Raw): FieldRow {
  const ref = f['reference'] as { entity?: string } | undefined;
  return {
    key: String(f['key'] ?? ''), name: String(f['name'] ?? ''), type: String(f['type'] ?? 'text'),
    required: f['required'] === true, unique: f['unique'] === true,
    reference: ref?.entity ?? '', values: Array.isArray(f['values']) ? (f['values'] as string[]).join(', ') : '', isNew: false,
  };
}

function fieldOf(r: FieldRow, original: Raw | undefined): Raw {
  const out: Raw = { ...(original ?? {}), key: r.key.trim(), type: r.type, required: r.required, unique: r.unique };
  if (r.name.trim() !== '') out['name'] = r.name.trim(); else delete out['name'];
  if (r.type === 'reference') out['reference'] = { ...((original?.['reference'] as Raw | undefined) ?? {}), entity: r.reference };
  else delete out['reference'];
  if (r.type === 'enum') out['values'] = r.values.split(',').map((v) => v.trim()).filter((v) => v !== '');
  else delete out['values'];
  return out;
}

export function EntityFieldsEditor({ id, onDone }: { id: string; onDone: () => void }): React.JSX.Element | null {
  const editing = useEditing();
  const files = editing?.ws?.view() ?? {};
  const raw = rawObject(files, id);
  const original = useMemo(() => ((raw?.['fields'] as Raw[] | undefined) ?? []), [raw]);
  const [rows, setRows] = useState<FieldRow[]>(() => original.map(rowOf));
  const cmd = useCommand();
  if (raw === undefined || editing === null) return null;
  const entities = names(files, 'entity');
  const set = (i: number, patch: Partial<FieldRow>): void => setRows((all) => all.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const save = (): void => {
    const keys = new Set(rows.map((r) => r.key.trim()));
    const removeFields = original.map((f) => String(f['key'])).filter((k) => !keys.has(k));
    const fields = rows.map((r) => fieldOf(r, original.find((f) => f['key'] === r.key.trim())));
    void cmd.run('upsert_entity', { id, fields, ...(removeFields.length === 0 ? {} : { removeFields }) }).then((c) => { if (c !== null) onDone(); });
  };
  return (
    <form className="ws-form ws-editor-form" aria-label={W.build.fields} onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="ws-field-rows" role="table" aria-label={W.build.fields}>
        {rows.map((r, i) => (
          <div key={i} className="ws-field-row" role="row">
            <label className="ws-label ws-compact">{W.build.fieldKey}
              <input className="ws-input ws-mono" value={r.key} readOnly={!r.isNew} onChange={(e) => set(i, { key: e.currentTarget.value })} />
            </label>
            <label className="ws-label ws-compact">{W.build.fieldName}
              <input className="ws-input" value={r.name} onChange={(e) => set(i, { name: e.currentTarget.value })} />
            </label>
            <label className="ws-label ws-compact">{W.build.fieldType}
              <select className="ws-input" value={r.type} onChange={(e) => set(i, { type: e.currentTarget.value })}>
                {FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            {r.type === 'reference' && (
              <label className="ws-label ws-compact">{W.build.references}
                <select className="ws-input" value={r.reference} onChange={(e) => set(i, { reference: e.currentTarget.value })}>
                  <option value="" />
                  {entities.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            )}
            {r.type === 'enum' && (
              <label className="ws-label ws-compact">{W.build.enumValues}
                <input className="ws-input" value={r.values} onChange={(e) => set(i, { values: e.currentTarget.value })} />
              </label>
            )}
            <label className="ws-check"><input type="checkbox" checked={r.required} onChange={(e) => set(i, { required: e.currentTarget.checked })} />{W.build.required}</label>
            <label className="ws-check"><input type="checkbox" checked={r.unique} onChange={(e) => set(i, { unique: e.currentTarget.checked })} />{W.build.unique}</label>
            <button type="button" className="ws-icon-button" aria-label={W.build.removeField(r.name || r.key)} title={W.build.removeField(r.name || r.key)}
              onClick={() => setRows((all) => all.filter((_, n) => n !== i))}><Icon name="close" /></button>
          </div>
        ))}
      </div>
      <button type="button" className="ws-button ws-quiet" onClick={() => setRows((all) => [...all, { key: '', name: '', type: 'text', required: false, unique: false, reference: '', values: '', isNew: true }])}>
        <Icon name="plus" />{W.build.addField}
      </button>
      <CommandFeedback problem={cmd.problem} done={cmd.done} />
      <div className="ws-row">
        <button type="submit" className="ws-button ws-primary" disabled={cmd.busy || rows.some((r) => r.key.trim() === '')}>{cmd.busy ? W.build.saving : W.build.save}</button>
        <button type="button" className="ws-button ws-quiet" onClick={onDone}>{W.build.cancel}</button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ state machine transitions */

interface TransitionRow { id: string; name: string; from: string; to: string; guard: string; isNew: boolean; extraFrom: string[]; original?: Raw }

export function TransitionsEditor({ id, onDone }: { id: string; onDone: () => void }): React.JSX.Element | null {
  const editing = useEditing();
  const files = editing?.ws?.view() ?? {};
  const raw = rawObject(files, id);
  const original = useMemo(() => ((raw?.['transitions'] as Raw[] | undefined) ?? []), [raw]);
  const [rows, setRows] = useState<TransitionRow[]>(() => original.map((t) => {
    const from = (t['from'] as string[] | undefined) ?? [];
    return { id: String(t['id']), name: String(t['name'] ?? ''), from: from[0] ?? '', extraFrom: from.slice(1), to: String(t['to'] ?? ''), guard: String(t['guard'] ?? ''), isNew: false, original: t };
  }));
  const cmd = useCommand();
  if (raw === undefined || editing === null) return null;
  const states = (raw['states'] as string[] | undefined) ?? [];
  const rules = names(files, 'rule');
  const set = (i: number, patch: Partial<TransitionRow>): void => setRows((all) => all.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const save = (): void => {
    const ids = new Set(rows.map((r) => r.id.trim()));
    const removeTransitions = original.map((t) => String(t['id'])).filter((x) => !ids.has(x));
    const transitions = rows.map((r) => {
      const t: Raw = { ...(r.original ?? {}), id: r.id.trim(), from: [r.from, ...r.extraFrom.filter((f) => f !== r.from)], to: r.to };
      if (r.name.trim() !== '') t['name'] = r.name.trim(); else delete t['name'];
      if (r.guard !== '') t['guard'] = r.guard; else delete t['guard'];
      if (!Array.isArray(t['actions'])) t['actions'] = [];
      return t;
    });
    void cmd.run('upsert_state_machine', { id, transitions, ...(removeTransitions.length === 0 ? {} : { removeTransitions }) }).then((c) => { if (c !== null) onDone(); });
  };
  return (
    <form className="ws-form ws-editor-form" aria-label={W.build.transitions} onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="ws-field-rows">
        {rows.map((r, i) => (
          <div key={i} className="ws-field-row">
            <label className="ws-label ws-compact">{W.build.transitionId}
              <input className="ws-input ws-mono" value={r.id} readOnly={!r.isNew} onChange={(e) => set(i, { id: e.currentTarget.value })} />
            </label>
            <label className="ws-label ws-compact">{W.build.name}<input className="ws-input" value={r.name} onChange={(e) => set(i, { name: e.currentTarget.value })} /></label>
            <label className="ws-label ws-compact">{W.build.from}
              <select className="ws-input" value={r.from} onChange={(e) => set(i, { from: e.currentTarget.value })}>
                <option value="" />{states.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className="ws-label ws-compact">{W.build.to}
              <select className="ws-input" value={r.to} onChange={(e) => set(i, { to: e.currentTarget.value })}>
                <option value="" />{states.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className="ws-label ws-compact">{W.build.guard}
              <select className="ws-input" value={r.guard} onChange={(e) => set(i, { guard: e.currentTarget.value })}>
                <option value="">{W.build.noGuard}</option>
                {rules.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </label>
            <button type="button" className="ws-icon-button" aria-label={W.build.removeTransition(r.name || r.id)} title={W.build.removeTransition(r.name || r.id)}
              onClick={() => setRows((all) => all.filter((_, n) => n !== i))}><Icon name="close" /></button>
          </div>
        ))}
      </div>
      <button type="button" className="ws-button ws-quiet" onClick={() => setRows((all) => [...all, { id: '', name: '', from: '', to: '', guard: '', isNew: true, extraFrom: [] }])}>
        <Icon name="plus" />{W.build.addTransition}
      </button>
      <CommandFeedback problem={cmd.problem} done={cmd.done} />
      <div className="ws-row">
        <button type="submit" className="ws-button ws-primary" disabled={cmd.busy || rows.some((r) => r.id.trim() === '' || r.from === '' || r.to === '')}>{cmd.busy ? W.build.saving : W.build.save}</button>
        <button type="button" className="ws-button ws-quiet" onClick={onDone}>{W.build.cancel}</button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ scenarios */

/** `name = value` lines → inputs (values read as JSON when they parse, else as text). */
export function parseInputs(text: string): { inputs: Record<string, unknown>; bad: string | null } {
  const inputs: Record<string, unknown> = {};
  for (const line of text.split('\n').map((l) => l.trim()).filter((l) => l !== '')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m === null) return { inputs, bad: line };
    try { inputs[m[1]!] = JSON.parse(m[2]!); } catch { inputs[m[1]!] = m[2]!; }
  }
  return { inputs, bad: null };
}

const inputsText = (inputs: unknown): string =>
  Object.entries((inputs as Raw | undefined) ?? {}).map(([k, v]) => `${k} = ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');

export function ScenarioEditor({ id, processes, onDone }: { id: string | null; processes: readonly { id: string; name: string }[]; onDone: () => void }): React.JSX.Element | null {
  const editing = useEditing();
  const files = editing?.ws?.view() ?? {};
  const raw = id === null ? undefined : rawObject(files, id);
  const expected = raw?.['expected'] as { outcome?: string; failureCode?: string } | undefined;
  const [name, setName] = useState(String(raw?.['name'] ?? ''));
  const [process, setProcess] = useState(String(raw?.['process'] ?? processes[0]?.id ?? ''));
  const [description, setDescription] = useState(String(raw?.['description'] ?? ''));
  const [inputs, setInputs] = useState(inputsText(raw?.['inputs']));
  const [outcome, setOutcome] = useState(expected?.outcome ?? 'completed');
  const [failureCode, setFailureCode] = useState(expected?.failureCode ?? '');
  const cmd = useCommand();
  if (editing === null || (id !== null && raw === undefined)) return null;
  const parsed = parseInputs(inputs);
  return (
    <form className="ws-form ws-editor-form" aria-label={id === null ? W.build.newScenario : W.build.edit}
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed.bad !== null) return;
        const exp = { ...((raw?.['expected'] as Raw | undefined) ?? {}), outcome } as Raw;
        if (outcome === 'failed' && failureCode.trim() !== '') exp['failureCode'] = failureCode.trim(); else delete exp['failureCode'];
        void cmd.run('upsert_scenario', {
          ...(id === null ? { process } : { id }),
          name: name.trim(),
          ...(description.trim() === '' ? {} : { description: description.trim() }),
          inputs: parsed.inputs,
          expected: exp,
        }).then((c) => { if (c !== null && id === null) onDone(); });
      }}>
      <label className="ws-label">{W.build.name}<input className="ws-input" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={200} /></label>
      {id === null && (
        <label className="ws-label">{W.build.process}
          <select className="ws-input" value={process} onChange={(e) => setProcess(e.currentTarget.value)}>
            {processes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      <label className="ws-label">{W.build.description}<textarea className="ws-input" rows={2} value={description} onChange={(e) => setDescription(e.currentTarget.value)} /></label>
      <label className="ws-label">{W.build.inputs}
        <textarea className="ws-input ws-mono" rows={3} value={inputs} spellCheck={false} aria-invalid={parsed.bad !== null} onChange={(e) => setInputs(e.currentTarget.value)} />
      </label>
      {parsed.bad !== null && <p className="ws-alert ws-small" role="alert">{W.build.badInput(parsed.bad)}</p>}
      <div className="ws-row">
        <label className="ws-label">{W.build.expected}
          <select className="ws-input" value={outcome} onChange={(e) => setOutcome(e.currentTarget.value)}>
            {OUTCOMES.map((o) => <option key={o} value={o}>{W.build.outcomes[o] ?? o}</option>)}
          </select>
        </label>
        {outcome === 'failed' && <label className="ws-label">{W.build.failureCode}<input className="ws-input ws-mono" value={failureCode} onChange={(e) => setFailureCode(e.currentTarget.value)} /></label>}
      </div>
      <CommandFeedback problem={cmd.problem} done={cmd.done} />
      <div className="ws-row">
        <button type="submit" className="ws-button ws-primary" disabled={cmd.busy || name.trim() === '' || parsed.bad !== null || (id === null && process === '')}>{cmd.busy ? W.build.saving : W.build.save}</button>
        {id === null && <button type="button" className="ws-button ws-quiet" onClick={onDone}>{W.build.cancel}</button>}
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ exploration */

function useRead<T>(read: (() => Promise<T>) | null, deps: readonly unknown[]): { value: T | null; error: string | null } {
  const [state, setState] = useState<{ value: T | null; error: string | null }>({ value: null, error: null });
  useEffect(() => {
    if (read === null) return undefined;
    let alive = true;
    read().then((value) => { if (alive) setState({ value, error: null }); }).catch((e: unknown) => { if (alive) setState({ value: null, error: e instanceof Error ? e.message : String(e) }); });
    return () => { alive = false; };
  }, deps);
  return state;
}

interface RuleWhy {
  label: string; says: string | null; why: string | null; provenance: { by?: string; request?: string } | null;
  usedBy: { id: string; kind: string; at: string }[]; notes: { id: string; type: string; status: string; text: string }[]; gap?: string;
}

/** “Why this rule”: what it says, why it exists, where it came from, who uses it, how firm it is. */
export function WhyRule({ id }: { id: string }): React.JSX.Element | null {
  const editing = useEditing();
  const ws = editing?.ws ?? null;
  const { value, error } = useRead<RuleWhy>(ws === null ? null : () => explainRule(ws, id) as Promise<RuleWhy>, [ws, id, editing?.rev]);
  if (ws === null) return null;
  if (error !== null) return <p className="ws-alert">{error}</p>;
  if (value === null) return <p className="ws-loading" role="status">…</p>;
  return (
    <section className="ws-explore" aria-label={W.explore.why}>
      <p><span className="ws-citation-label" data-label={value.label}>{W.assistant.labels[value.label] ?? value.label}</span></p>
      <dl className="ws-facts ws-facts-wide">
        <dt>{W.explore.says}</dt><dd>{value.says ?? '—'}</dd>
        <dt>{W.explore.reason}</dt><dd>{value.why ?? <span className="ws-muted">{W.explore.noReason}</span>}</dd>
        {value.provenance !== null && <><dt>{W.explore.provenance}</dt><dd>{[value.provenance.by, value.provenance.request].filter(Boolean).join(': ')}</dd></>}
        <dt>{W.explore.usedBy}</dt>
        <dd>
          {value.usedBy.length === 0 ? <span className="ws-muted">{W.explore.notUsed}</span> : (
            <span className="ws-chips">
              {value.usedBy.map((u) => (
                <button key={`${u.id}-${u.at}`} type="button" className="ws-chip" onClick={() => editing?.navigate(u.id)} title={u.at}>{u.id}</button>
              ))}
            </span>
          )}
        </dd>
        {value.notes.length > 0 && <><dt>{W.explore.notes}</dt><dd><ul className="ws-plain-list">{value.notes.map((n) => <li key={n.id}>{n.text} <span className="ws-muted">({n.type}, {n.status})</span></li>)}</ul></dd></>}
      </dl>
    </section>
  );
}

interface Lifecycle {
  machine: string | null; note?: string; initial?: string;
  states?: { state: string; terminal: boolean }[];
  transitions?: { id: string; name: string; from: string[]; to: string; guard: { rule: string; says: string | null } | null; sets: string[]; performedBy: string[] }[];
}

/** An entity's lifecycle: states, transitions with their guards, and the processes that perform each. */
export function LifecyclePanel({ entityId }: { entityId: string }): React.JSX.Element | null {
  const editing = useEditing();
  const ws = editing?.ws ?? null;
  const { value, error } = useRead<Lifecycle>(ws === null ? null : () => explainLifecycle(ws, entityId) as Promise<Lifecycle>, [ws, entityId, editing?.rev]);
  if (ws === null) return null;
  if (error !== null) return <p className="ws-alert">{error}</p>;
  if (value === null) return <p className="ws-loading" role="status">…</p>;
  if (value.machine === null) return <p className="ws-muted">{W.explore.noLifecycle}</p>;
  const files = ws.view();
  const ruleName = (rid: string): string => String(rawObject(files, rid)?.['name'] ?? rid);
  return (
    <section className="ws-explore" aria-label={W.explore.lifecycle}>
      <p className="ws-muted ws-small">{W.explore.initial} <strong>{value.initial}</strong> · {W.explore.terminal}: {(value.states ?? []).filter((s) => s.terminal).map((s) => s.state).join(', ') || '—'}</p>
      <ol className="ws-plain-list ws-lifecycle">
        {(value.transitions ?? []).map((t) => (
          <li key={t.id} className="ws-lifecycle-row">
            <span className="ws-lifecycle-move"><code className="ws-id">{t.from.join(' | ')}</code> → <code className="ws-id">{t.to}</code></span>
            <strong>{t.name}</strong>
            {t.guard !== null && (
              <button type="button" className="ws-chip" onClick={() => editing?.navigate(t.guard!.rule)}>{W.explore.guard(ruleName(t.guard.rule))}</button>
            )}
            <span className="ws-muted ws-small">{W.explore.performedBy}:</span>
            {t.performedBy.length === 0 ? <span className="ws-muted ws-small">{W.explore.notPerformed}</span> : t.performedBy.map((p) => (
              <button key={p} type="button" className="ws-chip" onClick={() => editing?.navigate(p.split('#')[0]!)}>{p.split('#')[0]}</button>
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}
