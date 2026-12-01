/**
 * Business simulation: one scenario at a time. Pick a scenario, adjust its inputs, Run scenario;
 * then play / pause / step / reset. The diagram highlights the path taken, the timeline tells it in
 * plain language, and a click on a step shows what it changed and why.
 *
 * It runs on the business engine (`createRun`). Without the engine (the running app, until
 * `packages/exec` is merged) it says so and points to the Advanced operational simulation, which
 * is real today.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStrings } from '../../i18n';
import { EmptyState, formatValue, useViewKind } from '../common';
import type { BusinessEngine, BusinessProject, BusinessRun, ProcessItem, RunOutcome, Scenario, ScenarioCheck, ScenarioValues, StoreSnapshot, TraceStep } from '../data';
import { Icon } from '../Icon';
import { FlowView } from './FlowView';

/** Milliseconds between steps while playing. */
export const PLAY_INTERVAL = 900;

interface Props {
  readonly engine: BusinessEngine | null;
  readonly business: BusinessProject | null;
  readonly processes: readonly ProcessItem[];
  readonly onOpenAdvanced: () => void;
  readonly onOpenProcess?: ((processId: string) => void) | undefined;
}

export function SimulationView({ engine, business, processes, onOpenAdvanced, onOpenProcess }: Props): React.JSX.Element {
  const S = useStrings();
  if (engine === null || business === null) {
    return (
      <EmptyState icon="play" title={S.ws.sim.unavailableTitle} text={S.ws.sim.unavailableText}>
        <button type="button" className="ws-button" onClick={onOpenAdvanced}>{S.ws.openAdvanced}</button>
      </EmptyState>
    );
  }
  if (business.model.scenarios.length === 0) {
    return <EmptyState icon="play" title={S.ws.sim.noScenariosTitle} text={S.ws.sim.noScenariosText} />;
  }
  return <Simulator engine={engine} business={business} processes={processes} onOpenProcess={onOpenProcess} />;
}

function initialValues(s: Scenario): Record<string, string | number | boolean> {
  return Object.fromEntries(s.inputs.map((i) => [i.name, i.value]));
}

function Simulator({ engine, business, processes, onOpenProcess }: {
  engine: BusinessEngine; business: BusinessProject; processes: readonly ProcessItem[]; onOpenProcess?: ((id: string) => void) | undefined;
}): React.JSX.Element {
  const S = useStrings();
  const scenarios = business.model.scenarios;
  const [scenarioId, setScenarioId] = useState(scenarios[0]!.id);
  const scenario = scenarios.find((s) => s.id === scenarioId) ?? scenarios[0]!;
  const [values, setValues] = useState<Record<string, string | number | boolean>>(() => initialValues(scenario));
  const run = useRef<BusinessRun | null>(null);
  const [trace, setTrace] = useState<readonly TraceStep[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [outcome, setOutcome] = useState<RunOutcome | null>(null);
  const [snapshot, setSnapshot] = useState<StoreSnapshot | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [check, setCheck] = useState<ScenarioCheck | null>(null);
  /** A process opened from a call card during the run (`null`: follow the selected step). */
  const [peek, setPeek] = useState<string | null>(null);
  const edited = scenario.inputs.some((i) => String(values[i.name] ?? i.value) !== String(i.value));

  const reset = (): void => {
    run.current = null;
    setTrace([]); setSelected(null); setPlaying(false); setOutcome(null); setSnapshot(null); setRunError(null); setCheck(null); setPeek(null);
  };

  /** The run ended: its outcome, the records, and expected against actual for the stored scenario. */
  const finish = (r: BusinessRun): void => {
    setOutcome(r.outcome());
    setSnapshot(r.snapshot());
    if (!edited && engine.checkScenario !== undefined && scenario.expected !== undefined) {
      try { setCheck(engine.checkScenario(business, scenario.id)); } catch { setCheck(null); }
    }
  };

  const pickScenario = (id: string): void => {
    const next = scenarios.find((s) => s.id === id);
    if (next === undefined) return;
    reset();
    setScenarioId(id);
    setValues(initialValues(next));
  };

  /** Starts a run when there is none. `false` when the engine refused the scenario. */
  const ensureRun = (): BusinessRun | null => {
    if (run.current !== null) return run.current;
    try {
      run.current = engine.createRun(business, scenario, values as ScenarioValues);
      return run.current;
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error));
      return null;
    }
  };

  const advance = (): boolean => {
    const r = ensureRun();
    if (r === null) return false;
    const step = r.done ? null : r.step();
    setTrace([...r.trace]);
    if (step !== null) { setSelected(r.trace.length - 1); setPeek(null); }
    if (r.done) {
      finish(r);
      return false;
    }
    return true;
  };

  const runScenario = (): void => { reset(); setPlaying(true); };

  useEffect(() => {
    if (!playing) return undefined;
    if (!advance()) { setPlaying(false); return undefined; }
    const timer = setInterval(() => { if (!advance()) setPlaying(false); }, PLAY_INTERVAL);
    return () => clearInterval(timer);
    // `advance` reads the run from a ref; restarting the timer on every render is not wanted.
  }, [playing]);

  const runToEnd = (): void => {
    const r = ensureRun();
    if (r === null) return;
    setPlaying(false);
    r.runToEnd();
    setTrace([...r.trace]);
    setSelected(r.trace.length - 1);
    setPeek(null);
    finish(r);
  };

  const step = selected === null ? null : trace[selected] ?? null;
  const shown = step ?? trace[trace.length - 1] ?? null;
  const process = useMemo(() => {
    const id = peek ?? shown?.frame.processId ?? scenario.processId;
    return processes.find((p) => p.id === id || p.bpmnId === id) ?? processes.find((p) => p.id === scenario.processId || p.bpmnId === scenario.processId) ?? null;
  }, [peek, shown?.frame.processId, scenario.processId, processes]);
  /** The processes from the scenario's down to the shown step's frame, with the step to go back to. */
  const crumbs = useMemo(() => {
    if (shown === null) return [];
    const at = selected ?? trace.length - 1;
    const out: { depth: number; name: string; index: number }[] = [];
    for (let d = shown.frame.depth; d >= 0; d--) {
      let i = at;
      while (i >= 0 && trace[i]!.frame.depth !== d) i--;
      if (i >= 0) out.unshift({ depth: d, name: trace[i]!.frame.processName, index: i });
    }
    return out;
  }, [trace, selected, shown]);
  const highlight = useMemo(() => {
    if (shown === null || (peek !== null && process !== null && process.id !== shown.frame.processId)) return { visited: [] };
    const upTo = trace.slice(0, (selected ?? trace.length - 1) + 1).filter((t) => t.frame.processId === shown.frame.processId);
    return { visited: upTo.map((t) => t.elementId), current: shown.elementId, failed: shown.failure !== undefined ? shown.elementId : null };
  }, [trace, selected, shown]);

  const done = outcome !== null;
  const started = trace.length > 0;

  return (
    <div className="ws-sim">
      <section className="ws-sim-setup ws-card" aria-label={S.ws.sim.scenario}>
        <label className="ws-label">{S.ws.sim.scenario}
          <select className="ws-input" value={scenario.id} onChange={(e) => pickScenario(e.currentTarget.value)}>
            {scenarios.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        {scenario.description !== undefined && <p className="ws-muted">{scenario.description}</p>}
        {scenario.inputs.length > 0 && (
          <fieldset className="ws-inputs" disabled={started && !done}>
            <legend className="ws-subtitle">{S.ws.sim.inputs}</legend>
            {scenario.inputs.map((input) => (
              <ScenarioField key={input.name} input={input} value={values[input.name] ?? input.value}
                onChange={(v) => { setValues((old) => ({ ...old, [input.name]: v })); if (done) reset(); }} />
            ))}
          </fieldset>
        )}
        <div className="ws-controls" role="toolbar" aria-label={S.ws.sim.controls}>
          <button type="button" className="ws-button ws-primary" onClick={runScenario}><Icon name="play" />{S.ws.sim.run}</button>
          {playing
            ? <button type="button" className="ws-button" onClick={() => setPlaying(false)}><Icon name="pause" />{S.ws.sim.pause}</button>
            : <button type="button" className="ws-button" disabled={done} onClick={() => setPlaying(true)}><Icon name="play" />{S.ws.sim.play}</button>}
          <button type="button" className="ws-button" disabled={done || playing} onClick={() => { advance(); }}><Icon name="step" />{S.ws.sim.step}</button>
          <button type="button" className="ws-button" disabled={done || playing} onClick={runToEnd}>{S.ws.sim.toEnd}</button>
          <button type="button" className="ws-button" disabled={!started && runError === null} onClick={reset}><Icon name="reset" />{S.ws.sim.reset}</button>
        </div>
        {runError !== null && <p className="ws-alert" role="alert">{S.ws.sim.refused(runError)}</p>}
        {scenario.expectedOutcome !== undefined && <p className="ws-muted ws-small">{S.ws.sim.expected(scenario.expectedOutcome)}</p>}
      </section>

      <div className="ws-sim-main">
        <div className="ws-sim-diagram">
          {(crumbs.length > 1 || peek !== null) && (
            <nav className="ws-crumbs" aria-label={S.ws.sim.where}>
              {crumbs.map((c, i) => (
                <span key={c.depth} className="ws-crumb">
                  {i > 0 && <span aria-hidden="true"> › </span>}
                  <button type="button" className="ws-text-button" aria-current={i === crumbs.length - 1 && peek === null ? 'location' : undefined}
                    onClick={() => { setPlaying(false); setPeek(null); setSelected(c.index); }}>{c.name}</button>
                </span>
              ))}
              {peek !== null && process !== null && (
                <span className="ws-crumb"><span aria-hidden="true"> › </span><span>{process.name}</span>
                  <button type="button" className="ws-text-button ws-back" onClick={() => setPeek(null)}>{S.ws.sim.back}</button></span>
              )}
            </nav>
          )}
          {process === null
            ? <EmptyState icon="flow" title={S.ws.sim.noProcess} />
            : <FlowView process={process} processes={processes} editable={false} highlight={highlight}
                onOpenProcess={(id) => { setPlaying(false); setPeek(id); }} />}
        </div>
        <section className="ws-timeline ws-card" aria-label={S.ws.sim.timeline}>
          <h3 className="ws-card-title">{S.ws.sim.timeline}</h3>
          {trace.length === 0
            ? <p className="ws-muted">{S.ws.sim.notStarted}</p>
            : (
              <ol className="ws-steps">
                {trace.map((t, i) => (
                  <li key={t.step} style={{ paddingInlineStart: `${t.frame.depth * 14}px` }}>
                    <button type="button" className="ws-step" aria-current={i === selected ? 'step' : undefined}
                      ref={i === selected ? (el) => { el?.scrollIntoView?.({ block: 'nearest' }); } : undefined}
                      data-failed={t.failure !== undefined ? 'true' : undefined} onClick={() => { setPlaying(false); setSelected(i); }}>
                      <span className="ws-step-number">{t.step}.</span>
                      <span className="ws-step-text">{t.description}</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          {outcome !== null && (
            <p className="ws-outcome" data-status={outcome.status} role="status">
              {S.ws.sim.ended(S.ws.sim.outcomes[outcome.status], outcome.summary)}
            </p>
          )}
          {outcome !== null && edited && scenario.expected !== undefined && <p className="ws-muted ws-small">{S.ws.sim.notCompared}</p>}
          {check !== null && (
            <div className="ws-check-result" data-passed={check.passed ? 'true' : 'false'} role="status">
              <p>{check.passed ? S.ws.sim.asExpected : S.ws.sim.notAsExpected}</p>
              {check.mismatches.length > 0 && <ul className="ws-plain-list">{check.mismatches.map((m) => <li key={m}>{m}</li>)}</ul>}
            </div>
          )}
        </section>
      </div>

      {step !== null && <StepInspector step={step} />}
      {done && snapshot !== null && <SnapshotView snapshot={snapshot} />}
    </div>
  );
}

function ScenarioField({ input, value, onChange }: {
  input: Scenario['inputs'][number]; value: string | number | boolean; onChange: (v: string | number | boolean) => void;
}): React.JSX.Element {
  if (input.type === 'boolean') {
    return (
      <label className="ws-check">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.currentTarget.checked)} />
        {input.label}
      </label>
    );
  }
  if (input.type === 'choice') {
    return (
      <label className="ws-label">{input.label}
        <select className="ws-input" value={String(value)} onChange={(e) => onChange(e.currentTarget.value)}>
          {(input.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      </label>
    );
  }
  return (
    <label className="ws-label">{input.label}
      {/* Numbers stay text: the engine reads them as decimals, never as binary floats. */}
      <input className="ws-input" inputMode={input.type === 'number' ? 'decimal' : undefined} value={String(value)}
        onChange={(e) => onChange(e.currentTarget.value)} />
    </label>
  );
}

export function StepInspector({ step }: { step: TraceStep }): React.JSX.Element {
  const S = useStrings();
  const kind = useViewKind();
  const empty = S.ws.sim.emptyValue;
  return (
    <section className="ws-inspector ws-card" aria-label={S.ws.sim.stepDetails(step.step)}>
      <header className="ws-card-head">
        <h3 className="ws-card-title">{S.ws.sim.stepTitle(step.step, step.elementName)}</h3>
        {kind === 'technical' && <code className="ws-id">{`${step.frame.processId} › ${step.elementId} · ${S.ws.sim.depth(step.frame.depth)}`}</code>}
      </header>
      <p>{step.description}</p>
      {step.frame.depth > 0 && <p className="ws-muted">{S.ws.sim.inside(step.frame.processName)}</p>}

      {step.failure !== undefined && (
        <div className="ws-alert" role="alert">
          <p className="ws-subtitle">{S.ws.sim.failure}</p>
          <p>{step.failure.message}{kind === 'technical' && step.failure.code !== undefined ? ` (${step.failure.code})` : ''}</p>
          {step.failure.rolledBack !== undefined && step.failure.rolledBack > 0 && <p>{S.ws.sim.rolledBack(step.failure.rolledBack)}</p>}
        </div>
      )}

      {step.decision !== undefined && (
        <div className="ws-block">
          <p className="ws-subtitle">{S.ws.sim.decision}</p>
          <p>{S.ws.sim.decided(step.decision.question, step.decision.outcome)}</p>
          <Lines text={step.decision.explanation} />
        </div>
      )}

      {(step.explanation ?? []).length > 0 && (
        <div className="ws-block">
          <p className="ws-subtitle">{S.ws.sim.why}</p>
          <Lines text={step.explanation!.join('\n')} />
        </div>
      )}

      {(step.caseChanges ?? []).length > 0 && (
        <div className="ws-block">
          <p className="ws-subtitle">{S.ws.sim.caseChanges}</p>
          <ul className="ws-changes">
            {step.caseChanges!.map((c) => (
              <li key={c.name}>
                <span className="ws-change-what">{c.name}</span>
                <span className="ws-change-values">
                  <span className="ws-before">{formatValue(c.before, empty)}</span>
                  <span aria-hidden="true"> → </span>
                  <span className="ws-after">{formatValue(c.after, empty)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {step.dataChanges.length > 0 && (
        <div className="ws-block">
          <p className="ws-subtitle">{S.ws.sim.dataChanges}</p>
          <ul className="ws-changes">
            {step.dataChanges.map((c) => (
              <li key={`${c.entity}-${c.recordId}-${c.field}`}>
                <span className="ws-change-what">{kind === 'technical' ? `${c.entity}[${c.recordId}].${c.field}` : S.ws.sim.fieldOf(c.field, c.entity)}</span>
                <span className="ws-change-values">
                  <span className="ws-before">{formatValue(c.before, empty)}</span>
                  <span aria-hidden="true"> → </span>
                  <span className="ws-after">{formatValue(c.after, empty)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {step.stateChanges.length > 0 && (
        <div className="ws-block">
          <p className="ws-subtitle">{S.ws.sim.stateChanges}</p>
          <ul className="ws-plain-list">
            {step.stateChanges.map((c) => (
              <li key={`${c.entity}-${c.recordId}`}>
                {c.from === null ? S.ws.sim.stateNew(c.entity, c.to) : S.ws.sim.stateMoved(c.entity, c.from, c.to)}
                {kind === 'technical' && <code className="ws-id"> {c.recordId}</code>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {step.externalActions.length > 0 && (
        <div className="ws-block">
          <p className="ws-subtitle">{S.ws.sim.external}</p>
          <ul className="ws-plain-list">
            {step.externalActions.map((a) => (
              <li key={a.name}>
                <span className="ws-tag">{S.ws.sim.simulated}</span> {a.system === undefined ? a.name : S.ws.sim.externalOn(a.name, a.system)}
                {kind === 'technical' && (a.request !== undefined || a.response !== undefined) && (
                  <pre className="ws-code">{JSON.stringify({ request: a.request, response: a.response }, null, 2)}</pre>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(step.human ?? []).length > 0 && (
        <div className="ws-block">
          <p className="ws-subtitle">{S.ws.sim.human}</p>
          <ul className="ws-plain-list">
            {step.human!.map((h) => (
              <li key={h.key}><span className="ws-tag">{S.ws.sim.simulated}</span> {h.prompt ?? h.key}: {formatValue(h.response, empty)}</li>
            ))}
          </ul>
        </div>
      )}

      {(step.invariantViolations ?? []).length > 0 && (
        <div className="ws-alert" role="alert">
          <p className="ws-subtitle">{S.ws.sim.invariant}</p>
          <ul>{step.invariantViolations!.map((v) => <li key={v.ruleName + v.message}>{v.message}</li>)}</ul>
        </div>
      )}

      {step.decision === undefined && step.failure === undefined && step.dataChanges.length === 0 && step.stateChanges.length === 0 && step.externalActions.length === 0
        && (step.caseChanges ?? []).length === 0 && (step.human ?? []).length === 0 && (step.explanation ?? []).length === 0 && (
        <p className="ws-muted">{S.ws.sim.nothingChanged}</p>
      )}
    </section>
  );
}

/** Explanation lines (rule evaluations), indentation kept. */
function Lines({ text }: { text: string }): React.JSX.Element | null {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return null;
  return <ul className="ws-lines">{lines.map((l, i) => <li key={i} style={{ paddingInlineStart: `${(l.length - l.trimStart().length) * 4}px` }}>{l.trim()}</li>)}</ul>;
}

function SnapshotView({ snapshot }: { snapshot: StoreSnapshot }): React.JSX.Element {
  const S = useStrings();
  const entries = Object.entries(snapshot);
  return (
    <section className="ws-card" aria-label={S.ws.sim.records}>
      <h3 className="ws-card-title">{S.ws.sim.records}</h3>
      {entries.every(([, rows]) => rows.length === 0)
        ? <p className="ws-muted">{S.ws.sim.noRecords}</p>
        : entries.map(([entity, rows]) => (
          <div key={entity} className="ws-block">
            <p className="ws-subtitle">{S.ws.sim.recordsOf(entity, rows.length)}</p>
            <ul className="ws-plain-list">
              {rows.map((r, i) => (
                <li key={i} className="ws-record">
                  {Object.entries(r).map(([k, v]) => <span key={k} className="ws-tag">{`${k}: ${formatValue(v, S.ws.sim.emptyValue)}`}</span>)}
                </li>
              ))}
            </ul>
          </div>
        ))}
    </section>
  );
}
