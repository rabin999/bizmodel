/**
 * Timers on the simulated clock, event-based gateways, standard loops, multi-instance, messages
 * between processes and compensation (ADR-0010).
 */
import { describe, expect, it } from 'vitest';
import { createRun, RunSetupError, validateProject, type BusinessModel, type RunInput, type RunResult } from '../src/index.js';
import { binding, flow, mod, obj, project, rule, scenario, userEntity, type ProcessSpec } from './helpers.js';

const start = (id = 'S') => `<bpmn:startEvent id="${id}" />`;
const end = (id = 'E') => `<bpmn:endEvent id="${id}" />`;
const task = (id: string, name = id, attrs = '') => `<bpmn:task id="${id}" name="${name}"${attrs} />`;
const timer = (id: string, inner = '') => `<bpmn:intermediateCatchEvent id="${id}"><bpmn:timerEventDefinition>${inner}</bpmn:timerEventDefinition></bpmn:intermediateCatchEvent>`;
const boundaryTimer = (id: string, host: string, interrupting = true) =>
  `<bpmn:boundaryEvent id="${id}" attachedToRef="${host}"${interrupting ? '' : ' cancelActivity="false"'}><bpmn:timerEventDefinition /></bpmn:boundaryEvent>`;
const messageCatch = (id: string, ref = '') => `<bpmn:intermediateCatchEvent id="${id}"><bpmn:messageEventDefinition${ref ? ` messageRef="${ref}"` : ''} /></bpmn:intermediateCatchEvent>`;
const messageThrow = (id: string) => `<bpmn:intermediateThrowEvent id="${id}"><bpmn:messageEventDefinition /></bpmn:intermediateThrowEvent>`;
const messageStart = (id: string) => `<bpmn:startEvent id="${id}"><bpmn:messageEventDefinition /></bpmn:startEvent>`;
const calc = (as: string, expression: string) => ({ actions: [{ kind: 'calculate', as, expression }] });
const chain = (...ids: string[]) => ids.slice(1).map((to, i) => flow(ids[i]!, to));

function run(model: BusinessModel, what: string | RunInput): RunResult {
  return createRun(model, what).runToEnd();
}

/** Runs twice and checks the bytes are identical, then returns the result. */
function runTwice(model: BusinessModel, what: string | RunInput): RunResult {
  const a = run(model, what);
  const b = run(model, what);
  expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  return a;
}

const one = (body: string[], objects: Record<string, unknown>[], roots?: string): Promise<BusinessModel> =>
  project([{ id: 'process-p', bpmn: 'P', body: body.join('\n'), ...(roots === undefined ? {} : { roots }) }], [mod('module-a'), ...objects]);

const codes = (m: BusinessModel) => validateProject(m, { explore: false }).issues.map((i) => i.code);

describe('timers on the simulated clock', () => {
  it('a timer bound to a duration waits on the clock, not for real, and the trace records the times', async () => {
    const m = await one([start(), timer('T'), task('A'), end(), ...chain('S', 'T', 'A', 'E')], [binding('process-p', { elements: { T: { timer: { duration: 'P2DT3H' } }, A: calc('a', '1') } })]);
    const r = runTwice(m, { process: 'process-p', startAt: '2026-03-01T09:00:00Z' });
    expect(r.outcome).toBe('completed');
    expect(r.clock).toEqual({ start: '2026-03-01T09:00:00Z', end: '2026-03-03T12:00:00Z' });
    const armed = r.trace.find((s) => s.kind === 'wait')!;
    expect(armed.at).toBe('2026-03-01T09:00:00Z');
    expect(armed.description).toContain('waits until 2026-03-03T12:00:00Z');
    const fired = r.trace.find((s) => s.kind === 'event' && s.element.id === 'T')!;
    expect(fired.at).toBe('2026-03-03T12:00:00Z');
    expect(r.visited.filter((v) => v === 'T')).toHaveLength(1);
  });

  it('reads timeDuration and timeDate from the BPMN when the binding gives none', async () => {
    const m = await one(
      [start(), timer('T1', '<bpmn:timeDuration xsi:type="bpmn:tFormalExpression">PT90M</bpmn:timeDuration>'), timer('T2', '<bpmn:timeDate>2000-01-02T00:00:00Z</bpmn:timeDate>'), end(), ...chain('S', 'T1', 'T2', 'E')],
      [],
    );
    const r = run(m, { process: 'process-p' });
    expect(r.trace.find((s) => s.element.id === 'T1' && s.kind === 'event')!.at).toBe('2000-01-01T01:30:00Z');
    expect(r.clock!.end).toBe('2000-01-02T00:00:00Z');
  });

  it('a timer date from case data, and a date already passed fires at once', async () => {
    const m = await one([start(), timer('T'), end(), ...chain('S', 'T', 'E')], [binding('process-p', { elements: { T: { timer: { date: 'case.due' } } } })]);
    expect(run(m, { process: 'process-p', inputs: { due: '2000-01-05T00:00:00Z' } }).clock!.end).toBe('2000-01-05T00:00:00Z');
    const past = run(m, { process: 'process-p', startAt: '2001-01-01T00:00:00Z', inputs: { due: '2000-01-05T00:00:00Z' } });
    expect(past.clock!.end).toBe('2001-01-01T00:00:00Z');
    const bad = run(m, { process: 'process-p', inputs: { due: 'next week' } });
    expect(bad.failure!.code).toBe('E-TIMER-DEFINITION');
  });

  describe('boundary timers', () => {
    const deadline = (interrupting: boolean) =>
      one(
        [start(), task('Confirm'), boundaryTimer('Late', 'Confirm', interrupting), task('Done'), task('Chase'), end(), end('E2'), ...chain('S', 'Confirm', 'Done', 'E'), ...chain('Late', 'Chase', 'E2')],
        [binding('process-p', { elements: { Confirm: calc('confirmed', 'true'), Late: { timer: { duration: 'P7D' } }, Chase: calc('chased', 'true') } })],
      );

    it('interrupting: the deadline passes before the task ends, so the task is cancelled and its actions never run', async () => {
      const r = runTwice(await deadline(true), { process: 'process-p', durations: { Confirm: ['P10D'] } });
      expect(r.outcome).toBe('completed');
      expect(r.visited).toContain('Late');
      expect(r.visited).not.toContain('Confirm');
      expect(r.visited).not.toContain('Done');
      expect(r.case).toEqual({ chased: true });
      expect(r.clock!.end).toBe('2000-01-08T00:00:00Z');
      expect(r.trace.find((s) => s.element.id === 'Late')!.description).toContain('is interrupted');
    });

    it('the task ends first: the deadline is disarmed', async () => {
      const r = run(await deadline(true), { process: 'process-p', durations: { Confirm: ['P2D'] } });
      expect(r.visited).toEqual(['S', 'Confirm', 'Done', 'E']);
      expect(r.case).toEqual({ confirmed: true });
      expect(r.clock!.end).toBe('2000-01-03T00:00:00Z');
    });

    it('ending exactly at the deadline counts as in time', async () => {
      const r = run(await deadline(true), { process: 'process-p', durations: { Confirm: ['P7D'] } });
      expect(r.visited).not.toContain('Late');
      expect(r.case).toEqual({ confirmed: true });
    });

    it('non-interrupting: the deadline path runs and the task still completes', async () => {
      const r = runTwice(await deadline(false), { process: 'process-p', durations: { Confirm: ['P10D'] } });
      expect(r.outcome).toBe('completed');
      expect(r.case).toEqual({ chased: true, confirmed: true });
      expect(r.visited.indexOf('Late')).toBeLessThan(r.visited.indexOf('Confirm'));
    });

    it('on a call activity: interrupts the called process while it waits', async () => {
      const m = await project(
        [
          { id: 'process-p', bpmn: 'P', body: [start(), '<bpmn:callActivity id="C" />', boundaryTimer('Late', 'C'), end(), end('E2'), ...chain('S', 'C', 'E'), flow('Late', 'E2')].join('\n') },
          { id: 'process-q', bpmn: 'Q', body: [start(), timer('Wait'), task('Q1'), end(), ...chain('S', 'Wait', 'Q1', 'E')].join('\n') },
        ],
        [
          mod('module-a'),
          binding('process-p', { elements: { C: { call: { process: 'process-q' } }, Late: { timer: { duration: 'PT1H' } } } }),
          binding('process-q', { elements: { Wait: { timer: { duration: 'PT5H' } }, Q1: calc('q', '1') } }),
        ],
      );
      const r = runTwice(m, { process: 'process-p' });
      expect(r.outcome).toBe('completed');
      expect(r.visited).toContain('Late');
      expect(r.visited).not.toContain('Q1');
      expect(r.clock!.end).toBe('2000-01-01T01:00:00Z');
    });
  });

  it('rejects a bad clock in the input, and validation reports timers without time or with a cycle', async () => {
    const m = await one([start(), timer('T'), timer('C', '<bpmn:timeCycle>R3/PT1H</bpmn:timeCycle>'), end(), ...chain('S', 'T', 'C', 'E')], [binding('process-p', {})]);
    expect(() => createRun(m, { process: 'process-p', startAt: 'tomorrow' })).toThrow(RunSetupError);
    expect(() => createRun(m, { process: 'process-p', durations: { T: ['3 days'] } })).toThrow(RunSetupError);
    expect(codes(m)).toEqual(expect.arrayContaining(['W-TIMER-NO-TIME', 'E-TIMER-DEFINITION']));
    expect(run(m, { process: 'process-p' }).failure!.code).toBe('E-TIMER-DEFINITION');
  });
});

describe('event-based gateways', () => {
  const race = () =>
    one(
      [start(), '<bpmn:eventBasedGateway id="G" />', messageCatch('Reply'), timer('Timeout'), task('Got'), task('Gave'), end(), end('E2'), ...chain('S', 'G'), ...chain('G', 'Reply', 'Got', 'E'), ...chain('G', 'Timeout', 'Gave', 'E2')],
      [binding('process-p', { elements: { Reply: { message: { name: 'reply', correlation: 'case.ref', outputs: { answer: 'message.answer' } } }, Timeout: { timer: { duration: 'P1D' } }, Got: calc('got', 'true'), Gave: calc('gaveUp', 'true') } })],
    );

  it('the message that arrives before the timer wins; the timer is no longer awaited', async () => {
    const r = runTwice(await race(), { process: 'process-p', inputs: { ref: 'r1' }, messages: [{ name: 'reply', at: 'PT2H', correlation: 'r1', payload: { answer: 'yes' } }] });
    expect(r.outcome).toBe('completed');
    expect(r.case).toMatchObject({ answer: 'yes', got: true });
    expect(r.visited).not.toContain('Timeout');
    const won = r.trace.find((s) => s.element.id === 'Reply')!;
    expect(won.at).toBe('2000-01-01T02:00:00Z');
    expect(won.decision!.taken[0]!.to).toBe('Reply');
    expect(won.messages![0]).toMatchObject({ direction: 'received', name: 'reply', from: 'scenario' });
  });

  it('the timer wins when the message comes later, or with another key', async () => {
    const late = run(await race(), { process: 'process-p', inputs: { ref: 'r1' }, messages: [{ name: 'reply', at: 'P2D', correlation: 'r1' }] });
    expect(late.case).toMatchObject({ gaveUp: true });
    expect(late.visited).not.toContain('Reply');
    const other = run(await race(), { process: 'process-p', inputs: { ref: 'r1' }, messages: [{ name: 'reply', at: 'PT1H', correlation: 'r2' }] });
    expect(other.case).toMatchObject({ gaveUp: true });
    expect(other.undelivered).toEqual([{ name: 'reply', key: 'r2', from: 'scenario' }]);
  });

  it('with only message branches and no message, the run fails and says what is missing', async () => {
    const m = await one(
      [start(), '<bpmn:eventBasedGateway id="G" />', messageCatch('Yes'), messageCatch('No'), end(), end('E2'), ...chain('S', 'G'), ...chain('G', 'Yes', 'E'), ...chain('G', 'No', 'E2')],
      [binding('process-p', { elements: { Yes: { message: { name: 'accepted' } }, No: { message: { name: 'declined' } } } })],
    );
    const r = runTwice(m, { process: 'process-p' });
    expect(r.outcome).toBe('failed');
    expect(r.failure!.code).toBe('E-EVENT-NEVER-ARRIVES');
    expect(r.failure!.message).toContain('“accepted”');
    expect(r.failure!.message).toContain("scenario's messages");
    expect(r.failure!.message).toContain('bounded');
    expect(codes(m)).toContain('W-MESSAGE-NO-SENDER');
  });

  it('misuse: a gateway with no events, and one followed by a task', async () => {
    const none = await one([start(), '<bpmn:eventBasedGateway id="G" />', ...chain('S', 'G')], []);
    expect(codes(none)).toContain('E-EVENTGW-NO-EVENTS');
    expect(run(none, { process: 'process-p' }).failure!.code).toBe('E-EVENTGW-NO-EVENTS');
    const taskBranch = await one([start(), '<bpmn:eventBasedGateway id="G" />', task('A'), timer('T'), end(), end('E2'), ...chain('S', 'G'), ...chain('G', 'A', 'E'), ...chain('G', 'T', 'E2')], []);
    expect(codes(taskBranch)).toContain('E-EVENTGW-BRANCH');
    expect(run(taskBranch, { process: 'process-p' }).failure!.code).toBe('E-EVENTGW-BRANCH');
  });
});

describe('standard loops', () => {
  const loop = (attrs: string, cond: string, extra: Record<string, unknown> = {}) =>
    one(
      [start(), `<bpmn:task id="L" name="Try"><bpmn:standardLoopCharacteristics${attrs} /></bpmn:task>`, end(), ...chain('S', 'L', 'E')],
      [rule('rule-again', 'condition', cond), binding('process-p', { elements: { L: { ...calc('n', 'case.n + 1'), loop: { condition: 'rule-again', ...extra } } } })],
    );

  it('repeats while the condition holds, one traced step per iteration', async () => {
    const r = runTwice(await loop(' loopMaximum="10"', 'case.n < 3'), { process: 'process-p', inputs: { n: 0 } });
    expect(r.outcome).toBe('completed');
    expect(r.case['n']).toBe('3');
    const its = r.trace.filter((s) => s.element.id === 'L');
    expect(its.map((s) => s.iteration)).toEqual([1, 2, 3]);
    expect(its[2]!.description).toContain('Loop condition false');
    expect(r.case['loopCounter']).toBeUndefined();
  });

  it('stops at the maximum (binding before BPMN) even when the condition is still true', async () => {
    const r = run(await loop(' loopMaximum="10"', 'true', { maximum: 4 }), { process: 'process-p', inputs: { n: 0 } });
    expect(r.case['n']).toBe('4');
    expect(r.trace.find((s) => s.iteration === 4)!.description).toContain('maximum of 4');
  });

  it('test before: a false condition runs no iteration', async () => {
    const r = run(await loop(' loopMaximum="5"', 'case.n < 0', { testBefore: true }), { process: 'process-p', inputs: { n: 0 } });
    expect(r.outcome).toBe('completed');
    expect(r.case['n']).toBe('0');
    expect(r.visited).not.toContain('L');
  });

  it('misuse: no maximum, no condition, a loop bound to an activity without the marker', async () => {
    const noMax = await loop('', 'true');
    expect(codes(noMax)).toContain('E-LOOP-NO-MAX');
    expect(run(noMax, { process: 'process-p', inputs: { n: 0 } }).failure!.code).toBe('E-LOOP-NO-MAX');
    const noCond = await one([start(), '<bpmn:task id="L"><bpmn:standardLoopCharacteristics loopMaximum="3" /></bpmn:task>', end(), ...chain('S', 'L', 'E')], []);
    expect(codes(noCond)).toContain('E-LOOP-CONDITION');
    expect(run(noCond, { process: 'process-p' }).failure!.code).toBe('E-LOOP-CONDITION');
    const noMarker = await one([start(), task('L'), end(), ...chain('S', 'L', 'E')], [rule('rule-again', 'condition', 'true'), binding('process-p', { elements: { L: { loop: { condition: 'rule-again', maximum: 2 } } } })]);
    expect(codes(noMarker)).toContain('E-LOOP-MARKER');
  });
});

describe('multi-instance', () => {
  const mi = (sequential: boolean, extra = '') =>
    one(
      [start(), `<bpmn:task id="M" name="Each"><bpmn:multiInstanceLoopCharacteristics${sequential ? ' isSequential="true"' : ''}${extra} /></bpmn:task>`, end(), ...chain('S', 'M', 'E')],
      [binding('process-p', { elements: { M: { ...calc('last', 'case.line.qty * 2'), multiInstance: { collection: 'case.lines', as: 'line', output: { as: 'doubled', value: 'case.last' } } } } })],
    );
  const lines = [{ qty: 1 }, { qty: 5 }, { qty: 2 }];

  it('runs one traced instance per item, in collection order, and collects outputs', async () => {
    for (const sequential of [true, false]) {
      const r = runTwice(await mi(sequential), { process: 'process-p', inputs: { lines } });
      expect(r.outcome).toBe('completed');
      expect(r.case['doubled']).toEqual(['2', '10', '4']);
      expect(r.trace.filter((s) => s.kind === 'task').map((s) => s.iteration)).toEqual([1, 2, 3]);
      expect(r.case['line']).toBeUndefined();
    }
  });

  it('parallel instances start together on the clock; sequential ones one after another', async () => {
    const durations = { M: ['PT1H', 'PT3H', 'PT2H'] };
    expect(run(await mi(false), { process: 'process-p', inputs: { lines }, durations }).clock!.end).toBe('2000-01-01T03:00:00Z');
    expect(run(await mi(true), { process: 'process-p', inputs: { lines }, durations }).clock!.end).toBe('2000-01-01T06:00:00Z');
  });

  it('an empty collection runs no instance; loopCardinality gives a count', async () => {
    const r = run(await mi(false), { process: 'process-p', inputs: { lines: [] } });
    expect(r.outcome).toBe('completed');
    expect(r.case['doubled']).toEqual([]);
    const card = await one(
      [start(), '<bpmn:task id="M"><bpmn:multiInstanceLoopCharacteristics><bpmn:loopCardinality>3</bpmn:loopCardinality></bpmn:multiInstanceLoopCharacteristics></bpmn:task>', end(), ...chain('S', 'M', 'E')],
      [binding('process-p', { elements: { M: calc('k', 'case.item') } })],
    );
    expect(run(card, { process: 'process-p' }).case['k']).toBe('3');
    expect(run(card, { process: 'process-p' }).trace.filter((s) => s.kind === 'task')).toHaveLength(3);
  });

  it('misuse: no collection, a collection that is not a list, a multiInstance binding without the marker', async () => {
    const noColl = await one([start(), '<bpmn:task id="M"><bpmn:multiInstanceLoopCharacteristics /></bpmn:task>', end(), ...chain('S', 'M', 'E')], []);
    expect(codes(noColl)).toContain('E-MI-COLLECTION');
    expect(run(noColl, { process: 'process-p' }).failure!.code).toBe('E-MI-COLLECTION');
    expect(run(await mi(false), { process: 'process-p', inputs: { lines: 'x' } }).failure!.code).toBe('E-MI-COLLECTION');
    const noMarker = await one([start(), task('M'), end(), ...chain('S', 'M', 'E')], [binding('process-p', { elements: { M: { multiInstance: { collection: 'case.lines' } } } })]);
    expect(codes(noMarker)).toContain('E-MI-MARKER');
  });

  it('parallel instances of a call activity share the store: the second sees what the first did', async () => {
    const m = await project(
      [
        { id: 'process-p', bpmn: 'P', body: [start(), '<bpmn:callActivity id="Each"><bpmn:multiInstanceLoopCharacteristics /></bpmn:callActivity>', end(), ...chain('S', 'Each', 'E')].join('\n') },
        { id: 'process-take', bpmn: 'Q', body: [start(), task('Take'), end(), ...chain('S', 'Take', 'E')].join('\n') },
      ],
      [
        mod('module-a'),
        userEntity,
        rule('rule-enough', 'validation', 'lookup(@entity-item, "i1").count >= case.qty'),
        binding('process-p', { elements: { Each: { call: { process: 'process-take', inputs: { qty: 'case.item' } }, multiInstance: { collection: 'case.wanted' } } } }),
        binding('process-take', { contract: { inputs: [{ name: 'qty', type: 'number' }] }, elements: { Take: { actions: [{ kind: 'validate', rule: 'rule-enough' }, { kind: 'update', entity: 'entity-item', id: '"i1"', values: { count: 'record.count - case.qty' } }] } } }),
      ],
    );
    const ok = run(m, { process: 'process-p', initialStore: { 'entity-item': [{ itemId: 'i1', count: 10 }] }, inputs: { wanted: [6, 4] } });
    expect(ok.outcome).toBe('completed');
    expect(ok.store['entity-item']!['i1']!['count']).toBe('0');
    const second = run(m, { process: 'process-p', initialStore: { 'entity-item': [{ itemId: 'i1', count: 10 }] }, inputs: { wanted: [6, 6] } });
    expect(second.outcome).toBe('failed');
    expect(second.failure!.code).toBe('E-VALIDATION-FAILED');
    expect(second.store['entity-item']!['i1']!['count']).toBe('4');
  });
});

describe('messages between processes', () => {
  const order = (): Promise<BusinessModel> =>
    project(
      [
        { id: 'process-shop', bpmn: 'Shop', body: [start(), messageThrow('Send'), messageCatch('Wait'), task('Ship'), end(), ...chain('S', 'Send', 'Wait', 'Ship', 'E')].join('\n') },
        { id: 'process-warehouse', bpmn: 'Wh', body: [messageStart('Got'), task('Pick'), '<bpmn:endEvent id="Reply"><bpmn:messageEventDefinition /></bpmn:endEvent>', ...chain('Got', 'Pick', 'Reply')].join('\n') },
      ],
      [
        mod('module-a'),
        userEntity,
        binding('process-shop', {
          elements: {
            Send: { message: { name: 'order placed', correlation: 'case.orderId', payload: { orderId: 'case.orderId', qty: 'case.qty' } } },
            Wait: { message: { name: 'order picked', correlation: 'case.orderId', outputs: { picked: 'message.picked' } } },
            Ship: calc('shipped', 'case.picked'),
          },
        }),
        binding('process-warehouse', {
          contract: { inputs: [{ name: 'orderId', type: 'text' }, { name: 'qty', type: 'number' }] },
          elements: {
            Got: { message: { name: 'order placed' } },
            Pick: { actions: [{ kind: 'create', entity: 'entity-item', values: { itemId: 'case.orderId', count: 'case.qty' } }] },
            Reply: { message: { name: 'order picked', correlation: 'case.orderId', payload: { picked: 'true' } } },
          },
        }),
      ],
    );

  it('a message start event starts another process; its reply is correlated back by key', async () => {
    const m = await order();
    expect(validateProject(m, { explore: false }).issues.filter((i) => i.severity === 'error')).toEqual([]);
    const r = runTwice(m, { process: 'process-shop', inputs: { orderId: 'o-1', qty: 2 } });
    expect(r.outcome).toBe('completed');
    expect(r.case).toMatchObject({ picked: true, shipped: true });
    expect(r.store['entity-item']!['o-1']!['count']).toBe('2');
    const sent = r.trace.find((s) => s.element.id === 'Send')!;
    expect(sent.messages![0]!.delivery).toContain('started process');
    const pick = r.trace.find((s) => s.element.id === 'Pick')!;
    expect(pick.frame.instance).toBe(1);
    expect(r.trace.find((s) => s.element.id === 'Wait' && s.kind === 'event')!.messages![0]).toMatchObject({ direction: 'received', key: 'o-1', from: 'process-warehouse' });
    expect(r.undelivered).toBeUndefined();
  });

  it('a message that came before the receiver waits is taken from the mailbox', async () => {
    const m = await one(
      [start(), timer('T'), messageCatch('C'), end(), ...chain('S', 'T', 'C', 'E')],
      [binding('process-p', { elements: { T: { timer: { duration: 'PT1H' } }, C: { message: { name: 'go' } } } })],
    );
    const r = run(m, { process: 'process-p', messages: [{ name: 'go', at: 'PT10M', payload: { x: 1 } }] });
    expect(r.outcome).toBe('completed');
    expect(r.case['x']).toBe('1');
    expect(r.trace.find((s) => s.element.id === 'C')!.description).toContain('had arrived before');
  });

  it('a wait for a message nobody sends fails, bounded, and validation warns first', async () => {
    const m = await one([start(), messageCatch('C', 'Msg1'), end(), ...chain('S', 'C', 'E')], [], '<bpmn:message id="Msg1" name="approval" />');
    expect(codes(m)).toContain('W-MESSAGE-NO-SENDER');
    const r = runTwice(m, { process: 'process-p' });
    expect(r.failure!.code).toBe('E-MESSAGE-NEVER-ARRIVES');
    expect(r.failure!.message).toContain('“approval”');
    const noName = await one([start(), messageCatch('C'), end(), ...chain('S', 'C', 'E')], []);
    expect(codes(noName)).toContain('E-MESSAGE-NAME');
  });
});

describe('compensation', () => {
  const body = (last: string[]) => [
    start(),
    task('Book'),
    task('Charge'),
    '<bpmn:boundaryEvent id="CB" attachedToRef="Book"><bpmn:compensateEventDefinition /></bpmn:boundaryEvent>',
    '<bpmn:boundaryEvent id="CC" attachedToRef="Charge"><bpmn:compensateEventDefinition /></bpmn:boundaryEvent>',
    task('Unbook', 'Unbook', ' isForCompensation="true"'),
    task('Refund', 'Refund', ' isForCompensation="true"'),
    '<bpmn:association id="A1" sourceRef="CB" targetRef="Unbook" />',
    '<bpmn:association id="A2" sourceRef="CC" targetRef="Refund" />',
    ...last,
  ];
  const ext = (key: string, op: string) => ({ actions: [{ kind: 'externalCall', key, system: 'payments', operation: op }] });
  const elements = { Book: ext('book', 'book'), Charge: ext('charge', 'charge'), Unbook: ext('unbook', 'cancel booking'), Refund: ext('refund', 'refund') };
  const responses = { externalResponses: { book: [{ ok: true }], charge: [{ ok: true }], unbook: [{ ok: true }], refund: [{ ok: true }] } };

  it('a compensation throw runs the handlers of completed activities in reverse order', async () => {
    const m = await one(body(['<bpmn:intermediateThrowEvent id="Undo"><bpmn:compensateEventDefinition /></bpmn:intermediateThrowEvent>', end(), ...chain('S', 'Book', 'Charge', 'Undo', 'E')]), [binding('process-p', { elements })]);
    expect(validateProject(m, { explore: false }).issues.filter((i) => i.severity === 'error')).toEqual([]);
    const r = runTwice(m, { process: 'process-p', ...responses });
    expect(r.outcome).toBe('completed');
    const comp = r.trace.filter((s) => s.kind === 'compensation');
    expect(comp.map((s) => s.element.id)).toEqual(['Refund', 'Unbook']);
    expect(comp[0]!.description).toContain('1 of 2, reverse order');
    expect(r.visited).toEqual(['S', 'Book', 'Charge', 'Undo', 'Refund', 'Unbook', 'E']);
  });

  it('a failing transaction compensates its completed activities, then rolls back and fails', async () => {
    const m = await one(body([task('Ship'), end(), ...chain('S', 'Book', 'Charge', 'Ship', 'E')]), [
      userEntity,
      binding('process-p', {
        transaction: true,
        elements: { ...elements, Book: { actions: [...ext('book', 'book').actions, { kind: 'create', entity: 'entity-item', values: { itemId: '"b1"' } }] }, Ship: { actions: [{ kind: 'fail', code: 'E-NO-COURIER', message: 'no courier' }] } },
      }),
    ]);
    const r = runTwice(m, { process: 'process-p', ...responses });
    expect(r.outcome).toBe('failed');
    expect(r.failure!.code).toBe('E-NO-COURIER');
    expect(r.trace.filter((s) => s.kind === 'compensation').map((s) => s.element.id)).toEqual(['Refund', 'Unbook']);
    expect(r.store['entity-item']).toEqual({});
    const last = r.trace[r.trace.length - 1]!;
    expect(last.description).toContain('rolled back');
    expect(r.failure!.rolledBack).toBeGreaterThan(0);
  });

  it('misuse: a compensation boundary with no handler; a throw with nothing to compensate', async () => {
    const m = await one(
      [start(), task('Book'), '<bpmn:boundaryEvent id="CB" attachedToRef="Book"><bpmn:compensateEventDefinition /></bpmn:boundaryEvent>', end(), ...chain('S', 'Book', 'E')],
      [],
    );
    expect(codes(m)).toContain('E-COMP-NO-HANDLER');
    const nothing = await one([start(), '<bpmn:intermediateThrowEvent id="Undo"><bpmn:compensateEventDefinition /></bpmn:intermediateThrowEvent>', end(), ...chain('S', 'Undo', 'E')], []);
    expect(codes(nothing)).toContain('W-COMP-NOTHING');
    expect(run(nothing, { process: 'process-p' }).outcome).toBe('completed');
  });
});

describe('determinism across the new elements', () => {
  it('stored scenarios with clock, messages and durations give identical bytes', async () => {
    const m = await one(
      [start(), task('Confirm'), boundaryTimer('Late', 'Confirm'), end(), end('E2'), ...chain('S', 'Confirm', 'E'), flow('Late', 'E2')],
      [
        binding('process-p', { elements: { Late: { timer: { duration: 'P7D' } } } }),
        scenario('scenario-late', 'process-p', { startAt: '2026-05-01T08:00:00Z', durations: { Confirm: ['P8D'] }, expected: { outcome: 'completed', visited: ['Late'] } }),
        obj('scenario', 'scenario-msg', { module: 'module-a', process: 'process-p', messages: [{ name: 'noise', at: 'PT1H' }] }),
      ],
    );
    expect(m.problems).toEqual([]);
    const report = validateProject(m);
    expect(report.issues.filter((i) => i.code === 'E-SCENARIO-MISMATCH')).toEqual([]);
    const a = JSON.stringify(run(m, 'scenario-late'));
    expect(JSON.stringify(run(m, 'scenario-late'))).toBe(a);
    expect(run(m, 'scenario-msg').undelivered).toEqual([{ name: 'noise', key: null, from: 'scenario' }]);
  });
});

void ({} as ProcessSpec);
