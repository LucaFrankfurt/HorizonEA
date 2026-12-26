/**
 * Loads the demo data set.
 *   npm run db:seed            – seed only if the database is empty
 *   npm run db:seed -- --reset – wipe all data and re-seed (alias: npm run db:reset)
 *
 * The embedded database can only be opened by one process at a time: the
 * script stops while `npm run dev` is running. Use "Reset demo data" on the
 * Import / Export page then.
 */
import "./env";
import { count } from "drizzle-orm";
import { SYSTEM } from "../src/lib/auth/principal";
import { withChanges } from "../src/lib/changes";
import { describeDatabase, describeDbError, openDatabase } from "../src/lib/db/client";
import { applications } from "../src/lib/db/schema";
import { seedDatabase } from "../src/lib/db/seed";

async function main() {
  const reset = process.argv.includes("--reset");
  console.log(`Using the ${describeDatabase()}`);
  const handle = await openDatabase({ autoSeed: false });
  try {
    const [{ value }] = await handle.db.select({ value: count() }).from(applications);
    if (value > 0 && !reset) {
      console.log(`Database already contains ${value} applications – skipping. Use --reset to wipe and re-seed.`);
      return;
    }
    const result = await withChanges(handle.db, { ...SYSTEM, name: "db:seed script" }, async (tx, changes) => {
      const counts = await seedDatabase(tx, { reset });
      changes.push({ action: "seed", key: null, counts });
      return counts;
    }, { exclusive: true });
    console.log("✔ Demo data loaded:", result);
  } finally {
    await handle.close();
  }
}

main().catch((error) => {
  const { message, hint } = describeDbError(error);
  console.error(hint ? `${message}\n${hint}` : message);
  process.exit(1);
});
