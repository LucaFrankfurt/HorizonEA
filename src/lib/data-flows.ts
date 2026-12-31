import type { Application, DataObject, Interface, InterfaceDataObject } from "./db/schema";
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

/** A data object as one interface carries it. */
export interface CarriedObject extends Pick<DataObject, "id" | "name" | "classification" | "personalData">, Pick<InterfaceDataObject, "direction"> {
  linkId: string;
}

/** The data objects of every interface that has some, by name. */
export function carriedObjects({ dataObjects, interfaceDataObjects }: Pick<FlowModel, "dataObjects" | "interfaceDataObjects">): Map<string, CarriedObject[]> {
  const objects = new Map(dataObjects.map((object) => [object.id, object]));
  const carried = new Map<string, CarriedObject[]>();
  for (const { id: linkId, interfaceId, dataObjectId, direction } of interfaceDataObjects) {
    const { id, name, classification, personalData } = objects.get(dataObjectId)!;
    carried.set(interfaceId, [...(carried.get(interfaceId) ?? []), { linkId, id, name, classification, personalData, direction }].sort((a, b) => a.name.localeCompare(b.name)));
  }
  return carried;
}

/** What carries several data objects is as confidential as the most confidential one. */
export const highestClass = (classes: DataClassification[]): DataClassification | null =>
  classes.length ? DATA_CLASSIFICATIONS[Math.max(...classes.map((c) => DATA_CLASSIFICATIONS.indexOf(c)))] : null;

/** The applications that have a data object: the leading one, if it is among those of the model, and everyone it goes to or comes from. */
export function holdersOf(model: Pick<FlowModel, "interfaces" | "interfaceDataObjects" | "dataObjects"> & { applications: Pick<Application, "id">[] }, dataObjectId: string) {
  const flows = dataFlowsOf(model).filter((flow) => flow.dataObjectId === dataObjectId);
  const recorded = model.dataObjects.find((object) => object.id === dataObjectId)?.leadingApplicationId;
  // An application of the other architecture state holds nothing in this one.
  const leading = model.applications.some(({ id }) => id === recorded) ? recorded : null;
  const receives = new Set(flows.flatMap((flow) => (flow.bothWays ? [flow.from, flow.to] : [flow.to])));
  const sends = new Set(flows.flatMap((flow) => (flow.bothWays ? [flow.from, flow.to] : [flow.from])));
  return [...new Set([...(leading ? [leading] : []), ...flows.flatMap((flow) => [flow.from, flow.to])])].map((applicationId) => ({
    applicationId,
    leading: applicationId === leading,
    receives: receives.has(applicationId),
    sends: sends.has(applicationId),
  }));
}

/** Data that needs a second look before it leaves the house or goes over an open line. */
export const isSensitive = ({ classification, personalData }: Pick<DataObject, "classification" | "personalData">) =>
  personalData || classification === "Confidential" || classification === "Restricted";

const OPEN = new Set(["http", "ws", "ftp", "tftp", "telnet", "ldap"]);
const PROTECTED = new Set(["https", "wss", "sftp", "ftps", "ldaps", "ssh", "tls", "mtls", "ssl", "starttls", "vpn", "encrypted"]);

/** "not encrypted", "without TLS" and "no transport encryption" name a protection that is missing. */
const MISSING = /\b(?:not|no|non|without|ohne|kein|keine)[\s-]+(?:(\w+)[\s-]+)?(?:encrypted|encryption|tls|ssl)\b/g;

/** Whether the protocol, a free text, plainly names one without encryption, or says that there is none. "HTTP over TLS", "HTTP(S)" and "HTTP/2" do not, and neither does "REST". */
export function isUnencrypted(protocol: string | null | undefined): boolean {
  const text = (protocol ?? "").toLowerCase();
  // "No client TLS" only means that the caller shows no certificate.
  const saysSo = /\bun(?:encrypted|verschlüsselt)/.test(text) || [...text.matchAll(MISSING)].some(([, which]) => which !== "client" && which !== "mutual");
  const words = text
    .replace(MISSING, " ")
    // On its own WS is WebSocket, but JAX-WS and WS-Security are about web services.
    .replace(/\bjax-ws\b|\bws-[\w*]+/g, " ")
    .replace(/\b(http|ws|ftp|ldap)(?:\(s\)|\/s\b)/g, "$1s")
    .replace(/\bhttp\/?[23]\b/g, " ")
    .split(/[^a-z]+/);
  return (saysSo || words.some((word) => OPEN.has(word))) && !words.some((word) => PROTECTED.has(word));
}

/** Something a person should look at. It follows from what is documented and is no verdict: contracts and tunnels are not known here. */
export interface FlowCheck {
  /** external = goes to a SaaS, or through one. unencrypted = goes over a protocol without encryption. */
  kind: "external" | "unencrypted";
  /** The SaaS; null for "unencrypted". */
  applicationId: string | null;
  interfaceIds: string[];
}

export interface CheckModel extends Pick<FlowModel, "dataObjects" | "interfaceDataObjects"> {
  interfaces: (FlowModel["interfaces"][number] & Pick<Interface, "protocol" | "viaApplicationId">)[];
  applications: Pick<Application, "id" | "hostingModel">[];
}

/** Every SaaS that gets a data object or passes it on, with the interfaces that lead there. */
export function externalRecipients(model: Pick<CheckModel, "interfaces" | "interfaceDataObjects" | "applications">, dataObjectId: string): Map<string, string[]> {
  const outside = new Set(model.applications.filter((a) => a.hostingModel === "SaaS").map((a) => a.id));
  const viaOf = new Map(model.interfaces.map((i) => [i.id, i.viaApplicationId]));
  const recipients = new Map<string, string[]>();
  for (const { from, to, bothWays, interfaceId, dataObjectId: id } of dataFlowsOf(model)) {
    if (id !== dataObjectId) continue;
    for (const recipient of [to, bothWays ? from : null, viaOf.get(interfaceId)]) {
      if (recipient && outside.has(recipient)) recipients.set(recipient, [...(recipients.get(recipient) ?? []), interfaceId]);
    }
  }
  return recipients;
}

export function checksOf(model: CheckModel, dataObjectId: string): FlowCheck[] {
  const object = model.dataObjects.find(({ id }) => id === dataObjectId);
  if (!object || !isSensitive(object)) return [];
  const carriers = new Set(model.interfaceDataObjects.filter((link) => link.dataObjectId === dataObjectId).map((link) => link.interfaceId));
  const unencrypted = model.interfaces.filter((i) => carriers.has(i.id) && isUnencrypted(i.protocol)).map((i) => i.id);
  return [
    ...[...externalRecipients(model, dataObjectId)].map(([applicationId, interfaceIds]): FlowCheck => ({ kind: "external", applicationId, interfaceIds })),
    ...(unencrypted.length ? [{ kind: "unencrypted" as const, applicationId: null, interfaceIds: unencrypted }] : []),
  ];
}

export interface DataObjectSuggestion {
  name: string;
  /** The data object of this name, when there is one already. Then only the links are missing. */
  dataObjectId: string | null;
  interfaces: { id: string; name: string }[];
}

/**
 * "Orders, deliveries (daily, XML) and stock levels" → three names. What is in
 * brackets or follows "e.g." describes and is left out. "1,000 orders" and
 * "pre- and post-trade data" are one name each.
 */
const partsOf = (text: string) =>
  text
    .replace(/\([^()]*\)/g, " ")
    .split(/(?<!\S-)(?:(?<!\d),|,(?!\d)|\s(?:and|und|&)\s)|[;\n]/i)
    .map((part) => part.replace(/\s+/g, " ").replace(/^[\s\-–•]+|[\s.…]+$/g, ""))
    .filter((part) => part.length > 1 && part.length <= 60 && !/^((etc|usw)$|e\.\s?g\b|z\.\s?b\b)/i.test(part));

/** For comparing names: "Deliveries" and "delivery" are the same thing. */
const foldName = (name: string) =>
  name
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/ies$/, "y")
    .replace(/(ss|x|ch|sh)es$/, "$1")
    .replace(/([^su])s$/, "$1");

/** Data objects that the free texts of the interfaces name and nobody has linked yet, the most frequent first. */
export function suggestDataObjects(model: FlowModel): DataObjectSuggestion[] {
  const objects = new Map(model.dataObjects.map((object) => [object.id, object]));
  const byName = new Map(model.dataObjects.map((object) => [foldName(object.name), object]));
  const linked = new Map<string, Set<string>>();
  for (const { interfaceId, dataObjectId } of model.interfaceDataObjects) {
    const object = objects.get(dataObjectId);
    if (object) linked.set(interfaceId, (linked.get(interfaceId) ?? new Set()).add(foldName(object.name)));
  }
  const found = new Map<string, DataObjectSuggestion>();
  for (const { id, name, dataFlow } of model.interfaces) {
    const parts = new Map(partsOf(dataFlow ?? "").map((text) => [foldName(text), text]));
    const there = linked.get(id) ?? new Set();
    // People may give an object another name than the text has. With as many links as names, nothing is missing.
    if (there.size >= parts.size) continue;
    for (const [key, text] of parts) {
      if (there.has(key)) continue;
      const object = byName.get(key);
      const known = found.get(key) ?? { name: object?.name ?? `${text[0].toUpperCase()}${text.slice(1)}`, dataObjectId: object?.id ?? null, interfaces: [] };
      known.interfaces.push({ id, name });
      found.set(key, known);
    }
  }
  return [...found.values()].sort((a, b) => b.interfaces.length - a.interfaces.length || a.name.localeCompare(b.name));
}
