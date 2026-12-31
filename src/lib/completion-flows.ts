import type { Row } from "./api/records";
import type { CompletionStep, StepChange } from "./completion";
import type { LoadedModel } from "./data/portfolio";
import type { Interface } from "./db/schema";
import type { DataDirection } from "./domain";
import { isOperational } from "./risk";
import { keepsData } from "./runtime";
import { listNames } from "./utils";

/** What the other parts of the plan have found out about the applications. */
export interface CompletionScope {
  model: LoadedModel;
  /** Applications the initiative replaces or switches off. */
  retired: ReadonlySet<string>;
  /** Applications it introduces or keeps. */
  kept: ReadonlySet<string>;
  /** Retired application → what the initiative puts in its place, if it says so. */
  replacements: ReadonlyMap<string, string[]>;
  nameOf: (applicationId: string) => string;
  /** Why a retired application may stay after all. */
  doubts: (applicationId: string) => string[];
  /** Other open initiatives that map the application. */
  changedElsewhere: (applicationId: string) => string[];
  propose: (name: string, group: CompletionStep["group"], text: string, changes: StepChange | StepChange[], cautions?: string[]) => void;
}

const TURNED: Record<DataDirection, DataDirection> = { "Source to target": "Target to source", "Target to source": "Source to target", "Both ways": "Both ways" };
const endsOf = (iface: Interface) => [iface.sourceApplicationId, iface.targetApplicationId];

/**
 * Who stands where a retired application stood for something else. `id` is null
 * when the replacement is one of `ends` itself: nothing is in between any more.
 * Undefined as long as nothing has to change or the initiative names nobody.
 */
function replacementOf({ replacements, nameOf, doubts }: CompletionScope, retiredId: string | null, ...ends: string[]) {
  const named = replacements.get(retiredId ?? "");
  if (!retiredId || !named) return;
  const itself = named.find((candidate) => ends.includes(candidate));
  const others = named.filter((candidate) => candidate !== (itself ?? named[0]));
  return { id: itself ? null : named[0], before: nameOf(retiredId), cautions: [...doubts(retiredId), ...(others.length ? [`The initiative also names ${listNames(others.map(nameOf))}`] : [])] };
}

/** Where the applications run: planned places become current, places that were to go are gone, and so are those of retired applications. */
export function proposePlaces(scope: CompletionScope) {
  const { model, retired, kept, nameOf, doubts, changedElsewhere, propose } = scope;
  const assets = new Map(model.assets.map((asset) => [asset.id, asset.name]));
  for (const link of model.applicationAssets) {
    const { id, applicationId, assetId, environment, architectureState: state } = link;
    const name = nameOf(applicationId);
    const place = `${assets.get(assetId)}${environment ? ` (${environment})` : ""}`;
    const runs = keepsData(link) ? "keeps its data on" : "runs on";
    const change = (set: StepChange["set"]): StepChange => ({ key: "applicationAsset", recordId: id, set });
    if (retired.has(applicationId) || (kept.has(applicationId) && state === "As-Is")) {
      propose(`leave:${id}`, "IT assets", `${name} no longer ${runs} ${place}`, change(null), retired.has(applicationId) ? doubts(applicationId) : changedElsewhere(applicationId));
      continue;
    }
    if (kept.has(applicationId) && state === "To-Be") propose(`place:${id}`, "IT assets", `${name} ${runs} ${place}`, change({ architectureState: "Both" }), changedElsewhere(applicationId));
    const entry = replacementOf(scope, link.entryApplicationId, applicationId);
    if (entry) {
      const text = entry.id ? `${nameOf(entry.id)} stands in front of ${name} on ${place} instead of ${entry.before}` : `Nothing stands in front of ${name} on ${place} any more: ${name} itself replaces ${entry.before}`;
      propose(`entry:${id}`, "IT assets", text, change({ entryApplicationId: entry.id }), entry.cautions);
    }
  }
}

/**
 * Interfaces of retired applications are removed and planned ones become
 * current. What only the removed ones said about the data is handed over to
 * their successors, or the step says that nobody carries it on.
 */
export function proposeInterfaces(scope: CompletionScope) {
  const { model, retired, kept, replacements, nameOf, doubts, propose } = scope;
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const objects = new Map(model.dataObjects.map((object) => [object.id, object.name]));
  const isCurrent = (id: string) => {
    const app = applications.get(id)!;
    return !retired.has(id) && (kept.has(id) || (isOperational(app) && app.architectureState !== "To-Be"));
  };
  const titleOf = (iface: Interface) => `"${iface.name}" (${endsOf(iface).map(nameOf).join(" → ")})`;
  /** The application itself, or whoever takes its place. */
  const heirsOf = (id: string) => (retired.has(id) ? (replacements.get(id) ?? []) : [id]);

  /** Whether it connects `from` with `to`: "same" or "turned" round. */
  const joins = (iface: Interface, from: string[], to: string[]) => {
    const [source, target] = endsOf(iface);
    return from.includes(source) && to.includes(target) ? "same" : from.includes(target) && to.includes(source) ? "turned" : null;
  };
  /** Interfaces of the target landscape between the same two ends, once the retired ones are replaced. */
  const successorsOf = (iface: Interface) => {
    const [from, to] = endsOf(iface).map(heirsOf);
    return model.interfaces.filter((other) => other !== iface && other.architectureState !== "As-Is" && joins(other, from, to));
  };
  /** What is planned instead of an interface that a retired application passes on. */
  const plannedInstead = (iface: Interface) => {
    const via = iface.viaApplicationId;
    if (!via || !retired.has(via) || iface.architectureState !== "As-Is" || endsOf(iface).some((id) => retired.has(id))) return [];
    return successorsOf(iface).filter((other) => other.architectureState === "To-Be" && (other.name === iface.name || replacements.get(via)?.includes(other.viaApplicationId ?? "")));
  };
  const takingOver = new Set(model.interfaces.flatMap(plannedInstead));

  /** Successor → what it takes over from the removed interfaces. */
  const handedOver = new Map<Interface, { from: Set<string>; links: Map<string, Row & { direction: DataDirection }>; cautions: string[] }>();
  function remove(iface: Interface) {
    const cautions = [...new Set([...endsOf(iface), iface.viaApplicationId ?? ""].flatMap(doubts))];
    const links = model.interfaceDataObjects.filter((link) => link.interfaceId === iface.id);
    const planned = plannedInstead(iface);
    const successors = planned.length ? planned : successorsOf(iface);
    const carried = new Set(model.interfaceDataObjects.filter((link) => successors.some((next) => next.id === link.interfaceId)).map((link) => link.dataObjectId));
    const missing = links.filter((link) => !carried.has(link.dataObjectId));
    const [from, to] = endsOf(iface).map(heirsOf);
    // Several successors divide the data among themselves, and only a person knows how.
    const heir = successors.find((next) => next.name === iface.name) ?? (successors.length === 1 ? successors[0] : undefined);
    if (missing.length && heir) {
      const known = handedOver.get(heir) ?? { from: new Set<string>(), links: new Map<string, Row & { direction: DataDirection }>(), cautions: [] };
      for (const { dataObjectId, direction, notes } of missing) {
        const way = joins(heir, from, to) === "same" ? direction : TURNED[direction];
        const other = known.links.get(dataObjectId);
        known.links.set(dataObjectId, { interfaceId: heir.id, dataObjectId, direction: other && other.direction !== way ? "Both ways" : way, notes: other?.notes ?? notes });
      }
      handedOver.set(heir, { from: known.from.add(`"${iface.name}"`), links: known.links, cautions: [...new Set([...known.cautions, ...cautions])] });
    } else if (missing.length && from.some((a) => to.some((b) => a !== b))) {
      const lost = listNames(missing.map((link) => objects.get(link.dataObjectId)!));
      cautions.push(`No interface between ${listNames(from.map(nameOf))} and ${listNames(to.map(nameOf))} carries ${lost} yet. Document that first, or tick this if the data takes another way now or is no longer needed`);
    }
    const along = links.length ? `, with its link${links.length > 1 ? "s" : ""} to ${listNames(links.map((link) => objects.get(link.dataObjectId)!))}` : "";
    propose(`drop:${iface.id}`, "Interfaces", `${titleOf(iface)} is removed${along}`, { key: "interface", recordId: iface.id, set: null }, cautions);
  }

  for (const iface of model.interfaces) {
    const ends = endsOf(iface);
    if (ends.some((id) => retired.has(id)) || plannedInstead(iface).length) {
      remove(iface);
      continue;
    }
    const through = iface.viaApplicationId ? [iface.viaApplicationId] : [];
    const via = replacementOf(scope, iface.viaApplicationId, ...ends);
    if (via) {
      const text = via.id ? `${titleOf(iface)} is passed on by ${nameOf(via.id)} instead of ${via.before}` : `${titleOf(iface)} needs nothing in between any more: one of the two replaces ${via.before}`;
      propose(`via:${iface.id}`, "Interfaces", text, { key: "interface", recordId: iface.id, set: { viaApplicationId: via.id } }, via.cautions);
    }
    if (iface.architectureState === "To-Be" && (takingOver.has(iface) || [...ends, ...through].some((id) => kept.has(id))) && [...ends, ...through.flatMap(heirsOf)].every(isCurrent)) {
      propose(`current:${iface.id}`, "Interfaces", `${titleOf(iface)} is in use`, { key: "interface", recordId: iface.id, set: { architectureState: "Both" } });
    }
  }

  // ---- data objects ----
  for (const [heir, { from, links, cautions }] of handedOver) {
    const carries = listNames([...links.keys()].map((id) => objects.get(id)!));
    propose(`carry:${heir.id}`, "Data objects", `${titleOf(heir)} carries ${carries}, as ${listNames([...from])} did`, [...links.values()].map((set): StepChange => ({ key: "interfaceDataObject", recordId: null, set })), cautions);
  }
  for (const object of model.dataObjects) {
    const leading = replacementOf(scope, object.leadingApplicationId);
    if (leading) {
      propose(`lead:${object.id}`, "Data objects", `${nameOf(leading.id!)} is the leading application of ${object.name} instead of ${leading.before}`, { key: "dataObject", recordId: object.id, set: { leadingApplicationId: leading.id } }, leading.cautions);
    }
  }
}
