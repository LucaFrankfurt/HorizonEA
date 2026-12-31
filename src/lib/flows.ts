import { dataFlowsOf, highestClass } from "./data-flows";
import type { Application, DataObject, Flow, FlowStep, Interface, InterfaceDataObject } from "./db/schema";
import { visibleInMode, type ViewMode } from "./delta";
import type { DataClassification } from "./domain";

/**
 * Data flows as flows, in two ways. The way of a data object follows from the
 * interfaces that carry it: where it comes from, what it goes through and who
 * gets it. A named flow is what people have put in order: step by step over
 * several interfaces and data objects. Pure functions, also used in the browser.
 */
type Carrier = Pick<Interface, "id" | "name" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId">;

/** What one interface does on a way, seen in the direction of the edge. */
export interface WayCarrier {
  interfaceId: string;
  via: string | null;
  there: boolean;
  back: boolean;
}

/** Everything a data object does between two applications. */
export interface WayEdge {
  from: string;
  to: string;
  /** It also goes back, over the same or another interface. */
  bothWays: boolean;
  interfaceIds: string[];
  /** Applications that only pass it on, e.g. a message broker. */
  via: string[];
  /** Which interface goes which way and through what, in the order of `interfaceIds`. */
  carriers: WayCarrier[];
}

export interface Way {
  dataObjectId: string;
  /** Applications that hold it, the leading one first. */
  applicationIds: string[];
  /** Null when none is recorded, or when it has no part in this landscape. */
  leadingApplicationId: string | null;
  edges: WayEdge[];
}

/** The way of a data object through the applications and interfaces of the model. */
export function wayOf(
  model: {
    applications: Pick<Application, "id">[];
    interfaces: Carrier[];
    dataObjects: Pick<DataObject, "id" | "leadingApplicationId">[];
    interfaceDataObjects: Pick<InterfaceDataObject, "id" | "interfaceId" | "dataObjectId" | "direction">[];
  },
  dataObjectId: string,
): Way {
  const recorded = model.dataObjects.find((object) => object.id === dataObjectId)?.leadingApplicationId;
  const leading = model.applications.some(({ id }) => id === recorded) ? recorded! : null;
  const carriers = new Map(model.interfaces.map((i) => [i.id, i]));
  const edges = new Map<string, WayEdge>();
  for (const { interfaceId, from, to, bothWays } of dataFlowsOf({ interfaces: model.interfaces.map((i) => ({ ...i, dataFlow: null })), interfaceDataObjects: model.interfaceDataObjects.filter((link) => link.dataObjectId === dataObjectId) })) {
    const back = edges.get(`${to} ${from}`);
    const edge = back ?? edges.get(`${from} ${to}`) ?? { from, to, bothWays: false, interfaceIds: [], via: [], carriers: [] };
    edge.bothWays ||= bothWays || !!back;
    edge.interfaceIds.push(interfaceId);
    const via = carriers.get(interfaceId)!.viaApplicationId;
    if (via && !edge.via.includes(via)) edge.via.push(via);
    edge.carriers.push({ interfaceId, via, there: bothWays || !back, back: bothWays || !!back });
    if (!back) edges.set(`${from} ${to}`, edge);
  }
  const list = [...edges.values()];
  // Drawn from left to right, so what goes both ways starts at the end that has it first.
  for (const edge of list) {
    if (!edge.bothWays || edge.to !== leading) continue;
    [edge.from, edge.to] = [edge.to, edge.from];
    for (const carrier of edge.carriers) [carrier.there, carrier.back] = [carrier.back, carrier.there];
  }
  return { dataObjectId, leadingApplicationId: leading, applicationIds: [...new Set([...(leading ? [leading] : []), ...list.flatMap(({ from, to }) => [from, to])])], edges: list };
}

export interface FlowStepView {
  step: FlowStep;
  /** "3", or "3a" and "3b" for steps at the same time. */
  number: string;
  /** Applications in the direction of the data. Equal when the step happens inside one. */
  from: string;
  to: string;
  bothWays: boolean;
  via: string | null;
}

/** Steps at the same time. */
export type FlowStage = FlowStepView[];

/** The steps of a flow in their order. `missing` are those whose interface or application is not in the model, e.g. because it is only planned. */
export function stagesOf(
  model: { applications: Pick<Application, "id">[]; interfaces: Carrier[]; flowSteps: FlowStep[] },
  flowId: string,
): { stages: FlowStage[]; missing: FlowStep[] } {
  const carriers = new Map(model.interfaces.map((i) => [i.id, i]));
  const applications = new Set(model.applications.map(({ id }) => id));
  const missing: FlowStep[] = [];
  const positions = new Map<number, Omit<FlowStepView, "number">[]>();
  for (const step of model.flowSteps.filter((s) => s.flowId === flowId).sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))) {
    const carrier = carriers.get(step.interfaceId ?? "");
    const inside = applications.has(step.applicationId ?? "") ? step.applicationId : null;
    if (!carrier && !inside) {
      missing.push(step);
      continue;
    }
    const [source, target] = carrier ? [carrier.sourceApplicationId, carrier.targetApplicationId] : [inside!, inside!];
    const [from, to] = step.direction === "Target to source" ? [target, source] : [source, target];
    positions.set(step.position, [...(positions.get(step.position) ?? []), { step, from, to, bothWays: !!carrier && step.direction === "Both ways", via: carrier?.viaApplicationId ?? null }]);
  }
  const stages = [...positions.values()].map((views, i) => views.map((view, j) => ({ ...view, number: `${i + 1}${views.length > 1 ? String.fromCharCode(97 + (j % 26)) : ""}` })));
  return { stages, missing };
}

export interface FlowFacts {
  /** In the order in which the flow reaches them, those that pass something on included. */
  applicationIds: string[];
  dataObjectIds: string[];
  classification: DataClassification | null;
  personalData: boolean;
  /** SaaS that get data in one of the steps, or pass it on. */
  externalIds: string[];
}

/** What a flow touches. */
export function factsOf(
  stages: FlowStage[],
  model: { applications: Pick<Application, "id" | "hostingModel">[]; dataObjects: Pick<DataObject, "id" | "classification" | "personalData">[] },
): FlowFacts {
  const steps = stages.flat();
  const saas = new Set(model.applications.filter((a) => a.hostingModel === "SaaS").map((a) => a.id));
  const objects = model.dataObjects.filter((object) => steps.some(({ step }) => step.dataObjectId === object.id));
  const reached = steps.filter(({ from, to }) => from !== to).flatMap(({ from, to, bothWays, via }) => [...(via ? [via] : []), to, ...(bothWays ? [from] : [])]);
  return {
    applicationIds: [...new Set(steps.flatMap(({ from, via, to }) => [from, ...(via ? [via] : []), to]))],
    dataObjectIds: objects.map(({ id }) => id),
    classification: highestClass(objects.map((o) => o.classification)),
    personalData: objects.some((o) => o.personalData),
    externalIds: [...new Set(reached)].filter((id) => saas.has(id)),
  };
}

/** The applications and interfaces of one architecture state; what `stagesOf` misses there exists only in the other one, or in neither. An interface needs both its ends. */
export function modelIn<M extends { applications: Pick<Application, "id" | "architectureState">[]; interfaces: Pick<Interface, "sourceApplicationId" | "targetApplicationId" | "architectureState">[] }>(model: M, mode: ViewMode): M {
  const applications = model.applications.filter((a) => visibleInMode(a.architectureState, mode));
  const there = new Set(applications.map(({ id }) => id));
  return { ...model, applications, interfaces: model.interfaces.filter((i) => visibleInMode(i.architectureState, mode) && there.has(i.sourceApplicationId) && there.has(i.targetApplicationId)) };
}

export interface FlowPart {
  flow: Flow;
  steps: FlowStep[];
}

/** The flows that go through an interface or an application, with the steps that do. */
export function flowsThrough(model: { flows: Flow[]; flowSteps: FlowStep[]; interfaces: Carrier[] }, through: { interfaceId: string } | { applicationId: string }): FlowPart[] {
  const interfaceIds = new Set(
    "interfaceId" in through
      ? [through.interfaceId]
      : model.interfaces.filter((i) => [i.sourceApplicationId, i.targetApplicationId, i.viaApplicationId].includes(through.applicationId)).map((i) => i.id),
  );
  const applicationId = "applicationId" in through ? through.applicationId : null;
  return model.flows.flatMap((flow) => {
    const steps = model.flowSteps.filter((step) => step.flowId === flow.id && (interfaceIds.has(step.interfaceId ?? "") || (applicationId !== null && step.applicationId === applicationId)));
    return steps.length ? [{ flow, steps }] : [];
  });
}
