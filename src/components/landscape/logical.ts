import { dataFlowsOf, highestClass } from "@/lib/data-flows";
import { interfaceDelta, visibleInMode, type DeltaStatus, type ViewMode } from "@/lib/delta";
import { DATA_CLASSIFICATIONS, type DataClassification } from "@/lib/domain";
import { DELTA_SIGN } from "./colors";
import type { LandscapeData, MapApp, MapDataObject, MapInterface } from "./data";
import { shorten } from "./layout";

/** The view "Logical": which data goes from which application to which. Servers and protocols do not matter here. */
export interface LogicalFilters {
  mode: ViewMode;
  /** Id of a data object; empty = all. */
  dataObject: string;
  classification: string;
  personalData: boolean;
  /** Also draw the interfaces of which nobody has said what they carry. */
  undescribed: boolean;
}

export interface LogicalEdge {
  id: string;
  /** In the direction of the data. */
  from: string;
  to: string;
  /** The same data goes both ways. */
  bothWays: boolean;
  /** The most confidential first. Empty when nobody has said what the interfaces carry. */
  carried: { object: MapDataObject; interfaces: MapInterface[] }[];
  interfaces: MapInterface[];
  classification: DataClassification | null;
  personalData: boolean;
  /** Unchanged outside the delta view. */
  delta: DeltaStatus;
}

export interface LogicalGraph {
  apps: MapApp[];
  edges: LogicalEdge[];
  /** Interfaces that do not say which data they carry, drawn or not. */
  undescribed: number;
}

/** What several interfaces make of a line: mixed changes modify it. */
export function commonDelta(states: DeltaStatus[]): DeltaStatus {
  return states.every((state) => state === states[0]) ? states[0] : "modified";
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
const rank = ({ classification }: MapDataObject) => DATA_CLASSIFICATIONS.indexOf(classification);

export function logicalGraph(data: LandscapeData, { mode, dataObject, classification, personalData, undescribed }: LogicalFilters): LogicalGraph {
  const apps = new Map(data.apps.filter((a) => a.lifecycleStatus !== "Retired" && visibleInMode(a.architectureState, mode)).map((a) => [a.id, a]));
  const interfaces = new Map(
    data.interfaces.filter((i) => visibleInMode(i.architectureState, mode) && apps.has(i.sourceApplicationId) && apps.has(i.targetApplicationId)).map((i) => [i.id, i]),
  );
  const deltaOf = (used: MapInterface[]) => (mode === "delta" ? commonDelta(used.map(interfaceDelta)) : "unchanged");
  const objects = new Map(data.dataObjects.map((object) => [object.id, object]));
  const flows = dataFlowsOf({ interfaces: [...interfaces.values()], interfaceDataObjects: data.interfaceDataObjects }).filter((flow) => objects.has(flow.dataObjectId));
  const silent = [...interfaces.values()].filter((i) => !flows.some((flow) => flow.interfaceId === i.id));

  const wanted = flows.filter(({ dataObjectId }) => {
    const object = objects.get(dataObjectId)!;
    return (!dataObject || object.id === dataObject) && (!classification || object.classification === classification) && (!personalData || object.personalData);
  });
  const between = new Map<string, typeof flows>();
  const add = (from: string, to: string, flow: (typeof flows)[number]) => between.set(`${from}>${to}`, [...(between.get(`${from}>${to}`) ?? []), flow]);
  for (const flow of wanted) {
    add(flow.from, flow.to, flow);
    if (flow.bothWays) add(flow.to, flow.from, flow);
  }

  const edges: LogicalEdge[] = [];
  for (const [id, carriers] of between) {
    const [from, to] = id.split(">");
    // The same both ways is one line with two arrows. Otherwise each direction says what goes there.
    const back = between.get(`${to}>${from}`);
    const bothWays = !!back && [...carriers, ...back].every((flow) => flow.bothWays);
    if (bothWays && from > to) continue;
    const carried = [...new Set(carriers.map((flow) => flow.dataObjectId))]
      .map((objectId) => ({ object: objects.get(objectId)!, interfaces: carriers.filter((flow) => flow.dataObjectId === objectId).map((flow) => interfaces.get(flow.interfaceId)!).sort(byName) }))
      .sort((a, b) => rank(b.object) - rank(a.object) || byName(a.object, b.object));
    const used = [...new Set(carried.flatMap((entry) => entry.interfaces))];
    edges.push({
      id,
      from,
      to,
      bothWays,
      carried,
      interfaces: used,
      classification: highestClass(carried.map((entry) => entry.object.classification)),
      personalData: carried.some((entry) => entry.object.personalData),
      delta: deltaOf(used),
    });
  }

  // Whoever looks for certain data is not helped by interfaces that do not say what they carry.
  if (undescribed && !dataObject && !classification && !personalData) {
    const pairs = new Map<string, MapInterface[]>();
    for (const i of silent) {
      const pair = [i.sourceApplicationId, i.targetApplicationId].sort().join("~");
      pairs.set(pair, [...(pairs.get(pair) ?? []), i]);
    }
    for (const [id, used] of pairs) {
      const [{ sourceApplicationId: from, targetApplicationId: to }] = used;
      edges.push({ id, from, to, bothWays: false, carried: [], interfaces: used.sort(byName), classification: null, personalData: false, delta: deltaOf(used) });
    }
  }

  const ends = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
  return { apps: [...apps.values()].filter((a) => ends.has(a.id)), edges, undescribed: silent.length };
}

/** "Customer, Invoice +2" */
export function namesOf(names: string[], shown = 2): string {
  const more = names.length - shown;
  return `${names.slice(0, shown).join(", ")}${more > 0 ? ` +${more}` : ""}`;
}

/** The two lines of the label of an edge: what goes there, and how careful to be with it. */
export function labelOf({ carried, classification, personalData, bothWays, delta }: LogicalEdge): { text: string; note: string } | null {
  if (!classification) return null;
  const text = `${DELTA_SIGN[delta]}${namesOf(carried.map((entry) => shorten(entry.object.name, 22)))}`;
  return { text: bothWays ? `${text} (both ways)` : text, note: personalData ? `${classification} · personal data` : classification };
}
