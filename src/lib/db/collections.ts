import { sql } from "drizzle-orm";
import type { Database } from "./client";

/** In the order in which a delete locks them, so that a lock on all of them rarely meets another one halfway. */
const ALL_TABLES = [
  "technologies",
  "assets",
  "applications",
  "capabilities",
  "initiatives",
  "data_objects",
  "interfaces",
  "interface_data_objects",
  "flows",
  "flow_steps",
  "application_technologies",
  "application_assets",
  "application_capabilities",
  "application_costs",
  "initiative_items",
  "initiative_phases",
];

const TABLE_LIST = ALL_TABLES.map((t) => `"${t}"`).join(", ");

/** Removes all data (schema stays intact). */
export async function clearDatabase(db: Database) {
  await db.execute(sql.raw(`TRUNCATE TABLE ${TABLE_LIST} CASCADE`));
}

/**
 * Locks all collections until the transaction ends, in the order `clearDatabase`
 * does, so that they wait for each other instead of ending in a deadlock.
 * - ACCESS SHARE: nobody can clear the repository while it is read
 * - EXCLUSIVE:    nobody else can change or lock a record, everybody can read
 */
export async function lockCollections(tx: Database, mode: "ACCESS SHARE" | "EXCLUSIVE") {
  await tx.execute(sql.raw(`LOCK TABLE ${TABLE_LIST} IN ${mode} MODE`));
}

/** Reads one state of the repository: a write in between cannot mix old and new records. */
export const readConsistently = <T>(db: Database, work: (tx: Database) => Promise<T>): Promise<T> =>
  db.transaction(
    async (transaction) => {
      const tx = transaction as unknown as Database;
      await lockCollections(tx, "ACCESS SHARE");
      return work(tx);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
