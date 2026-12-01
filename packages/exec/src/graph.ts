/**
 * The case graph: what the case engine walks. It starts from the upstream IR (`parseBpmn`, whose
 * profile is the simulator's) and adds what a single business case needs and the simulator
 * leaves out (ADR-0010):
 *
 * - timer definitions (`timeDuration`, `timeDate`) of timer events;
 * - message names of message events, send and receive tasks;
 * - intermediate message catch events outside an event-based gateway (`messageCatch`);
 * - event-based gateways the simulator's profile refuses (for example with a receive task branch,
 *   or with no branch at all, which validation then reports);
 * - compensation: boundary events with their handler (through the BPMN association), handlers
 *   (`isForCompensation`), and compensation throw / end events (`compensationThrow`);
 * - the sequence flows touching the elements above.
 *
 * The upstream IR is never changed: `ProcessInfo.ir` stays what the simulator and the other views
 * see. Ids are the BPMN ids (the IR keeps them unless it had to rewrite one).
 */
import { BpmnModdle, type ModdleElement } from 'bpmn-moddle';
import { sanitizeXmlIds } from '@lila-modeler/engine/bpmn';
import type { Flow, Node, NodeType, ProcessIR, SubprocessIR } from '@lila-modeler/engine';

export type CaseNodeType = NodeType | 'messageCatch' | 'compensationBoundary' | 'compensationThrow';

export interface CaseNode extends Omit<Node, 'type'> {
  type: CaseNodeType;
  /** BPMN `$type` (`bpmn:ReceiveTask`, `bpmn:BoundaryEvent`…). */
  bpmnType: string;
  /** Timer events: the BPMN timer definition text, when it has one. */
  timerDefinition?: { duration?: string; date?: string; cycle?: string };
  /** The node is a timer event (start, intermediate, boundary or gateway branch). */
  isTimer?: boolean;
  /** Message events / send and receive tasks: the BPMN message name (`messageRef`), when given. */
  messageName?: string;
  /** Start, end or throw event with a message definition, or a send / receive task. */
  messageRole?: 'start' | 'end' | 'throw' | 'catch' | 'send' | 'receive';
  /** `compensationBoundary`: the handler activity (from the association). */
  handler?: string;
  /** `compensationThrow`: the activity it compensates (`activityRef`); absent = every one. */
  activityRef?: string;
  /** `compensationThrow`: it is an end event. */
  isEnd?: boolean;
  /** An activity marked `isForCompensation` (a compensation handler). */
  forCompensation?: boolean;
}

export interface CaseGraph {
  readonly id: string;
  readonly nodes: Readonly<Record<string, CaseNode>>;
  readonly flows: Readonly<Record<string, Flow>>;
  readonly subprocesses?: Readonly<Record<string, SubprocessIR>>;
  /** Elements and flows the case engine runs although the upstream profile refuses them. */
  readonly caseOnly: ReadonlySet<string>;
}

function definitions(el: ModdleElement): ModdleElement[] {
  return [...(el.eventDefinitions ?? []), ...(el.eventDefinitionRef ?? [])];
}

function hasDef(el: ModdleElement, type: string): boolean {
  return definitions(el).some((d) => d.$type === type);
}

function bodyOf(e: ModdleElement | undefined): string | undefined {
  const b = e?.body;
  return typeof b === 'string' && b.trim().length > 0 ? b.trim() : undefined;
}

/** Every flow element of the process, embedded sub-processes included, plus the associations. */
function collect(container: ModdleElement, out: Map<string, ModdleElement>, associations: ModdleElement[], flows: ModdleElement[]): void {
  for (const el of container.flowElements ?? []) {
    if (el.$type === 'bpmn:SequenceFlow') flows.push(el);
    else out.set(el.id, el);
    if (el.$type === 'bpmn:SubProcess' || el.$type === 'bpmn:Transaction') collect(el, out, associations, flows);
  }
  for (const a of container.artifacts ?? []) if (a.$type === 'bpmn:Association') associations.push(a);
}

/** What the case engine adds for an element the upstream IR left out, or undefined. */
function caseOnlyType(el: ModdleElement): CaseNodeType | undefined {
  if (el.$type === 'bpmn:IntermediateCatchEvent' && definitions(el).length === 1 && hasDef(el, 'bpmn:MessageEventDefinition')) return 'messageCatch';
  if (el.$type === 'bpmn:EventBasedGateway') return 'eventGateway';
  if (el.$type === 'bpmn:BoundaryEvent' && hasDef(el, 'bpmn:CompensateEventDefinition')) return 'compensationBoundary';
  if ((el.$type === 'bpmn:IntermediateThrowEvent' || el.$type === 'bpmn:EndEvent') && hasDef(el, 'bpmn:CompensateEventDefinition')) return 'compensationThrow';
  return undefined;
}

/** Builds the case graph of `ir` from the same BPMN text. */
export async function buildCaseGraph(xmlIn: string, ir: ProcessIR): Promise<CaseGraph> {
  const { xml } = sanitizeXmlIds(xmlIn);
  const { rootElement } = await BpmnModdle().fromXML(xml);
  const process = (rootElement.rootElements ?? []).find((r) => r.$type === 'bpmn:Process' && r.id === ir.id);
  const nodes: Record<string, CaseNode> = {};
  for (const [id, n] of Object.entries(ir.nodes)) nodes[id] = { ...n, incoming: [...n.incoming], outgoing: [...n.outgoing], bpmnType: '' };
  const flows: Record<string, Flow> = {};
  for (const [id, f] of Object.entries(ir.flows)) flows[id] = { ...f };
  const caseOnly = new Set<string>();
  if (process === undefined) return { id: ir.id, nodes, flows, ...(ir.subprocesses === undefined ? {} : { subprocesses: ir.subprocesses }), caseOnly };

  const elements = new Map<string, ModdleElement>();
  const associations: ModdleElement[] = [];
  const sequenceFlows: ModdleElement[] = [];
  collect(process, elements, associations, sequenceFlows);
  // IR id → original id (identity unless the parser rewrote it) and back.
  const original = (id: string): string => ir.source?.originalIds[id] ?? id;
  const irIdOf = new Map<string, string>();
  for (const id of Object.keys(ir.nodes)) irIdOf.set(original(id), id);

  // Elements the upstream IR refused but a case runs.
  for (const [id, el] of elements) {
    if (irIdOf.has(id)) continue;
    const type = caseOnlyType(el);
    if (type === undefined) continue;
    nodes[id] = { type, name: el.name ?? '', incoming: [], outgoing: [], bpmnType: el.$type };
    irIdOf.set(id, id);
    caseOnly.add(id);
  }

  // Details of every node.
  for (const [id, node] of Object.entries(nodes)) {
    const el = elements.get(original(id));
    if (el === undefined) continue;
    node.bpmnType = el.$type;
    const timer = definitions(el).find((d) => d.$type === 'bpmn:TimerEventDefinition');
    if (timer !== undefined) {
      node.isTimer = true;
      const duration = bodyOf(timer.timeDuration);
      const date = bodyOf(timer.timeDate);
      const cycle = bodyOf(timer.timeCycle);
      if (duration !== undefined || date !== undefined || cycle !== undefined) {
        node.timerDefinition = { ...(duration === undefined ? {} : { duration }), ...(date === undefined ? {} : { date }), ...(cycle === undefined ? {} : { cycle }) };
      }
    }
    const message = definitions(el).find((d) => d.$type === 'bpmn:MessageEventDefinition');
    const messageRef = (message?.messageRef ?? el.messageRef) as ModdleElement | undefined;
    if (messageRef?.name !== undefined && messageRef.name.length > 0) node.messageName = messageRef.name;
    if (message !== undefined) {
      if (el.$type === 'bpmn:StartEvent') node.messageRole = 'start';
      else if (el.$type === 'bpmn:EndEvent') node.messageRole = 'end';
      else if (el.$type === 'bpmn:IntermediateThrowEvent') node.messageRole = 'throw';
      else node.messageRole = 'catch';
      // The simulator reads a gateway's message branch as a delay; a case waits for the message.
      if (node.type === 'timer' && el.$type === 'bpmn:IntermediateCatchEvent') node.type = 'messageCatch';
    }
    if (el.$type === 'bpmn:SendTask') node.messageRole = 'send';
    if (el.$type === 'bpmn:ReceiveTask') node.messageRole = 'receive';
    if (el.isForCompensation === true) node.forCompensation = true;
    if (node.type === 'compensationBoundary' || node.type === 'eventGateway' || node.type === 'messageCatch' || node.type === 'compensationThrow') {
      if (el.attachedToRef !== undefined) {
        const host = irIdOf.get(el.attachedToRef.id);
        if (host !== undefined) node.attachedTo = host;
      }
    }
    if (node.type === 'compensationThrow') {
      if (el.$type === 'bpmn:EndEvent') node.isEnd = true;
      const def = definitions(el).find((d) => d.$type === 'bpmn:CompensateEventDefinition');
      const target = def?.activityRef;
      if (target !== undefined) node.activityRef = irIdOf.get(target.id) ?? target.id;
    }
  }

  // Compensation handlers: the association from the compensation boundary.
  for (const a of associations) {
    const from = a.sourceRef === undefined ? undefined : irIdOf.get(a.sourceRef.id);
    const to = a.targetRef === undefined ? undefined : irIdOf.get(a.targetRef.id);
    if (from === undefined || to === undefined) continue;
    if (nodes[from]?.type === 'compensationBoundary') nodes[from].handler = to;
    else if (nodes[to]?.type === 'compensationBoundary') nodes[to].handler = from;
  }

  // Sequence flows that touch the added elements.
  const knownFlows = new Set(Object.keys(ir.flows).map(original));
  for (const f of sequenceFlows) {
    if (knownFlows.has(f.id)) continue;
    const from = f.sourceRef === undefined ? undefined : irIdOf.get(f.sourceRef.id);
    const to = f.targetRef === undefined ? undefined : irIdOf.get(f.targetRef.id);
    if (from === undefined || to === undefined) continue;
    const source = elements.get(original(from));
    flows[f.id] = { from, to, name: f.name ?? '', isDefault: (source?.['default'] as ModdleElement | undefined)?.id === f.id };
    nodes[from]!.outgoing.push(f.id);
    nodes[to]!.incoming.push(f.id);
    caseOnly.add(f.id);
  }
  return { id: ir.id, nodes, flows, ...(ir.subprocesses === undefined ? {} : { subprocesses: ir.subprocesses }), caseOnly };
}
