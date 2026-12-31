import type { INTEGRATION_PATTERNS } from "../domain";
import { callsWithinDay, type ObservedFlow } from "../observed";
import { EVIDENCE, type Evidence } from "./types";

/**
 * What the connections say about who calls whom, for the people who decide
 * about it. One entry stands for everything found between the same two records,
 * so that a decision is made once. No server code in here.
 */

/** add = document it, ignore = leave it out from now on, restore = bring an ignored one back. */
export const CALL_DECISIONS = ["add", "ignore", "restore"] as const;

export interface CallEnd {
  collection: "application" | "asset";
  id: string;
  name: string;
}

/** One finding, with the names the source uses. */
export interface CallEvidence {
  id: string;
  from: string;
  to: string;
  evidence: Evidence;
  protocol: string | null;
  /** Names of the variables it was found in. */
  detail: string | null;
  calls: number | null;
  lastSeenAt: Date;
}

export interface Call {
  /** The finding that stands for all of them in a decision. */
  id: string;
  from: CallEnd;
  to: CallEnd;
  protocol: string | null;
  /** Within 24 hours; null when no traces show it. */
  calls: number | null;
  /** Last read that found it. */
  lastSeenAt: Date;
  found: CallEvidence[];
}

/** An address or a resource that is called, and nobody has said what it is. */
export interface UnknownCall {
  itemId: string;
  connectionId: string;
  name: string;
  callers: string[];
  calls: number | null;
  lastSeenAt: Date;
}

/** A service or application that calls others, and nobody has said which application it belongs to. */
export interface UnknownCaller {
  itemId: string;
  connectionId: string;
  name: string;
}

/** The answer of /api/connections/{id}/flows. The most called come first. */
export interface CallsView {
  undocumented: Call[];
  ignored: Call[];
  unknown: UnknownCall[];
  /** Their calls are in none of the lists yet. */
  unknownCallers: UnknownCaller[];
}

const last = (flows: ObservedFlow[]) => flows.map(({ lastSeenAt }) => lastSeenAt).reduce((a, b) => (a > b ? a : b));
const byCalls = <T extends { calls: number | null }>(nameOf: (entry: T) => string) => (a: T, b: T) => (b.calls ?? 0) - (a.calls ?? 0) || nameOf(a).localeCompare(nameOf(b));

function groups(flows: ObservedFlow[], keyOf: (flow: ObservedFlow) => string): ObservedFlow[][] {
  const byKey = new Map<string, ObservedFlow[]>();
  for (const flow of flows) {
    const group = byKey.get(keyOf(flow));
    if (group) group.push(flow);
    else byKey.set(keyOf(flow), [flow]);
  }
  return [...byKey.values()];
}

/** Of `connectionId`, or of all connections. What others know about the same pair is part of the entry. `nameOf` knows the names of the records. */
export function callsIn(flows: ObservedFlow[], nameOf: (id: string) => string, connectionId?: string): Call[] {
  const end = ({ record }: ObservedFlow["from"]): CallEnd => ({ ...record!, name: nameOf(record!.id) });
  return groups(flows, ({ from, to }) => `${from.record?.id} ${to.record?.id}`)
    .flatMap((group): Call[] => {
      const own = group.find((flow) => !connectionId || flow.connectionId === connectionId);
      if (!own) return [];
      const found = group
        .map(({ id, from, to, evidence, protocol, detail, calls, lastSeenAt }): CallEvidence => ({ id, from: from.name, to: to.name, evidence, protocol, detail, calls, lastSeenAt }))
        .sort((a, b) => EVIDENCE.indexOf(a.evidence) - EVIDENCE.indexOf(b.evidence) || byCalls<CallEvidence>(({ from, to }) => `${from} ${to}`)(a, b));
      const protocols = new Set(group.flatMap(({ protocol }) => protocol?.split(", ") ?? []));
      return [{ id: own.id, from: end(own.from), to: end(own.to), protocol: [...protocols].sort().join(", ") || null, calls: callsWithinDay(group), lastSeenAt: last(group), found }];
    })
    .sort(byCalls((call) => `${call.from.name} ${call.to.name}`));
}

export const unknownIn = (flows: ObservedFlow[], nameOf: (id: string) => string, connectionId?: string): UnknownCall[] =>
  groups(flows.filter((flow) => !connectionId || flow.connectionId === connectionId), ({ to }) => to.itemId)
    .map((group) => ({
      itemId: group[0].to.itemId,
      connectionId: group[0].connectionId,
      name: group[0].to.name,
      callers: [...new Set(group.map(({ from }) => nameOf(from.record!.id)))].sort(),
      calls: callsWithinDay(group),
      lastSeenAt: last(group),
    }))
    .sort(byCalls((entry) => entry.name));

const DATABASE = /^(postgres|mysql|maria|mongo|mssql|sqlserver|oracle|clickhouse|cassandra)/;

/** Whoever reads from the database of another application calls it, but the data goes the other way: its owner is the source. */
export const isOwnerSource = (integrationPattern: string) => integrationPattern === "Database Integration";

/**
 * Source and target of the interface that would document a call, and the name
 * that follows from them. A call the other way can have the same two ends in
 * the same order, so the name says when it is about a database.
 */
export function interfaceEnds({ from, to }: Call, integrationPattern: string): { source: CallEnd; target: CallEnd; name: string } {
  const [source, target, note] = isOwnerSource(integrationPattern) ? [to, from, " (database)"] : [from, to, ""];
  return { source, target, name: `${source.name} to ${target.name}`.slice(0, 200 - note.length) + note };
}

/** The interface that would document a call. Everything can be changed before it is added. */
export function interfaceDefaults(call: Call): { name: string; integrationPattern: (typeof INTEGRATION_PATTERNS)[number]; protocol: string | null } {
  const integrationPattern = DATABASE.test(call.protocol ?? "") ? "Database Integration" : "Synchronous API";
  return { name: interfaceEnds(call, integrationPattern).name, integrationPattern, protocol: call.protocol?.slice(0, 120) ?? null };
}

/** What an application calls an IT asset for. Both words also tell `../runtime.ts` that the application does not run there. */
export const roleDefault = ({ protocol }: Call) => (DATABASE.test(protocol ?? "") ? "Database" : "Database or storage");
