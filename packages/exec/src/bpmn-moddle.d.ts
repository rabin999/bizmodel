// Minimal ambient declaration for `bpmn-moddle` 10.x (the package ships no constructor types):
// only what `graph.ts` reads.
declare module 'bpmn-moddle' {
  export interface ModdleElement {
    $type: string;
    id: string;
    name?: string;
    rootElements?: ModdleElement[];
    flowElements?: ModdleElement[];
    artifacts?: ModdleElement[];
    eventDefinitions?: ModdleElement[];
    eventDefinitionRef?: ModdleElement[];
    attachedToRef?: ModdleElement;
    sourceRef?: ModdleElement;
    targetRef?: ModdleElement;
    isForCompensation?: boolean;
    messageRef?: ModdleElement;
    activityRef?: ModdleElement;
    timeDuration?: ModdleElement;
    timeDate?: ModdleElement;
    timeCycle?: ModdleElement;
    body?: string;
    loopCharacteristics?: ModdleElement;
    [key: string]: unknown;
  }
  export interface FromXmlResult {
    rootElement: ModdleElement;
    warnings: unknown[];
  }
  export interface Moddle {
    fromXML(xml: string): Promise<FromXmlResult>;
    toXML(element: ModdleElement, options?: { format?: boolean }): Promise<{ xml: string }>;
    create(type: string, attrs?: Record<string, unknown>): ModdleElement;
  }
  export function BpmnModdle(packages?: Record<string, unknown>): Moddle;
}
