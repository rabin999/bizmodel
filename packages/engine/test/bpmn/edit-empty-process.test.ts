/**
 * `add` on a process with no flow elements yet (a brand-new empty process): bpmn-moddle leaves
 * `flowElements` undefined there, and the first step has to create the list instead of failing
 * with a raw TypeError (found by the workspace shell, ADR-0005).
 */
import { expect, test } from 'vitest';

import { parseBpmn } from '../../src/bpmn/index.js';
import { editBpmn } from '../../src/bpmn/edit.js';

const EMPTY = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" id="D" targetNamespace="x">
<bpmn:process id="P" name="New" isExecutable="false"/>
<bpmndi:BPMNDiagram id="Di"><bpmndi:BPMNPlane id="Pl" bpmnElement="P"/></bpmndi:BPMNDiagram></bpmn:definitions>`;

test('the first step of an empty process is added', async () => {
  const { xml } = await editBpmn(EMPTY, [{ op: 'add', step: { id: 'Step_1', name: 'First step' } }]);
  const { ir } = await parseBpmn(xml);
  expect(Object.keys(ir.nodes)).toEqual(['Step_1']);
  expect(ir.nodes['Step_1']?.name).toBe('First step');
});
