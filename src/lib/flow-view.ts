import { dataFlowsOf, isSensitive } from "./data-flows";
import type { Application, DataObject, FlowStep, Interface, InterfaceDataObject } from "./db/schema";
import { visibleInMode, type ViewMode } from "./delta";
import type { ArchitectureState, DataDirection } from "./domain";
import { factsOf, modelIn, stagesOf, type FlowFacts, type FlowStage } from "./flows";
import type { InterfaceStatus } from "./observed";
import { pluralize } from "./utils";

/**
 * Everything the pages of named flows work out themselves: which steps exist in
 * an architecture state, how the order changes, and what a form can suggest.
 * Pure functions, used in the browser.
 */
export type FlowApplication = Pick<Application, "id" | "name" | "hostingModel" | "architectureState">;
export type FlowInterface = Pick<Interface, "id" | "name" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "protocol" | "architectureState">;
export type FlowDataObject = Pick<DataObject, "id" | "name" | "classification" | "personalData">;
export type FlowLink = Pick<InterfaceDataObject, "id" | "interfaceId" | "dataObjectId" | "direction">;

export interface FlowLandscape {
  applications: FlowApplication[];
  interfaces: FlowInterface[];
  dataObjects: FlowDataObject[];
  interfaceDataObjects: FlowLink[];
}

/** What a step needs and the architecture state does not have. Null when the step exists there. */
export function absenceOf(step: Pick<FlowStep, "interfaceId" | "applicationId">, model: Pick<FlowLandscape, "applications" | "interfaces">, mode: ViewMode): { name: string; state: ArchitectureState } | null {
  const carrier = model.interfaces.find((i) => i.id === step.interfaceId);
  const ends = carrier ? [carrier.sourceApplicationId, carrier.targetApplicationId] : [step.applicationId];
  const absent = [carrier, ...ends.map((id) => model.applications.find((a) => a.id === id))].find((record) => record && !visibleInMode(record.architectureState, mode));
  return absent ? { name: absent.name, state: absent.architectureState } : null;
}

export interface FlowSummary extends FlowFacts {
  stages: FlowStage[];
  /** Steps that do not exist in the architecture state. */
  missing: FlowStep[];
  /** Steps over an interface: only of these a call can be seen. */
  calls: number;
  /** Those with recorded calls; null when nothing is connected that could have seen one. */
  seen: number | null;
}

/** What a flow looks like in an architecture state. */
export function summaryOf(model: FlowLandscape & { flowSteps: FlowStep[] }, flowId: string, mode: ViewMode, observed: Record<string, InterfaceStatus>): FlowSummary {
  const { stages, missing } = stagesOf(modelIn(model, mode), flowId);
  const statuses = stages.flat().flatMap(({ step }) => (step.interfaceId ? [observed[step.interfaceId]] : []));
  const known = statuses.some((status) => status !== "not checked");
  return { stages, missing, ...factsOf(stages, model), calls: statuses.length, seen: known ? statuses.filter((status) => status === "seen").length : null };
}

/** Ids of the steps in their order; those in one list happen at the same time. */
export type StepOrder = string[][];

export const orderOf = (stages: FlowStage[]): StepOrder => stages.map((stage) => stage.map(({ step }) => step.id));

/** The steps in an order that is not stored yet. Those at the same time also keep it: when they were created would put them in another one. */
export function withOrder(steps: FlowStep[], order: StepOrder): FlowStep[] {
  const ids = order.flat();
  return steps.map((step) => ({ ...step, position: order.findIndex((stage) => stage.includes(step.id)) + 1, createdAt: new Date(ids.indexOf(step.id)) }));
}

/** Whether the stored positions say the same as an order. In which order those at the same time are listed is not stored. */
export const isStoredOrder = (steps: Pick<FlowStep, "id" | "position">[], order: StepOrder) => order.flat().length === steps.length && steps.every(({ id, position }) => order[position - 1]?.includes(id));

/** All steps of a flow in their order, whatever architecture state they belong to. */
export const allStages = (model: Pick<FlowLandscape, "applications" | "interfaces">, steps: FlowStep[], flowId: string) => stagesOf({ ...model, flowSteps: steps }, flowId).stages;

/** One place up (-1) or down (1). A step that happens at the same time as others first leaves them. */
export function moveStep(order: StepOrder, id: string, by: -1 | 1): StepOrder {
  const at = order.findIndex((stage) => stage.includes(id));
  const others = order[at].filter((other) => other !== id);
  if (others.length) return [...order.slice(0, at), ...(by < 0 ? [[id], others] : [others, [id]]), ...order.slice(at + 1)];
  const to = at + by;
  if (to < 0 || to >= order.length) return order;
  const next = [...order];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

/** Whether a step and those listed after it start together with the one listed before it, or once that is done. */
export function linkStep(order: StepOrder, id: string, together: boolean): StepOrder {
  const at = order.findIndex((stage) => stage.includes(id));
  const within = order[at].indexOf(id);
  if (together) return within || !at ? order : [...order.slice(0, at - 1), [...order[at - 1], ...order[at]], ...order.slice(at + 1)];
  return within ? [...order.slice(0, at), order[at].slice(0, within), order[at].slice(within), ...order.slice(at + 1)] : order;
}

/** Puts a new step after another one, and after those that happen at the same time. */
export const insertStep = (order: StepOrder, after: string, id: string): StepOrder => order.flatMap((stage) => (stage.includes(after) ? [stage, [id]] : [stage]));

/** What usually happens in a step over an interface, seen from its source, which calls or sends. */
export function suggestStepName(object: string, direction: DataDirection, target: string): string {
  if (direction === "Target to source") return `Get ${object} from ${target}`;
  return direction === "Both ways" ? `Exchange ${object} with ${target}` : `Send ${object} to ${target}`;
}

/** What the form of a step holds. `kind` is not stored: it follows from the application. */
export type StepValues = Record<"kind" | "interfaceId" | "applicationId" | "dataObjectId" | "direction" | "name" | "notes", string>;

function suggestedName(values: StepValues, { applications, interfaces, dataObjects }: FlowLandscape): string {
  const object = dataObjects.find((o) => o.id === values.dataObjectId)?.name;
  if (values.kind === "application") return object ? `Process ${object}` : "";
  const carrier = interfaces.find((i) => i.id === values.interfaceId);
  if (!carrier) return "";
  const target = applications.find((a) => a.id === carrier.targetApplicationId)!.name;
  return object ? suggestStepName(object, values.direction as DataDirection, target) : carrier.name;
}

/**
 * What follows from a choice in the form of a step: the data object when the
 * interface carries only one, its direction as the interface has it, and the
 * name as long as nobody has written another one.
 */
export function completeStep(values: StepValues, before: StepValues, model: FlowLandscape): StepValues {
  const next = { ...values };
  const linksOf = (interfaceId: string) => model.interfaceDataObjects.filter((link) => link.interfaceId === interfaceId);
  if (next.interfaceId !== before.interfaceId) {
    const here = linksOf(next.interfaceId);
    const fromBefore = linksOf(before.interfaceId).some((link) => link.dataObjectId === next.dataObjectId);
    if ((!next.dataObjectId || fromBefore) && !here.some((link) => link.dataObjectId === next.dataObjectId)) next.dataObjectId = here.length === 1 ? here[0].dataObjectId : "";
  }
  if (next.interfaceId !== before.interfaceId || next.dataObjectId !== before.dataObjectId) {
    const link = linksOf(next.interfaceId).find((l) => l.dataObjectId === next.dataObjectId);
    next.direction = link && link.direction !== "Both ways" ? link.direction : "Source to target";
  }
  if (next.name === before.name && (!before.name || before.name === suggestedName(before, model))) next.name = suggestedName(next, model);
  return next;
}

/** True for every way in which something can be missing: what connects an application of today with a planned one exists in neither state. */
const SEE_BOTH = "Choose Delta in the switch at the top to see both states together.";
export const NO_STEP_HERE = `None of its steps exists in this architecture state. ${SEE_BOTH}`;
export const carriedElsewhere = (count: number) => `${pluralize(count, "interface carries", "interfaces carry")} it, but not in this architecture state. ${SEE_BOTH}`;

/** For the question before an interface or an application is deleted: the steps of flows that go with it. Empty without any. */
export const lostSteps = (count: number, where: "over it" | "through it") =>
  count ? ` ${pluralize(count, "step")} of named flows ${count === 1 ? "goes" : "go"} ${where} and ${count === 1 ? "is" : "are"} deleted, too.` : "";

/** Sensitive data that a step takes to a SaaS, or through one. */
export interface OutsideStep {
  applicationId: string;
  dataObjectId: string;
  /** Interface and number of the steps that do. */
  steps: { interfaceId: string; number: string }[];
}

export function outsideSteps(stages: FlowStage[], { applications, dataObjects }: Pick<FlowLandscape, "applications" | "dataObjects">): OutsideStep[] {
  const outside = new Set(applications.filter((a) => a.hostingModel === "SaaS").map(({ id }) => id));
  const sensitive = new Set(dataObjects.filter(isSensitive).map(({ id }) => id));
  const found = new Map<string, OutsideStep>();
  for (const { step, number, from, to, via, bothWays } of stages.flat()) {
    const { interfaceId, dataObjectId } = step;
    if (!interfaceId || !dataObjectId || !sensitive.has(dataObjectId)) continue;
    for (const applicationId of new Set([via, to, bothWays ? from : null])) {
      if (!applicationId || !outside.has(applicationId)) continue;
      const key = `${applicationId} ${dataObjectId}`;
      const entry = found.get(key) ?? { applicationId, dataObjectId, steps: [] };
      entry.steps.push({ interfaceId, number });
      found.set(key, entry);
    }
  }
  return [...found.values()];
}

/**
 * The way of a data object as steps to start from: one for each interface that
 * carries it, first where it comes from, then everyone who gets it from there.
 */
export function draftSteps(model: FlowLandscape, object: Pick<DataObject, "id" | "name" | "leadingApplicationId">) {
  const flows = dataFlowsOf({
    interfaces: model.interfaces.map((i) => ({ ...i, dataFlow: null })),
    interfaceDataObjects: model.interfaceDataObjects.filter((link) => link.dataObjectId === object.id),
  });
  const ordered: typeof flows = [];
  let left = flows;
  const queue = object.leadingApplicationId ? [object.leadingApplicationId] : [];
  for (let i = 0; left.length; i++) {
    // What is not reached from the leading application starts with somebody who gets it from nobody.
    if (i === queue.length) queue.push((left.find((flow) => !left.some((other) => other.to === flow.from)) ?? left[0]).from);
    const out = left.filter((flow) => flow.from === queue[i] || (flow.bothWays && flow.to === queue[i]));
    left = left.filter((flow) => !out.includes(flow));
    ordered.push(...out);
    queue.push(...out.map((flow) => (flow.from === queue[i] ? flow.to : flow.from)));
  }
  const nameOf = new Map(model.applications.map((a) => [a.id, a.name]));
  const names = new Set<string>();
  return ordered.map(({ id, interfaceId }) => {
    const carrier = model.interfaces.find((i) => i.id === interfaceId)!;
    const { direction } = model.interfaceDataObjects.find((link) => link.id === id)!;
    const suggested = suggestStepName(object.name, direction, nameOf.get(carrier.targetApplicationId)!);
    const name = (names.has(suggested) ? `${suggested} (${carrier.name})` : suggested).slice(0, 200); // as long as a name may be
    names.add(name);
    return { name, interfaceId, direction };
  });
}
