import { recordCollectionOf, type Evidence } from "./connections/types";
import type { ApplicationAsset, ConnectionFlow, ConnectionItem, Interface } from "./db/schema";
import { keepsData } from "./runtime";

/**
 * Compares the calls that connections have seen or found configured with what
 * people have documented (the "reflexion model": found and documented, found
 * only, documented only). It only ever reports. "Not seen" is a hint and no
 * verdict: a call may be rare, or its library may leave no trace.
 */
export type InterfaceStatus =
  /** A call was recorded within the last 30 days. */
  | "seen"
  /** An address is set for it, but no call was recorded within the last 30 days. */
  | "configured"
  /** The caller sends traces, and none of the last 30 days shows this call. */
  | "not seen"
  /** Nothing that could have seen it is connected, or it is only planned. */
  | "not checked";

export interface ObservedEnd {
  itemId: string;
  /** As the source calls it, e.g. "shop-web" or "api.stripe.com". */
  name: string;
  /** The application or asset it was linked to; null while nobody has decided. */
  record: { collection: "application" | "asset"; id: string } | null;
}

export interface ObservedFlow {
  id: string;
  connectionId: string;
  from: ObservedEnd;
  to: ObservedEnd;
  evidence: Evidence;
  protocol: string | null;
  detail: string | null;
  calls: number | null;
  lastSeenAt: Date;
  ignored: boolean;
}

export interface InterfaceEvidence {
  status: InterfaceStatus;
  /** Calls within 24 hours, as of the last read that saw any. */
  calls: number | null;
  /** Last read that saw a call, also when that was more than 30 days ago. An address that is only configured has none. */
  lastSeenAt: Date | null;
  /** What was found on its way. Without a `lastSeenAt`, calls in here belong to other interfaces that share a part of the way. */
  flows: ObservedFlow[];
  /** Addresses the caller calls and nobody has decided about. As long as there are any, one of them may be this interface. */
  undecided: string[];
}

export interface FlowComparison {
  interfaces: Map<string, InterfaceEvidence>;
  /** Both ends are known, but nobody has documented the call. Without the ignored ones, and without traces older than 30 days. */
  undocumented: ObservedFlow[];
  /** Undocumented as well, but somebody has decided that this needs no interface. */
  ignored: ObservedFlow[];
  /** Calls of a known application to a host nobody has decided about. */
  unknown: ObservedFlow[];
}

type FlowItem = Pick<ConnectionItem, "id" | "connectionId" | "kind" | "name" | "decision" | "recordId" | "recordCollection" | "missingSince">;

const DAY = 24 * 60 * 60 * 1000;
const RECENT = 30 * DAY;

type ComparedInterface = Pick<Interface, "id" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "integrationPattern" | "direction" | "architectureState">;
type Pair = [caller: string, called: string];

/** Who opens the connection. Files and batches can be sent or fetched, so either side may. `databases` are the IT assets that keep the data of the source. */
function callersOf({ integrationPattern, direction, sourceApplicationId: source, targetApplicationId: target }: ComparedInterface, databases: string[]): Pair[] {
  const read = databases.map((assetId): Pair => [target, assetId]);
  if (direction === "Bidirectional" || integrationPattern === "File Transfer" || integrationPattern === "ETL / Batch") return [[source, target], [target, source], ...read];
  return integrationPattern === "Database Integration" ? [[target, source], ...read] : [[source, target]];
}

/** The calls of an interface, one list for each section of its way: through a gateway or broker it takes a call on either side. */
function sectionsOf({ integrationPattern, targetApplicationId: target, viaApplicationId: via }: ComparedInterface, callers: Pair[]): Pair[][] {
  if (!via) return [callers];
  // A gateway calls the other side. A broker delivers as well, or the receiver fetches from it.
  const fetched = integrationPattern === "Asynchronous Messaging" || integrationPattern === "Event Streaming";
  const legs = callers.flatMap(([caller, called]): Pair[] => [[caller, via], [via, called], ...(fetched ? [[called, via] satisfies Pair] : [])]);
  const unique = [...new Map(legs.map((leg) => [keyOf(leg), leg])).values()];
  return [unique.filter((leg) => leg.includes(target)), unique.filter((leg) => !leg.includes(target))];
}

const keyOf = ([caller, called]: readonly [string | undefined, string | undefined]) => `${caller} ${called}`;
export const latest = (flows: Pick<ObservedFlow, "lastSeenAt">[]) => flows.reduce<Date | null>((last, { lastSeenAt }) => (!last || lastSeenAt > last ? lastSeenAt : last), null);

/**
 * Calls within 24 hours, as of the last read that saw any; null without traces.
 * A call that a read does not show keeps its earlier number, which is one of
 * another day and must not be added. All that one read has found carries the
 * same time, but two connections are never read at the same moment.
 */
export function callsWithinDay(flows: Pick<ObservedFlow, "connectionId" | "calls" | "lastSeenAt">[]): number | null {
  const counted = flows.filter(({ calls }) => calls !== null);
  const last = latest(counted);
  const lastReads = new Map<string, number>();
  for (const { connectionId, lastSeenAt } of counted) lastReads.set(connectionId, Math.max(lastReads.get(connectionId) ?? 0, lastSeenAt.getTime()));
  const isCurrent = ({ connectionId, lastSeenAt }: (typeof counted)[number]) => lastSeenAt.getTime() === lastReads.get(connectionId) && last!.getTime() - lastSeenAt.getTime() < DAY;
  return last && counted.filter(isCurrent).reduce((sum, { calls }) => sum + calls!, 0);
}

export function compareFlows(
  model: {
    interfaces: ComparedInterface[];
    applicationAssets: Pick<ApplicationAsset, "applicationId" | "assetId" | "role">[];
  },
  items: FlowItem[],
  flows: ConnectionFlow[],
  now = new Date(),
): FlowComparison {
  const byId = new Map(items.map((item) => [item.id, item]));
  const end = (itemId: string): ObservedEnd | undefined => {
    const item = byId.get(itemId);
    return item && { itemId, name: item.name, record: item.decision === "linked" && item.recordId ? { collection: recordCollectionOf(item), id: item.recordId } : null };
  };
  const observed = flows.flatMap(({ id, connectionId, fromItemId, toItemId, evidence, protocol, detail, calls, lastSeenAt, ignored }): ObservedFlow[] => {
    const [from, to] = [end(fromItemId), end(toItemId)];
    return from && to ? [{ id, connectionId, from, to, evidence, protocol, detail, calls, lastSeenAt, ignored }] : [];
  });

  const pairOf = ({ from, to }: ObservedFlow) => keyOf([from.record?.id, to.record?.id]);
  const between = new Map<string, ObservedFlow[]>();
  for (const flow of observed) {
    const same = between.get(pairOf(flow));
    if (same) same.push(flow); // no copy: with very many traces, thousands of ends nobody has linked yet share a key
    else between.set(pairOf(flow), [flow]);
  }
  const isRecent = ({ lastSeenAt }: Pick<ObservedFlow, "lastSeenAt">) => now.getTime() - lastSeenAt.getTime() <= RECENT;
  /** Applications whose calls would show up, had there been any. */
  const watched = new Set(items.filter((item) => item.kind === "telemetry" && item.decision === "linked" && !item.missingSince).map((item) => item.recordId));

  const open = observed.filter((flow) => flow.from.record && flow.from.record.id !== flow.to.record?.id && (flow.evidence === "configuration" || isRecent(flow)));
  const unknown = open.filter((flow) => !flow.to.record && byId.get(flow.to.itemId)!.decision === "new");
  const undecided = new Map<string, Set<string>>();
  for (const { from, to } of unknown) undecided.set(from.record!.id, (undecided.get(from.record!.id) ?? new Set()).add(to.name));

  const linked = new Set(model.applicationAssets.map((link) => keyOf([link.applicationId, link.assetId])));
  const ways = model.interfaces.map((iface) => {
    const { integrationPattern, sourceApplicationId: owner, targetApplicationId: reader } = iface;
    // Its database may be recorded as an IT asset. On one that the reader uses as well, a call can be for its own data.
    const databases = integrationPattern === "Database Integration" ? model.applicationAssets.filter((link) => link.applicationId === owner && keepsData(link) && !linked.has(keyOf([reader, link.assetId]))) : [];
    const callers = callersOf(iface, [...new Set(databases.map((link) => link.assetId))]); // linked once for each environment
    return { iface, callers, sections: sectionsOf(iface, callers), planned: iface.architectureState === "To-Be" };
  });
  const documented = new Set([...linked, ...ways.flatMap(({ sections }) => sections.flat().map(keyOf))]);
  /** How many interfaces of today a call may belong to. */
  const users = new Map<string, number>();
  for (const { sections, planned } of ways) if (!planned) for (const key of sections.flat().map(keyOf)) users.set(key, (users.get(key) ?? 0) + 1);

  const flowsOn = (legs: Pair[]) => legs.flatMap((leg) => between.get(keyOf(leg)) ?? []);
  const tracesOn = (legs: Pair[]) => flowsOn(legs).filter((flow) => flow.evidence === "traces");
  const wasCalled = (legs: Pair[]) => tracesOn(legs).some(isRecent);
  const recentCalls = (legs: Pair[]) => callsWithinDay(tracesOn(legs).filter(isRecent)) ?? 0;
  /** One call through a gateway or broker shows on several legs, so the busiest one counts. */
  const busiest = (legs: Pair[]) => Math.max(...legs.map((leg) => recentCalls([leg])));

  /** The calls of an interface through a gateway or broker when each leg that was called may as well have served another one. */
  function sharedCalls(sections: Pair[][]): Pick<InterfaceEvidence, "calls" | "lastSeenAt"> {
    // Both sides have to show calls, except where nobody would have noticed them.
    const telling = sections.filter((legs) => wasCalled(legs) || legs.every(([caller]) => watched.has(caller)));
    const last = Math.min(...(telling.length ? telling : sections).map((legs) => latest(tracesOn(legs))?.getTime() ?? 0));
    const lastSeenAt = last ? new Date(last) : null;
    return { calls: lastSeenAt && isRecent({ lastSeenAt }) ? Math.min(...telling.map(busiest)) : null, lastSeenAt };
  }

  const interfaces = new Map(
    ways.map(({ iface: { id, viaApplicationId: via }, callers, sections, planned }) => {
      const legs = sections.flat();
      // Calls that an interface of today explains do not show that a planned one exists already.
      const own = legs.filter((leg) => (planned ? !users.has(keyOf(leg)) : !via || users.get(keyOf(leg)) === 1));
      const found = flowsOn(planned ? own : legs);
      const alone = { calls: wasCalled(own) ? (via ? busiest(own) : recentCalls(own)) : null, lastSeenAt: latest(tracesOn(own)) };
      const { calls, lastSeenAt } = via && !planned && alone.calls === null ? sharedCalls(sections) : alone;
      const could = !planned && callers.some(([caller]) => watched.has(caller));
      const status: InterfaceStatus = calls !== null ? "seen" : found.some((flow) => flow.evidence === "configuration") ? "configured" : could ? "not seen" : "not checked";
      return [
        id,
        {
          status,
          calls,
          lastSeenAt: lastSeenAt ?? alone.lastSeenAt,
          flows: found,
          undecided: [...new Set(callers.flatMap(([caller]) => [...(undecided.get(caller) ?? [])]))].sort(),
        },
      ];
    }),
  );

  const undocumented = open.filter((flow) => flow.to.record && !documented.has(pairOf(flow)));
  // The decision is about the two records. It also counts for what is found between them later, or by another connection.
  const ignored = new Set(observed.filter((flow) => flow.ignored).map(pairOf));
  return {
    interfaces,
    undocumented: undocumented.filter((flow) => !ignored.has(pairOf(flow))),
    ignored: undocumented.filter((flow) => ignored.has(pairOf(flow))),
    unknown,
  };
}
