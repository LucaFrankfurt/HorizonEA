import type { Row } from "./api/records";
import type { CompletionStep, StepChange } from "./completion";
import type { LoadedModel } from "./data/portfolio";
import type { FlowStep, Interface } from "./db/schema";
import type { DataDirection } from "./domain";
import { modelIn } from "./flows";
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

/** Where a step can go when the interface or application it needs is removed. */
type Place = Partial<Pick<FlowStep, "interfaceId" | "applicationId" | "direction">>;

/**
 * Old step → the one its flow has at a new place already. The old one is then
 * removed instead of moved. A step stands in for one at the same position with
 * the same name. A planned one also does when only the data object is the same,
 * or when it has the same name at another position. The name is the same as well
 * when it says the new application instead of the old one, as the form suggests
 * it. Data that goes the other way is another step, a call and its answer.
 * Each stands in for one step only, the closest. Whatever else is alike
 * moves: a step too many is easy to see and to delete, one that is gone is not.
 */
function standInsOf({ model, replacements, nameOf }: CompletionScope, placesOf: (step: FlowStep) => Place[]): Map<FlowStep, FlowStep> {
  const today = modelIn(model, "as-is");
  const current = new Set([...today.interfaces, ...today.applications].map(({ id }) => id));
  const pairs = model.flowSteps.flatMap((step) => {
    const places = placesOf(step);
    if (!places.length) return [];
    const names = [step.name, ...[...replacements].flatMap(([from, to]) => to.map((id) => step.name.replaceAll(nameOf(from), () => nameOf(id))))];
    const there = model.flowSteps.filter((other) => other.flowId === step.flowId && places.some(({ direction, ...place }) => (!direction || other.direction !== TURNED[direction] || direction === "Both ways") && Object.entries(place).every(([field, value]) => other[field as keyof Place] === value)));
    return there.flatMap((other) => {
      const distance = Math.abs(other.position - step.position);
      const [sameName, sameData] = [names.includes(other.name), !!step.dataObjectId && other.dataObjectId === step.dataObjectId];
      const isPlanned = !current.has((other.interfaceId ?? other.applicationId)!);
      return (sameName && (!distance || isPlanned)) || (sameData && !distance && isPlanned) ? [{ step, other, distance, sameName }] : [];
    });
  });
  const standIns = new Map<FlowStep, FlowStep>();
  const used = new Set<FlowStep>();
  for (const { step, other } of pairs.sort((a, b) => a.distance - b.distance || Number(b.sameName) - Number(a.sameName))) {
    if (standIns.has(step) || used.has(other)) continue;
    standIns.set(step, other);
    used.add(other);
  }
  return standIns;
}

/** `"A" and "B"`, each once. */
const inQuotes = (names: string[]) => listNames([...new Set(names)].sort((a, b) => a.localeCompare(b)).map((name) => `"${name}"`));

/**
 * Interfaces of retired applications are removed and planned ones become
 * current. What only the removed ones said about the data is handed over to
 * their successors, or the step says that nobody carries it on. The same goes
 * for the steps of flows, unless the flow has the new step already. They move
 * together with the removal: on their own they would be deleted with the
 * interface, or leave one that stays.
 */
export function proposeInterfaces(scope: CompletionScope) {
  const { model, retired, kept, replacements, nameOf, doubts, propose } = scope;
  const applications = new Map(model.applications.map((a) => [a.id, a]));
  const objects = new Map(model.dataObjects.map((object) => [object.id, object.name]));
  const flows = new Map(model.flows.map((flow) => [flow.id, flow.name]));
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
  /** The interfaces that are removed, each with those that take its place. */
  const removed = new Map<Interface, Interface[]>();
  for (const iface of model.interfaces) {
    const planned = plannedInstead(iface);
    if (planned.length || endsOf(iface).some((id) => retired.has(id))) removed.set(iface, planned.length ? planned : successorsOf(iface));
  }
  /** Where the data of an old interface goes over a new one, as seen from the new one. */
  const over = (next: Interface, iface: Interface, direction: DataDirection) => {
    const [from, to] = endsOf(iface).map(heirsOf);
    return joins(next, from, to) === "same" ? direction : TURNED[direction];
  };
  const standIns = standInsOf(scope, (step) => {
    if (step.applicationId) return (replacements.get(step.applicationId) ?? []).map((applicationId) => ({ applicationId }));
    const iface = model.interfaces.find(({ id }) => id === step.interfaceId)!;
    return (removed.get(iface) ?? []).map((next) => ({ interfaceId: next.id, direction: over(next, iface, step.direction) }));
  });

  /** What becomes of the steps over an interface that goes. `lost` names the flow of every step that nothing takes over; those are deleted with the interface. */
  function proposeSteps(iface: Interface, successors: Interface[], heir: Interface | undefined) {
    const taken = new Map<Interface, string[]>();
    const replaced: string[] = [];
    const lost: string[] = [];
    const changes: StepChange[] = [];
    for (const step of model.flowSteps.filter(({ interfaceId }) => interfaceId === iface.id)) {
      const flow = flows.get(step.flowId)!;
      const standIn = standIns.get(step);
      if (standIn) {
        replaced.push(`. "${flow}" has "${standIn.name}" over ${titleOf(successors.find(({ id }) => id === standIn.interfaceId)!)} already, so the old step "${step.name}" is removed`);
        changes.push({ key: "flowStep", recordId: step.id, set: null });
        continue;
      }
      const carrying = successors.filter((next) => model.interfaceDataObjects.some((link) => link.interfaceId === next.id && link.dataObjectId === step.dataObjectId));
      const next = carrying.length === 1 ? carrying[0] : heir;
      if (!next) {
        lost.push(flow);
        continue;
      }
      taken.set(next, [...(taken.get(next) ?? []), flow]);
      changes.push({ key: "flowStep", recordId: step.id, set: { interfaceId: next.id, direction: over(next, iface, step.direction) } });
    }
    const text = [...taken].map(([next, names]) => `. ${inQuotes(names)} ${new Set(names).size > 1 ? "go" : "goes"} over ${titleOf(next)} instead`);
    text.push(...replaced.sort());
    if (lost.length) text.push(`. ${inQuotes(lost)} ${new Set(lost).size > 1 ? "lose" : "loses"} ${lost.length > 1 ? `${lost.length} steps` : "a step"}`);
    return { text: text.join(""), changes, lost };
  }

  /** Successor → what it takes over from the removed interfaces. */
  const handedOver = new Map<Interface, { from: Set<string>; links: Map<string, Row & { direction: DataDirection }>; cautions: string[] }>();
  function remove(iface: Interface, successors: Interface[]) {
    const cautions = [...new Set([...endsOf(iface), iface.viaApplicationId ?? ""].flatMap(doubts))];
    const links = model.interfaceDataObjects.filter((link) => link.interfaceId === iface.id);
    const carried = new Set(model.interfaceDataObjects.filter((link) => successors.some((next) => next.id === link.interfaceId)).map((link) => link.dataObjectId));
    const missing = links.filter((link) => !carried.has(link.dataObjectId));
    const [from, to] = endsOf(iface).map(heirsOf);
    // Several successors divide the data among themselves, and only a person knows how.
    const heir = successors.find((next) => next.name === iface.name) ?? (successors.length === 1 ? successors[0] : undefined);
    /** Whether the initiative puts something in the place of what goes, so that the connection should go on. */
    const isReplaced = from.some((a) => to.some((b) => a !== b));
    if (missing.length && heir) {
      const known = handedOver.get(heir) ?? { from: new Set<string>(), links: new Map<string, Row & { direction: DataDirection }>(), cautions: [] };
      for (const { dataObjectId, direction, notes } of missing) {
        const way = over(heir, iface, direction);
        const other = known.links.get(dataObjectId);
        known.links.set(dataObjectId, { interfaceId: heir.id, dataObjectId, direction: other && other.direction !== way ? "Both ways" : way, notes: other?.notes ?? notes });
      }
      handedOver.set(heir, { from: known.from.add(`"${iface.name}"`), links: known.links, cautions: [...new Set([...known.cautions, ...cautions])] });
    } else if (missing.length && isReplaced) {
      const lost = listNames(missing.map((link) => objects.get(link.dataObjectId)!));
      cautions.push(`No interface between ${listNames(from.map(nameOf))} and ${listNames(to.map(nameOf))} carries ${lost} yet. Document that first, or tick this if the data takes another way now or is no longer needed`);
    }
    const along = links.length ? `, with its link${links.length > 1 ? "s" : ""} to ${listNames(links.map((link) => objects.get(link.dataObjectId)!))}` : "";
    const steps = proposeSteps(iface, successors, heir);
    // An interface that has to be documented for the data takes the steps as well.
    if (steps.lost.length && isReplaced && !missing.length) {
      const [noun, are] = steps.lost.length > 1 ? ["steps", "they are"] : ["step", "it is"];
      cautions.push(`Let the ${noun} of ${inQuotes(steps.lost)} go over another interface first, or tick this if ${are} no longer needed`);
    }
    propose(`drop:${iface.id}`, "Interfaces", `${titleOf(iface)} is removed${along}${steps.text}`, [...steps.changes, { key: "interface", recordId: iface.id, set: null }], cautions);
  }

  for (const iface of model.interfaces) {
    const successors = removed.get(iface);
    if (successors) {
      remove(iface, successors);
      continue;
    }
    const ends = endsOf(iface);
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

  // ---- steps inside an application ----
  for (const step of model.flowSteps) {
    const inside = replacementOf(scope, step.applicationId);
    if (!inside) continue;
    const title = `"${step.name}" of "${flows.get(step.flowId)}"`;
    const standIn = standIns.get(step);
    if (standIn) {
      const text = `${title} no longer happens in ${inside.before}, only ${standIn.name === step.name ? "" : `as "${standIn.name}" `}in ${nameOf(standIn.applicationId!)}`;
      propose(`inside:${step.id}`, "Flows", text, { key: "flowStep", recordId: step.id, set: null }, scope.doubts(step.applicationId!));
    } else propose(`inside:${step.id}`, "Flows", `${title} happens in ${nameOf(inside.id!)} instead of ${inside.before}`, { key: "flowStep", recordId: step.id, set: { applicationId: inside.id } }, inside.cautions);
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
