import { collectionOf, type Evidence } from "./connections/types";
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
  /** Calls within 24 hours, as of the last read. */
  calls: number | null;
  lastSeenAt: Date | null;
  flows: ObservedFlow[];
}

export interface FlowComparison {
  interfaces: Map<string, InterfaceEvidence>;
  /** Both ends are known, but nobody has documented the call. Without the ignored ones. */
  undocumented: ObservedFlow[];
  /** Calls of a known application to a host nobody has decided about. */
  unknown: ObservedFlow[];
}

type FlowItem = Pick<ConnectionItem, "id" | "connectionId" | "kind" | "name" | "decision" | "recordId" | "recordCollection" | "missingSince">;

const RECENT = 30 * 24 * 60 * 60 * 1000;

/** Who opens the connection. Files and batches can be sent or fetched, so either side may. */
function callersOf({ integrationPattern, sourceApplicationId: source, targetApplicationId: target }: Pick<Interface, "integrationPattern" | "sourceApplicationId" | "targetApplicationId">): [string, string][] {
  if (integrationPattern === "Database Integration") return [[target, source]];
  return integrationPattern === "File Transfer" || integrationPattern === "ETL / Batch" ? [[source, target], [target, source]] : [[source, target]];
}

export function compareFlows(
  model: {
    interfaces: Pick<Interface, "id" | "sourceApplicationId" | "targetApplicationId" | "viaApplicationId" | "integrationPattern" | "architectureState">[];
    applicationAssets: Pick<ApplicationAsset, "applicationId" | "assetId">[];
  },
  items: FlowItem[],
  flows: ConnectionFlow[],
  now = new Date(),
): FlowComparison {
  const byId = new Map(items.map((item) => [item.id, item]));
  const end = (itemId: string): ObservedEnd | undefined => {
    const item = byId.get(itemId);
    return item && { itemId, name: item.name, record: item.decision === "linked" && item.recordId ? { collection: item.recordCollection ?? collectionOf(item.kind), id: item.recordId } : null };
  };
  const observed = flows.flatMap(({ id, connectionId, fromItemId, toItemId, evidence, protocol, detail, calls, lastSeenAt, ignored }): ObservedFlow[] => {
    const [from, to] = [end(fromItemId), end(toItemId)];
    return from && to ? [{ id, connectionId, from, to, evidence, protocol, detail, calls, lastSeenAt, ignored }] : [];
  });

  const between = new Map<string, ObservedFlow[]>();
  for (const flow of observed) {
    const key = `${flow.from.record?.id} ${flow.to.record?.id}`;
    between.set(key, [...(between.get(key) ?? []), flow]);
  }
  /** Applications whose calls would show up, had there been any. */
  const watched = new Set(items.filter((item) => item.kind === "telemetry" && item.decision === "linked" && !item.missingSince).map((item) => item.recordId));

  const documented = new Set(model.applicationAssets.map((link) => `${link.applicationId} ${link.assetId}`));
  const interfaces = new Map(
    model.interfaces.map((iface) => {
      // Through a broker or a gateway, each side only calls that.
      const pairs = callersOf(iface).flatMap(([caller, called]) => (iface.viaApplicationId ? [[caller, iface.viaApplicationId], [iface.viaApplicationId, called], [called, iface.viaApplicationId]] : [[caller, called]]));
      for (const [a, b] of pairs) documented.add(`${a} ${b}`);
      const evidence = pairs.flatMap(([a, b]) => between.get(`${a} ${b}`) ?? []);
      const recent = evidence.filter((flow) => flow.evidence === "traces" && now.getTime() - flow.lastSeenAt.getTime() <= RECENT);
      const could = iface.architectureState !== "To-Be" && callersOf(iface).some(([caller]) => watched.has(caller));
      const status: InterfaceStatus = recent.length ? "seen" : evidence.some((flow) => flow.evidence === "configuration") ? "configured" : could ? "not seen" : "not checked";
      return [
        iface.id,
        {
          status,
          calls: recent.length ? recent.reduce((sum, flow) => sum + (flow.calls ?? 0), 0) : null,
          lastSeenAt: evidence.reduce<Date | null>((last, flow) => (!last || flow.lastSeenAt > last ? flow.lastSeenAt : last), null),
          flows: evidence,
        },
      ];
    }),
  );

  const open = observed.filter((flow) => !flow.ignored && flow.from.record && flow.from.record.id !== flow.to.record?.id);
  const undecided = (flow: ObservedFlow) => byId.get(flow.to.itemId)!.decision === "new";
  return {
    interfaces,
    undocumented: open.filter((flow) => flow.to.record && !documented.has(`${flow.from.record!.id} ${flow.to.record.id}`)),
    unknown: open.filter((flow) => !flow.to.record && undecided(flow)),
  };
}
