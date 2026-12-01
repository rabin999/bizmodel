/**
 * Setting or clearing the loop / multi-instance marker of an activity in a BPMN file (the outline
 * format has no markers). Pure: XML text in, XML text out; the diagram is kept.
 */
import { BpmnModdle, type ModdleElement } from 'bpmn-moddle';

export type ActivityMarker = 'none' | 'loop' | 'sequential' | 'parallel';

const ACTIVITY = /(Task|CallActivity|SubProcess)$/;

function find(container: ModdleElement, id: string): ModdleElement | undefined {
  for (const el of container.flowElements ?? []) {
    if (el.id === id) return el;
    const inner = find(el, id);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/** Returns the new XML. Throws an Error with a plain message for an unknown id or a non-activity. */
export async function setActivityMarker(xml: string, elementId: string, marker: ActivityMarker, options: { loopMaximum?: number } = {}): Promise<string> {
  const moddle = BpmnModdle();
  const { rootElement } = await moddle.fromXML(xml);
  let el: ModdleElement | undefined;
  for (const root of rootElement.rootElements ?? []) {
    if (root.$type !== 'bpmn:Process') continue;
    el = find(root, elementId);
    if (el !== undefined) break;
  }
  if (el === undefined) throw new Error(`${elementId} is not an element of the process`);
  if (!ACTIVITY.test(el.$type)) throw new Error(`${elementId} is a ${el.$type.replace(/^bpmn:/, '')}; only tasks, call activities and sub-processes take markers`);
  if (marker === 'none') delete el.loopCharacteristics;
  else if (marker === 'loop') {
    el.loopCharacteristics = moddle.create('bpmn:StandardLoopCharacteristics', options.loopMaximum === undefined ? {} : { loopMaximum: options.loopMaximum });
  } else {
    el.loopCharacteristics = moddle.create('bpmn:MultiInstanceLoopCharacteristics', marker === 'sequential' ? { isSequential: true } : {});
  }
  return (await moddle.toXML(rootElement, { format: true })).xml;
}

/**
 * Makes a start, end or intermediate throw event a message event (with a `bpmn:message` of that
 * name, created once per name) or a plain one again. Returns the new XML.
 */
export async function setEventTrigger(xml: string, elementId: string, trigger: 'none' | 'message', messageName?: string): Promise<string> {
  const moddle = BpmnModdle();
  const { rootElement } = await moddle.fromXML(xml);
  let el: ModdleElement | undefined;
  for (const root of rootElement.rootElements ?? []) {
    if (root.$type !== 'bpmn:Process') continue;
    el = find(root, elementId);
    if (el !== undefined) break;
  }
  if (el === undefined) throw new Error(`${elementId} is not an element of the process`);
  if (!['bpmn:StartEvent', 'bpmn:EndEvent', 'bpmn:IntermediateThrowEvent', 'bpmn:IntermediateCatchEvent'].includes(el.$type)) {
    throw new Error(`${elementId} is a ${el.$type.replace(/^bpmn:/, '')}; only start, end and intermediate events take a trigger`);
  }
  if (trigger === 'none') {
    el.eventDefinitions = [];
  } else {
    if (messageName === undefined || messageName.trim() === '') throw new Error('a message trigger needs the message name');
    const roots = rootElement.rootElements ?? [];
    let message = roots.find((r) => r.$type === 'bpmn:Message' && r.name === messageName);
    if (message === undefined) {
      const taken = new Set(roots.map((r) => r.id));
      let n = 1;
      while (taken.has(`Message_${n}`)) n += 1;
      message = moddle.create('bpmn:Message', { id: `Message_${n}`, name: messageName });
      roots.unshift(message);
      rootElement.rootElements = roots;
    }
    el.eventDefinitions = [moddle.create('bpmn:MessageEventDefinition', { id: `${elementId}_message`, messageRef: message })];
  }
  return (await moddle.toXML(rootElement, { format: true })).xml;
}
