import { eq, sql } from "drizzle-orm";
import { toApiError } from "../api/errors";
import type { Principal } from "../auth/principal";
import type { Database } from "../db/client";
import { connections } from "../db/schema";
import { pluralize } from "../utils";
import { readSource } from "./read";
import { applyConnection, dueConnections, readIfDue, type Reader } from "./sync";

const HOUR = 60 * 60 * 1000;

/** Reads every automatic connection that has not been read for a day, and applies what follows from it. */
export async function syncDueConnections(db: Database, read: Reader = readSource) {
  for (const { id, name } of await dueConnections(db)) {
    const by: Principal = { id: null, name: `Connection "${name}"`, role: "editor", source: "connection" };
    try {
      if (!(await readIfDue(db, id, read))) continue;
    } catch (error) {
      console.error(`[horizon-ea] ${by.name} could not be read: ${toApiError(error).message}`); // stored with the connection as well
      continue;
    }
    try {
      const { applied } = await applyConnection(db, id, by);
      if (applied.length) console.info(`[horizon-ea] ${by.name}: ${pluralize(applied.length, "change")} applied.`);
    } catch (error) {
      const problem = `The changes could not be applied: ${toApiError(error).message}`;
      console.error(`[horizon-ea] ${by.name}: ${problem}`);
      await db.update(connections).set({ problems: sql`${connections.problems} || ${JSON.stringify([problem])}::jsonb` }).where(eq(connections.id, id));
    }
  }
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
