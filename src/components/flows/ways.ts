import { externalRecipients } from "@/lib/data-flows";
import type { Application, DataObject, Interface, InterfaceDataObject } from "@/lib/db/schema";
import { interfaceDelta, visibleInMode, type DeltaStatus, type ViewMode } from "@/lib/delta";
import { wayOf, type Way } from "@/lib/flows";
import type { DiagramApplication } from "./way-layout";

/** What the browser needs to draw ways in every architecture state. */
export interface WaysModel {
  applications: Pick<Application, "id" | "name" | "hostingModel" | "architectureState">[];
  interfaces: Pick<Interface, "id" | "name" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "architectureState">[];
  dataObjects: Pick<DataObject, "id" | "name" | "classification" | "personalData" | "leadingApplicationId">[];
  interfaceDataObjects: Pick<InterfaceDataObject, "id" | "interfaceId" | "dataObjectId" | "direction">[];
}

/** Without the rest of the records, for one data object or for all of them. */
export function waysModel(model: WaysModel, dataObjectId?: string): WaysModel {
  const links = model.interfaceDataObjects.filter((link) => !dataObjectId || link.dataObjectId === dataObjectId);
  const carriers = new Set(links.map((link) => link.interfaceId));
  const dataObjects = model.dataObjects.filter((object) => !dataObjectId || object.id === dataObjectId);
  const interfaces = model.interfaces.filter((i) => carriers.has(i.id));
  const involved = new Set([...dataObjects.map((object) => object.leadingApplicationId), ...interfaces.flatMap((i) => [i.sourceApplicationId, i.targetApplicationId, i.viaApplicationId])]);
  return {
    applications: model.applications.filter((a) => involved.has(a.id)).map(({ id, name, hostingModel, architectureState }) => ({ id, name, hostingModel, architectureState })),
    interfaces: interfaces.map(({ id, name, sourceApplicationId, targetApplicationId, viaApplicationId, architectureState }) => ({ id, name, sourceApplicationId, targetApplicationId, viaApplicationId, architectureState })),
    dataObjects: dataObjects.map(({ id, name, classification, personalData, leadingApplicationId }) => ({ id, name, classification, personalData, leadingApplicationId })),
    interfaceDataObjects: links.map(({ id, interfaceId, dataObjectId: objectId, direction }) => ({ id, interfaceId, dataObjectId: objectId, direction })),
  };
}

/** Names and marks for the pictures. What changes is only said in the delta view. */
export function diagramNames({ applications, interfaces }: Pick<WaysModel, "applications" | "interfaces">, mode: ViewMode) {
  return {
    applications: Object.fromEntries(applications.map((a): [string, DiagramApplication] => [a.id, { name: a.name, external: a.hostingModel === "SaaS", ...(mode === "delta" && { delta: interfaceDelta(a) }) }])),
    interfaces: Object.fromEntries(interfaces.map((i) => [i.id, i.name])),
    deltas: mode === "delta" ? Object.fromEntries(interfaces.map((i): [string, DeltaStatus] => [i.id, interfaceDelta(i)])) : undefined,
  };
}

export interface WayFilters {
  q: string;
  classification: string;
  personal: boolean;
  /** Only what a SaaS gets or passes on. */
  outside: boolean;
  /** Name of an application on the way. */
  application: string;
}
export const NO_FILTERS: WayFilters = { q: "", classification: "", personal: false, outside: false, application: "" };

export interface DataWay {
  object: WaysModel["dataObjects"][number];
  way: Way;
}

/** The ways of the data objects in an architecture state. Search also finds what is on the way. */
export function waysIn(model: WaysModel, mode: ViewMode, { q, classification, personal, outside, application }: WayFilters = NO_FILTERS): DataWay[] {
  const here = {
    ...model,
    applications: model.applications.filter((a) => visibleInMode(a.architectureState, mode)),
    interfaces: model.interfaces.filter((i) => visibleInMode(i.architectureState, mode)).map((i) => ({ ...i, dataFlow: null, protocol: null })),
  };
  const names = new Map([...model.applications, ...model.interfaces].map(({ id, name }) => [id, name]));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return model.dataObjects.flatMap((object) => {
    if ((classification && object.classification !== classification) || (personal && !object.personalData)) return [];
    const way = wayOf(here, object.id);
    const applications = [...way.applicationIds, ...way.edges.flatMap((edge) => edge.via)].map((id) => names.get(id)!);
    const text = [object.name, ...applications, ...way.edges.flatMap((edge) => edge.interfaceIds.map((id) => names.get(id)!))].join(" ").toLowerCase();
    if (!words.every((word) => text.includes(word)) || (application && !applications.includes(application))) return [];
    return outside && !externalRecipients(here, object.id).size ? [] : [{ object, way }];
  });
}
