import { and, eq, gte, sql } from "drizzle-orm";
import { toApiError } from "../api/errors";
import type { Principal } from "../auth/principal";
import type { Database } from "../db/client";
import { connections } from "../db/schema";
import { pluralize } from "../utils";
import { readSource } from "./read";
import { applyConnection, dueConnections, readIfDue, type Reader } from "./sync";

const HOUR = 60 * 60 * 1000;
const NOT_APPLIED = "The changes could not be applied: ";

/** Reads every automatic connection that has not been read for a day, and applies what follows from all of them. */
export async function syncDueConnections(db: Database, read: Reader = readSource) {
  const unread = new Set<string>();
  for (const { id, name } of await dueConnections(db)) {
    try {
      await readIfDue(db, id, read);
    } catch (error) {
      unread.add(id);
      console.error(`[horizon-ea] Connection "${name}" could not be read: ${toApiError(error).message}`); // stored with the connection as well
    }
  }
  // Also those that were not due: somebody may have read them by hand, or the server was stopped before it could apply. Without news this writes nothing.
  for (const { id, name } of await db.select({ id: connections.id, name: connections.name }).from(connections).where(eq(connections.automatic, true))) {
    if (unread.has(id)) continue;
    const by: Principal = { id: null, name: `Connection "${name}"`, role: "editor", source: "connection" };
    let problems: string[] = [];
    try {
      const { applied } = await applyConnection(db, id, by);
      if (applied.length) console.info(`[horizon-ea] ${by.name}: ${pluralize(applied.length, "change")} applied.`);
    } catch (error) {
      problems = [NOT_APPLIED + toApiError(error).message];
      console.error(`[horizon-ea] ${by.name}: ${problems[0]}`);
    }
    await noteOutcome(db, id, problems);
  }
}

/** Replaces what the attempt before has left, because only a read clears the list. While one is running the list has to stay empty, or a second could start. */
function noteOutcome(db: Database, id: string, problems: string[]) {
  const others = sql`(select coalesce(jsonb_agg(p), '[]') from jsonb_array_elements_text(${connections.problems}) p where not starts_with(p, ${NOT_APPLIED}))`;
  const all = sql`${others} || ${JSON.stringify(problems)}::jsonb`;
  return db
    .update(connections)
    .set({ problems: all })
    .where(and(eq(connections.id, id), gte(connections.lastReadAt, connections.lastStartedAt), sql`${connections.problems} <> ${all}`));
}

/** Looks every hour, starting a minute after the server is up. `openDb` answers undefined while nobody has opened the database. */
export function startConnectionSync(openDb: () => Promise<Database | undefined>) {
  const run = async () => {
    try {
      const db = await openDb();
      if (db) await syncDueConnections(db);
    } catch (error) {
      console.error("[horizon-ea] Connections could not be synchronised:", error);
    }
  };
  setTimeout(() => {
    void run();
    setInterval(run, HOUR).unref();
  }, 60_000).unref();
}
