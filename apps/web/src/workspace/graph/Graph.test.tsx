// @vitest-environment jsdom
// The one diagram, rendered by the real React Flow: labels, selection, highlight, technical detail,
// call navigation and the visible attribution.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ViewKindContext } from '../common';
import { click, installReactFlowShims, mount, settle, type Mounted } from '../testing/dom';
import type { GraphSpec } from './build';
import { Graph } from './Graph';

beforeAll(installReactFlowShims);
let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });

const SPEC: GraphSpec = {
  direction: 'LR',
  nodes: [
    { id: 'S', kind: 'start', label: 'Order received', meta: 'bpmn:startEvent' },
    { id: 'T', kind: 'task', label: 'Take order', meta: 'bpmn:userTask' },
    { id: 'C', kind: 'call', label: 'Check dealer', calls: 'Process_Auth', meta: 'bpmn:callActivity' },
    { id: 'E', kind: 'end', label: 'Done' },
  ],
  edges: [
    { id: 'f1', source: 'S', target: 'T' },
    { id: 'f2', source: 'T', target: 'C', label: 'Approved' },
    { id: 'f3', source: 'C', target: 'E' },
  ],
};

describe('Graph (React Flow)', () => {
  it('draws every node and edge label (conditions as chips); the attribution is hidden (credited in THIRD_PARTY_LICENSES.md)', async () => {
    m = await mount(<Graph spec={SPEC} label="Flow" />);
    await settle(20);
    const text = m.host.textContent ?? '';
    for (const label of ['Order received', 'Take order', 'Check dealer', 'Done', 'Approved']) expect(text).toContain(label);
    expect(m.host.querySelector('.react-flow__attribution')).toBeNull();
    expect(m.host.querySelector('.ws-edge-chip')?.textContent).toBe('Approved');
    // The business view shows no ids.
    expect(text).not.toContain('bpmn:userTask');
  });

  it('the technical view adds the ids and BPMN types to the same diagram', async () => {
    m = await mount(<ViewKindContext.Provider value="technical"><Graph spec={SPEC} label="Flow" /></ViewKindContext.Provider>);
    await settle(20);
    expect(m.host.textContent).toContain('bpmn:userTask · T');
  });

  it('marks the active path and the current step, and selects by click', async () => {
    const onSelect = vi.fn();
    m = await mount(<Graph spec={SPEC} label="Flow" onSelect={onSelect} highlight={{ visited: ['S', 'T', 'C'], current: 'C' }} />);
    await settle(20);
    const state = (id: string): string | undefined => m!.host.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"] .ws-node`)?.dataset['state'];
    expect([state('S'), state('T'), state('C'), state('E')]).toEqual(['visited', 'visited', 'current', 'idle']);
    expect(m.host.querySelector('.react-flow__edge[data-id="f2"]')?.classList.contains('animated')).toBe(true);
    expect(m.host.querySelector('.react-flow__edge[data-id="f1"]')?.classList.contains('ws-edge-taken')).toBe(true);
    await click(m.host.querySelector('.react-flow__node[data-id="T"]'));
    expect(onSelect).toHaveBeenCalledWith({ kind: 'node', id: 'T' });
  });

  it('a call activity opens the process it calls', async () => {
    const onOpenCall = vi.fn();
    m = await mount(<Graph spec={SPEC} label="Flow" onOpenCall={onOpenCall} />);
    await settle(20);
    await click(m.host.querySelector('.ws-node-open'));
    expect(onOpenCall).toHaveBeenCalledWith('Process_Auth');
  });
});

describe('swimlanes', () => {
  it('a top-to-bottom flow with lanes draws a header per lane, puts each step in its lane and marks outside calls', async () => {
    const spec: GraphSpec = {
      direction: 'TB',
      lanes: [{ id: 'module-a', label: 'Sales' }, { id: 'module-b', label: 'Auth' }],
      nodes: [
        { id: 'S', kind: 'start', label: 'Start', lane: 'module-a' },
        { id: 'T', kind: 'task', label: 'Send email', lane: 'module-a', badges: ['external'] },
        { id: 'C', kind: 'call', label: 'Check user', calls: 'P', lane: 'module-b' },
        { id: 'E', kind: 'end', label: 'Done', lane: 'module-a' },
      ],
      edges: [{ id: 'a', source: 'S', target: 'T' }, { id: 'b', source: 'T', target: 'C' }, { id: 'c', source: 'C', target: 'E', dashed: true }],
    };
    m = await mount(<Graph spec={spec} label="Flow" onOpenCall={() => {}} />);
    await settle(20);
    expect([...m.host.querySelectorAll('.ws-lane-label')].map((l) => l.textContent)).toEqual(['Sales', 'Auth']);
    expect(m.host.querySelector('.react-flow__node[data-id="C"] .ws-node')?.getAttribute('data-lane')).toBe('1');
    expect(m.host.querySelector('.react-flow__node[data-id="T"] .ws-node-badge')?.getAttribute('data-badge')).toBe('external');
    expect(m.host.querySelector('.react-flow__node[data-id="E"] .ws-node-pill')).not.toBeNull();
  });
});
