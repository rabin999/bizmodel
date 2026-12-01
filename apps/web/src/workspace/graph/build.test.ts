// The graph builders and the dagre layout, on the fixture business model.
import { describe, expect, it } from 'vitest';
import { MODEL } from '../testing/fixtures';
import { calledElements, elementTypes, entityGraph, moduleGraph, stateGraph } from './build';
import { layoutGraph, nodeSize } from './layout';

describe('graph builders', () => {
  it('entity relationships: one node per entity, one edge per reference field', () => {
    const spec = entityGraph(MODEL, (n, t, r) => `${n}:${t}:${r ? 'req' : ''}`);
    expect(spec.nodes.map((n) => n.label)).toEqual(['Dealer', 'Sale']);
    expect(spec.nodes[1]!.lines).toEqual(['amount:decimal:req', 'dealer:reference:req']);
    expect(spec.edges).toEqual([{ id: 'entity-sale:field-dealer', source: 'entity-sale', target: 'entity-dealer', label: 'dealer' }]);
  });

  it('a reference to a missing entity draws no dangling edge', () => {
    const broken = { ...MODEL, entities: [{ id: 'e', name: 'E', fields: [{ id: 'f', name: 'x', type: 'reference', references: 'gone' }] }] };
    expect(entityGraph(broken, (n) => n).edges).toEqual([]);
  });

  it('state machine: states with start/end tags and transitions as labelled edges', () => {
    const spec = stateGraph(MODEL.stateMachines[0]!, 'start', 'end');
    expect(spec.nodes.map((n) => [n.label, n.tags])).toEqual([['Pending', ['start']], ['Active', []], ['Suspended', ['end']]]);
    expect(spec.edges.map((e) => `${e.source}>${e.target}:${e.label}`)).toEqual(['st-pending>st-active:Activate', 'st-active>st-suspended:Suspend']);
  });

  it('module dependencies', () => {
    expect(moduleGraph(MODEL).edges).toEqual([{ id: 'module-sales->module-auth', source: 'module-sales', target: 'module-auth' }]);
  });

  it('reads call activities and element types from BPMN', () => {
    const xml = '<bpmn:callActivity id="C1" calledElement="P2"/><bpmn:callActivity id="C2"></bpmn:callActivity><bpmn:userTask id="U" name="x"/>';
    expect(calledElements(xml)).toEqual(new Map([['C1', 'P2'], ['C2', '']]));
    expect(elementTypes(xml).get('U')).toBe('bpmn:userTask');
  });

  it('lays out every node at a finite position, left to right', () => {
    const spec = stateGraph(MODEL.stateMachines[0]!, 'start', 'end');
    const placed = layoutGraph(spec);
    expect(placed.size).toBe(3);
    for (const p of placed.values()) { expect(Number.isFinite(p.x)).toBe(true); expect(Number.isFinite(p.y)).toBe(true); }
    expect(placed.get('st-pending')!.x).toBeLessThan(placed.get('st-active')!.x);
    expect(placed.get('st-active')!.x).toBeLessThan(placed.get('st-suspended')!.x);
  });

  it('lays out an empty graph and a graph of many nodes', () => {
    expect(layoutGraph({ nodes: [], edges: [], direction: 'LR' }).size).toBe(0);
    const nodes = Array.from({ length: 200 }, (_, i) => ({ id: `n${i}`, kind: 'task' as const, label: `Step ${i}` }));
    const edges = nodes.slice(1).map((n, i) => ({ id: `e${i}`, source: `n${i}`, target: n.id }));
    expect(layoutGraph({ nodes, edges, direction: 'LR' }).size).toBe(200);
    expect(nodeSize({ id: 'x', kind: 'decision', label: '' })).toEqual({ width: 44, height: 44 });
  });
});
