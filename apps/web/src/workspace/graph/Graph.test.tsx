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
  it('draws every node and edge label, and keeps React Flow\'s attribution visible', async () => {
    m = await mount(<Graph spec={SPEC} label="Flow" />);
    await settle(20);
    const text = m.host.textContent ?? '';
    for (const label of ['Order received', 'Take order', 'Check dealer', 'Done', 'Approved']) expect(text).toContain(label);
    expect(m.host.querySelector('.react-flow__attribution')?.textContent).toContain('React Flow');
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
