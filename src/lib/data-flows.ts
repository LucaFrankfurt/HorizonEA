import type { DataObject, Interface, InterfaceDataObject } from "./db/schema";
import { DATA_CLASSIFICATIONS, type DataClassification } from "./domain";

/**
 * The logical side of the landscape: which information goes from where to where,
 * whatever server or protocol it takes. An interface says who calls whom or who
 * sends; its links to data objects say what travels, and which way.
 */
export interface DataFlow {
  /** The link between interface and data object. */
  id: string;
  interfaceId: string;
  dataObjectId: string;
  /** Applications in the direction of the data. */
  from: string;
  to: string;
  bothWays: boolean;
}

export interface FlowModel {
  interfaces: Pick<Interface, "id" | "name" | "sourceApplicationId" | "targetApplicationId" | "dataFlow">[];
  dataObjects: Pick<DataObject, "id" | "name" | "classification" | "personalData" | "leadingApplicationId">[];
  interfaceDataObjects: Pick<InterfaceDataObject, "id" | "interfaceId" | "dataObjectId" | "direction">[];
}

export function dataFlowsOf(model: Pick<FlowModel, "interfaces" | "interfaceDataObjects">): DataFlow[] {
  const interfaces = new Map(model.interfaces.map((i) => [i.id, i]));
  return model.interfaceDataObjects.flatMap(({ id, interfaceId, dataObjectId, direction }) => {
    const carrier = interfaces.get(interfaceId);
    if (!carrier) return [];
    const { sourceApplicationId: source, targetApplicationId: target } = carrier;
    const [from, to] = direction === "Target to source" ? [target, source] : [source, target];
    return [{ id, interfaceId, dataObjectId, from, to, bothWays: direction === "Both ways" }];
  });
}

/** What carries several data objects is as confidential as the most confidential one. */
export const highestClass = (classes: DataClassification[]): DataClassification | null =>
  classes.length ? DATA_CLASSIFICATIONS[Math.max(...classes.map((c) => DATA_CLASSIFICATIONS.indexOf(c)))] : null;

/** The applications that have a data object: the leading one, and everyone it goes to or comes from. */
export function holdersOf(model: Pick<FlowModel, "interfaces" | "interfaceDataObjects" | "dataObjects">, dataObjectId: string) {
  const flows = dataFlowsOf(model).filter((flow) => flow.dataObjectId === dataObjectId);
  const leading = model.dataObjects.find((object) => object.id === dataObjectId)?.leadingApplicationId;
  const receives = new Set(flows.flatMap((flow) => (flow.bothWays ? [flow.from, flow.to] : [flow.to])));
  return [...new Set([...(leading ? [leading] : []), ...flows.flatMap((flow) => [flow.from, flow.to])])].map((applicationId) => ({
    applicationId,
    leading: applicationId === leading,
    receives: receives.has(applicationId),
  }));
}

export interface DataObjectSuggestion {
  name: string;
  interfaces: { id: string; name: string }[];
}

/** "Orders, deliveries and stock levels" → three names. */
const partsOf = (text: string) =>
  text
    .split(/[,;\n]|\s(?:and|und|&)\s/i)
    .map((part) => part.replace(/\s+/g, " ").replace(/^[\s\-–•]+|[\s.]+$/g, ""))
    .filter((part) => part.length > 1 && part.length <= 60);
const fold = (text: string) => text.toLowerCase();

/** Data objects that the free texts of the interfaces name and nobody has linked yet, the most frequent first. */
export function suggestDataObjects(model: FlowModel): DataObjectSuggestion[] {
  const objects = new Map(model.dataObjects.map((object) => [object.id, fold(object.name)]));
  const linked = new Set(model.interfaceDataObjects.map((link) => `${link.interfaceId} ${objects.get(link.dataObjectId)}`));
  const found = new Map<string, DataObjectSuggestion>();
  for (const { id, name, dataFlow } of model.interfaces) {
    for (const part of new Map(partsOf(dataFlow ?? "").map((text) => [fold(text), text])).values()) {
      if (linked.has(`${id} ${fold(part)}`)) continue;
      const known = found.get(fold(part)) ?? { name: `${part[0].toUpperCase()}${part.slice(1)}`, interfaces: [] };
      known.interfaces.push({ id, name });
      found.set(fold(part), known);
    }
  }
  return [...found.values()].sort((a, b) => b.interfaces.length - a.interfaces.length || a.name.localeCompare(b.name));
}
