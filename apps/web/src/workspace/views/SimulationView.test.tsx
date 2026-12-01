// @vitest-environment jsdom
// Business simulation against a scripted engine with the planned `createRun` API: run, play,
// pause, step, reset, the timeline in plain language, the step inspector and the edge cases.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { proyectoDeEjemplo } from '../../ejemplos';
import { en as T } from '../../strings.en';
import { ViewKindContext } from '../common';
import { toWorkspaceProject, type BusinessProject } from '../data';
import { button, click, installReactFlowShims, mount, settle, type, type Mounted } from '../testing/dom';
import { FAILING_TRACE, fakeEngine, MODEL, TRACE } from '../testing/fixtures';
import { PLAY_INTERVAL, SimulationView } from './SimulationView';

beforeAll(installReactFlowShims);
let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; vi.useRealTimers(); });

const business: BusinessProject = { model: MODEL };
const processes = toWorkspaceProject(proyectoDeEjemplo('pedido')).processes.map((p) => ({ ...p, id: 'sale' }));
const steps = (host: HTMLElement): string[] => [...host.querySelectorAll('.ws-step')].map((s) => s.textContent ?? '');

describe('simulation view', () => {
  it('without the business engine it says so and offers the Advanced operational simulation', async () => {
    const open = vi.fn();
    m = await mount(<SimulationView engine={null} business={null} processes={processes} onOpenAdvanced={open} />);
    expect(m.host.textContent).toContain(T.ws.sim.unavailableTitle);
    await click(button(m.host, T.ws.openAdvanced));
    expect(open).toHaveBeenCalledOnce();
  });

  it('with no scenario it says there are none', async () => {
    m = await mount(<SimulationView engine={fakeEngine()} business={{ model: { ...MODEL, scenarios: [] } }} processes={processes} onOpenAdvanced={() => {}} />);
    expect(m.host.textContent).toContain(T.ws.sim.noScenariosTitle);
  });

  it('steps one at a time, tells the story, and ends with the outcome and the records', async () => {
    const engine = fakeEngine();
    m = await mount(<SimulationView engine={engine} business={business} processes={processes} onOpenAdvanced={() => {}} />);
    expect(m.host.textContent).toContain(T.ws.sim.notStarted);
    await type(m.host.querySelector('.ws-inputs input'), '3000.50');
    await click(button(m.host, T.ws.sim.step));
    expect(engine.runs[0]!.values).toEqual({ amount: '3000.50', express: false });
    expect(steps(m.host)).toEqual(['1.Dealer submitted a sale']);
    // The inspector shows the selected step's data changes, before → after.
    expect(m.host.querySelector('.ws-inspector')?.textContent).toContain(T.ws.sim.fieldOf('amount', 'Sale'));
    expect(m.host.querySelector('.ws-after')?.textContent).toBe('2500.00');
    expect(m.host.querySelector('.ws-before')?.textContent).toBe(T.ws.sim.emptyValue);
    await click(button(m.host, T.ws.sim.step));
    expect(m.host.querySelector('.ws-inspector')?.textContent).toContain(T.ws.sim.decided('Is the sale above 10,000?', 'No'));
    await click(button(m.host, T.ws.sim.toEnd));
    expect(steps(m.host)).toHaveLength(4);
    expect(m.host.querySelector('.ws-outcome')?.textContent).toBe(T.ws.sim.ended(T.ws.sim.outcomes.completed, 'Sale recorded'));
    expect(m.host.textContent).toContain(T.ws.sim.records);
    expect(button(m.host, T.ws.sim.step)?.disabled).toBe(true);
    // Clicking an earlier step shows what it did: a simulated external action.
    await click(m.host.querySelectorAll('.ws-step')[2]);
    const inspector = m.host.querySelector('.ws-inspector')?.textContent ?? '';
    expect(inspector).toContain(T.ws.sim.simulated);
    expect(inspector).toContain(T.ws.sim.externalOn('Send email', 'Mail'));
    expect(m.host.querySelectorAll('.ws-step')[2]?.getAttribute('aria-current')).toBe('step');
    // Reset clears the run.
    await click(button(m.host, T.ws.sim.reset));
    expect(steps(m.host)).toEqual([]);
  });

  it('Run scenario plays it on its own; Pause stops; Play goes on', async () => {
    vi.useFakeTimers();
    m = await mount(<SimulationView engine={fakeEngine()} business={business} processes={processes} onOpenAdvanced={() => {}} />);
    await click(button(m.host, T.ws.sim.run));
    expect(steps(m.host)).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(PLAY_INTERVAL); });
    expect(steps(m.host)).toHaveLength(2);
    await click(button(m.host, T.ws.sim.pause));
    await act(async () => { vi.advanceTimersByTime(PLAY_INTERVAL * 3); });
    expect(steps(m.host)).toHaveLength(2);
    await click(button(m.host, T.ws.sim.play));
    await act(async () => { vi.advanceTimersByTime(PLAY_INTERVAL * 5); });
    expect(steps(m.host)).toHaveLength(4);
    expect(button(m.host, T.ws.sim.play)?.disabled).toBe(true);
  });

  it('a failure inside a called process is shown indented, in red words, with its reason', async () => {
    m = await mount(<SimulationView engine={fakeEngine({ trace: FAILING_TRACE, status: 'failed' })} business={business} processes={processes} onOpenAdvanced={() => {}} />);
    await click(button(m.host, T.ws.sim.toEnd));
    const last = m.host.querySelectorAll('.ws-step')[1] as HTMLElement;
    expect(last.dataset['failed']).toBe('true');
    expect((last.parentElement as HTMLElement).style.paddingInlineStart).toBe('14px');
    expect(m.host.querySelector('.ws-inspector [role="alert"]')?.textContent).toContain('A suspended dealer cannot create a sale');
    expect(m.host.textContent).toContain(T.ws.sim.inside('Check dealer'));
    expect(m.host.querySelector('.ws-outcome')?.getAttribute('data-status')).toBe('failed');
  });

  it('the technical view adds frames, ids and raw requests', async () => {
    m = await mount(<ViewKindContext.Provider value="technical"><SimulationView engine={fakeEngine()} business={business} processes={processes} onOpenAdvanced={() => {}} /></ViewKindContext.Provider>);
    await click(button(m.host, T.ws.sim.toEnd));
    await click(m.host.querySelectorAll('.ws-step')[2]);
    const inspector = m.host.querySelector('.ws-inspector')?.textContent ?? '';
    expect(inspector).toContain('sale › Task_1');
    expect(inspector).toContain('dealer@example.test');
  });

  it('a scenario the engine refuses says why', async () => {
    m = await mount(<SimulationView engine={fakeEngine({ refuse: 'amount must be a number' })} business={business} processes={processes} onOpenAdvanced={() => {}} />);
    await click(button(m.host, T.ws.sim.step));
    expect(m.host.querySelector('[role="alert"]')?.textContent).toBe(T.ws.sim.refused('amount must be a number'));
  });

  it('switching scenario starts over with that scenario\'s inputs', async () => {
    m = await mount(<SimulationView engine={fakeEngine()} business={business} processes={processes} onOpenAdvanced={() => {}} />);
    await click(button(m.host, T.ws.sim.step));
    await type(m.host.querySelector('select'), 'scenario-none');
    expect(steps(m.host)).toEqual([]);
    expect(m.host.querySelector('.ws-inputs')).toBeNull();
    await settle();
  });

  it('a very long trace stays a list you can scroll and pick from', async () => {
    const long = Array.from({ length: 600 }, (_, i) => ({ ...TRACE[0]!, step: i + 1, description: `Step number ${i + 1}` }));
    m = await mount(<SimulationView engine={fakeEngine({ trace: long })} business={business} processes={processes} onOpenAdvanced={() => {}} />);
    await click(button(m.host, T.ws.sim.toEnd));
    expect(m.host.querySelectorAll('.ws-step')).toHaveLength(600);
    expect(m.host.querySelector('.ws-step[aria-current="step"]')?.textContent).toBe('600.Step number 600');
    await click(m.host.querySelectorAll('.ws-step')[299]);
    expect(m.host.querySelector('.ws-inspector')?.textContent).toContain(T.ws.sim.stepTitle(300, 'Sale started'));
  });
});
