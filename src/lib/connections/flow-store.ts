import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { connectionFlows, connectionItems } from "../db/schema";
import type { ReadSnapshot } from "./read";

/** Keeps the addresses and calls of a connection in step with what a read has found. */

/** Traces show the last 24 hours only, and some calls and services are rare. */
const RECENTLY = sql`now() - interval '30 days'`;
/** So many hosts that nobody has decided about stay in addition to those of the last read. Some applications call a new one every hour. */
const MAX_OLDER = 200;

const INSERT_ROWS = 1000;

/** Items that are still there although a read did not list them: services listed or decided about lately, and hosts that were called lately or are still configured. */
export const isExpected = sql`(case ${connectionItems.kind}
  when 'telemetry' then ${connectionItems.updatedAt} > ${RECENTLY}
  when 'host' then exists (select 1 from ${connectionFlows} f where f.to_item_id = ${connectionItems}.id and (f.evidence = 'configuration' or f.last_seen_at > ${RECENTLY}))
  else false end)`;

/** Stores who calls whom. What was decided about a call stays, and so does the date of a call that the traces do not show at the moment. */
export async function storeFlows(tx: Database, connectionId: string, { flows, unread = [] }: Pick<ReadSnapshot, "flows" | "unread">) {
  const own = eq(connectionItems.connectionId, connectionId);
  if (!flows) {
    await tx.delete(connectionItems).where(and(own, eq(connectionItems.kind, "host"))); // their calls go with them
    await tx.delete(connectionFlows).where(eq(connectionFlows.connectionId, connectionId));
    return;
  }

  const stored = await tx.select({ id: connectionItems.id, externalId: connectionItems.externalId }).from(connectionItems).where(own);
  const ids = new Map(stored.map((item) => [item.externalId, item.id]));
  const rows = new Map<string, typeof connectionFlows.$inferInsert>();
  for (const { from, to, evidence, protocol = null, detail = null, calls = null } of flows) {
    const [fromItemId, toItemId] = [ids.get(from), ids.get(to)];
    if (fromItemId && toItemId) rows.set(`${from} ${to} ${evidence}`, { connectionId, fromItemId, toItemId, evidence, protocol, detail, calls });
  }
  const values = [...rows.values()];
  const found: string[] = [];
  for (let i = 0; i < values.length; i += INSERT_ROWS) {
    const saved = await tx
      .insert(connectionFlows)
      .values(values.slice(i, i + INSERT_ROWS))
      .onConflictDoUpdate({
        target: [connectionFlows.fromItemId, connectionFlows.toItemId, connectionFlows.evidence],
        set: { protocol: sql`excluded.protocol`, detail: sql`excluded.detail`, calls: sql`excluded.calls`, lastSeenAt: sql`now()` },
      })
      .returning({ id: connectionFlows.id });
    found.push(...saved.map(({ id }) => id));
  }

  // A setting is there or it is not. What could not be read is not gone.
  await tx.delete(connectionFlows).where(
    and(
      eq(connectionFlows.connectionId, connectionId),
      eq(connectionFlows.evidence, "configuration"),
      notInArray(connectionFlows.id, found),
      notInArray(connectionFlows.fromItemId, unread.flatMap((externalId) => ids.get(externalId) ?? [])),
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
