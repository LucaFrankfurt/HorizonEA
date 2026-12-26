/**
 * Applies pending database migrations.
 *   npm run db:migrate
 * Uses DATABASE_URL (PostgreSQL) when set, otherwise the embedded PGlite database.
 */
import "./env";
import { describeDatabase, describeDbError, openDatabase } from "../src/lib/db/client";

async function main() {
  console.log(`Using the ${describeDatabase()}`);
  const handle = await openDatabase({ autoSeed: false });
  console.log("✔ Migrations applied");
  await handle.close();
}

main().catch((error) => {
  const { message, hint } = describeDbError(error);
  console.error(hint ? `${message}\n${hint}` : message);
  process.exit(1);
});
