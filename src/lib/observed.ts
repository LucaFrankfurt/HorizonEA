import { recordCollectionOf, type Evidence } from "./connections/types";
import type { ApplicationAsset, ConnectionFlow, ConnectionItem, Interface } from "./db/schema";

/**
 * Compares the calls that connections have seen or found configured with what
 * people have documented (the "reflexion model": found and documented, found
 * only, documented only). It only ever reports. "Not seen" is a hint and no
 * verdict: a call may be rare, or its library may leave no trace.
 */
export type InterfaceStatus =
  /** A call was recorded within the last 30 days. */
  | "seen"
  /** An address is set for it, but no call was recorded. */
  | "configured"
  /** The caller sends traces, and none of them shows this call. */
  | "not seen"
  /** Nothing that could have seen it is connected. */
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
  /** Last read that saw a call. An address that is only configured has none. */
  lastSeenAt: Date | null;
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

const RECENT = 30 * 24 * 60 * 60 * 1000;

type Pair = [caller: string, called: string];

/** Who opens the connection. Files and batches can be sent or fetched, so either side may. */
function callersOf({ integrationPattern, direction, sourceApplicationId: source, targetApplicationId: target }: Pick<Interface, "integrationPattern" | "direction" | "sourceApplicationId" | "targetApplicationId">): Pair[] {
  if (direction === "Bidirectional" || integrationPattern === "File Transfer" || integrationPattern === "ETL / Batch") return [[source, target], [target, source]];
  return integrationPattern === "Database Integration" ? [[target, source]] : [[source, target]];
}

const keyOf = ([caller, called]: readonly [string | undefined, string | undefined]) => `${caller} ${called}`;
export const latest = (flows: Pick<ObservedFlow, "lastSeenAt">[]) => flows.reduce<Date | null>((last, { lastSeenAt }) => (!last || lastSeenAt > last ? lastSeenAt : last), null);
const callsOf = (flows: ObservedFlow[]) => flows.reduce((sum, flow) => sum + (flow.calls ?? 0), 0);

export function compareFlows(
  model: {
    interfaces: Pick<Interface, "id" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "integrationPattern" | "direction" | "architectureState">[];
    applicationAssets: Pick<ApplicationAsset, "applicationId" | "assetId">[];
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
  const isRecent = (flow: ObservedFlow) => now.getTime() - flow.lastSeenAt.getTime() <= RECENT;
  /** Applications whose calls would show up, had there been any. */
  const watched = new Set(items.filter((item) => item.kind === "telemetry" && item.decision === "linked" && !item.missingSince).map((item) => item.recordId));

  const open = observed.filter((flow) => flow.from.record && flow.from.record.id !== flow.to.record?.id && (flow.evidence === "configuration" || isRecent(flow)));
  const unknown = open.filter((flow) => !flow.to.record && byId.get(flow.to.itemId)!.decision === "new");
  const undecided = new Map<string, Set<string>>();
  for (const { from, to } of unknown) undecided.set(from.record!.id, (undecided.get(from.record!.id) ?? new Set()).add(to.name));

  const documented = new Set(model.applicationAssets.map((link) => keyOf([link.applicationId, link.assetId])));
  const interfaces = new Map(
    model.interfaces.map((iface) => {
      const callers = callersOf(iface);
      const { viaApplicationId: via } = iface;
      // A gateway calls the other side. A broker delivers as well, or the receiver fetches from it.
      const fetched = iface.integrationPattern === "Asynchronous Messaging" || iface.integrationPattern === "Event Streaming";
      const legs = via ? callers.flatMap(([caller, called]): Pair[] => [[caller, via], [via, called], ...(fetched ? [[called, via] satisfies Pair] : [])]) : callers;
      const keys = [...new Set(legs.map(keyOf))];
      for (const key of keys) documented.add(key);
      const evidence = keys.map((key) => between.get(key) ?? []);
      const recent = evidence.map((flows) => flows.filter((flow) => flow.evidence === "traces" && isRecent(flow))).filter((flows) => flows.length);
      const all = evidence.flat();
      const could = iface.architectureState !== "To-Be" && callers.some(([caller]) => watched.has(caller));
      const status: InterfaceStatus = recent.length ? "seen" : all.some((flow) => flow.evidence === "configuration") ? "configured" : could ? "not seen" : "not checked";
      return [
        iface.id,
        {
          status,
          // On its way through a broker one call is seen twice, so there the busier side counts.
          calls: !recent.length ? null : via ? Math.max(...recent.map(callsOf)) : callsOf(recent.flat()),
          lastSeenAt: latest(all.filter((flow) => flow.evidence === "traces")),
          flows: all,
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
