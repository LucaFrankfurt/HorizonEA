import { and, eq, inArray, lt, not, notInArray, or, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { connectionFlows, connectionItems } from "../db/schema";
import type { ReadSnapshot } from "./read";

/** Keeps the addresses and calls of a connection in step with what a read has found. */

/** Traces show the last 24 hours only, and some calls and services are rare. */
const RECENTLY = sql`now() - interval '30 days'`;
/** So many hosts that nobody has decided about stay in addition to those of the last read. Some applications call a new one every hour. */
const MAX_OLDER = 200;

/** In parts, because one statement takes 65,535 values and a source can have very many services. */
export const inParts = <T>(rows: T[], size = 1000): T[][] => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));

/** Items that are still there although a read did not list them: services listed or decided about lately, and hosts that were called lately or are still configured. */
export const isExpected = sql`(case ${connectionItems.kind}
  when 'telemetry' then ${connectionItems.updatedAt} > ${RECENTLY}
  when 'host' then exists (select 1 from ${connectionFlows} f where f.to_item_id = ${connectionItems}.id and (f.evidence = 'configuration' or f.last_seen_at > ${RECENTLY}))
  else false end)`;

/** Stores who calls whom. What was decided about a call stays, and so does the date of a call that the traces do not show at the moment. */
export async function storeFlows(tx: Database, connectionId: string, { flows, unread = [], locked = {} }: Pick<ReadSnapshot, "flows" | "unread" | "locked">) {
  const own = eq(connectionItems.connectionId, connectionId);
  if (!flows) {
    await tx.delete(connectionItems).where(and(own, eq(connectionItems.kind, "host"))); // their calls go with them
    await tx.delete(connectionFlows).where(eq(connectionFlows.connectionId, connectionId));
    return;
  }

  const stored = await tx.select({ id: connectionItems.id, externalId: connectionItems.externalId }).from(connectionItems).where(own);
  const ids = new Map(stored.map((item) => [item.externalId, item.id]));
  const lockedIds = Object.keys(locked).flatMap((externalId) => ids.get(externalId) ?? []);
  const before = await tx.select().from(connectionFlows).where(inArray(connectionFlows.fromItemId, lockedIds));
  const namesBefore = new Map(before.map(({ fromItemId, toItemId, detail }) => [`${fromItemId} ${toItemId}`, detail?.split(", ") ?? []]));
  const rows = new Map<string, typeof connectionFlows.$inferInsert>();
  for (const { from, to, evidence, protocol = null, detail = null, calls = null } of flows) {
    const [fromItemId, toItemId] = [ids.get(from), ids.get(to)];
    if (!fromItemId || !toItemId) continue;
    // A variable that is locked by now still counts when the others are gone, so its name stays with the call.
    const kept = namesBefore.get(`${fromItemId} ${toItemId}`)?.filter((name) => locked[from].includes(name)) ?? [];
    rows.set(`${from} ${to} ${evidence}`, { connectionId, fromItemId, toItemId, evidence, protocol, detail: [...kept, detail].filter(Boolean).join(", ") || null, calls });
  }
  for (const values of inParts([...rows.values()])) {
    await tx
      .insert(connectionFlows)
      .values(values)
      .onConflictDoUpdate({
        target: [connectionFlows.fromItemId, connectionFlows.toItemId, connectionFlows.evidence],
        set: { protocol: sql`excluded.protocol`, detail: sql`excluded.detail`, calls: sql`excluded.calls`, lastSeenAt: sql`now()` },
      });
  }

  // A setting is there or it is not. What could not be read is not gone: all of a caller, or what was found in a variable that is locked by now.
  await tx.delete(connectionFlows).where(
    and(
      eq(connectionFlows.connectionId, connectionId),
      eq(connectionFlows.evidence, "configuration"),
      lt(connectionFlows.lastSeenAt, sql`now()`), // written above are those of now: the time does not go on within a transaction
      notInArray(connectionFlows.fromItemId, unread.flatMap((externalId) => ids.get(externalId) ?? [])),
      ...Object.entries(locked).flatMap(([externalId, variables]) => {
        const id = ids.get(externalId);
        const inLocked = or(...variables.map((name) => sql`${name} = any(string_to_array(${connectionFlows.detail}, ', '))`));
        return id ? [not(and(eq(connectionFlows.fromItemId, id), inLocked)!)] : [];
      }),
    ),
  );
}

/** Removes the hosts that were called longest ago when there are too many nobody has decided about. */
export async function dropOldHosts(tx: Database, connectionId: string, found: string[]) {
  const older = await tx
    .select({ id: connectionItems.id })
    .from(connectionItems)
    .where(and(eq(connectionItems.connectionId, connectionId), eq(connectionItems.kind, "host"), eq(connectionItems.decision, "new"), notInArray(connectionItems.externalId, found)))
    .orderBy(sql`(select max(f.last_seen_at) from ${connectionFlows} f where f.to_item_id = ${connectionItems}.id) desc nulls last`)
    .offset(MAX_OLDER);
  if (older.length) await tx.delete(connectionItems).where(inArray(connectionItems.id, older.map(({ id }) => id)));
}
