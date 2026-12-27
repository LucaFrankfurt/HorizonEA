/**
 * Runs once when the Next.js server starts. Starts the delivery of webhooks, the
 * end-of-life digest and the daily read of connections, which wait for the database to be opened. In PostgreSQL mode the database is
 * connected (and migrated / seeded) in the background right away, so start-up
 * problems show up clearly in the container logs instead of on first request.
 * Not awaited: the web server must come up even if the database is down.
 * An incomplete login setup is reported here as well as on every page.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { authSettings } = await import("./lib/auth/config");
  const settings = authSettings();
  if (settings.mode === "setup") console.error(`[horizon-ea] ${settings.problem}`);

  const { getDb, describeDbError } = await import("./lib/db/client");
  const { startWebhookWorker } = await import("./lib/webhooks");
  const { startEolDigest } = await import("./lib/notifications");
  const { startConnectionSync } = await import("./lib/connections/schedule");
  const openDb = async () => (globalThis.__horizonDb ? getDb() : undefined);
  startWebhookWorker(openDb);
  startEolDigest(openDb);
  startConnectionSync(openDb);
  if (!process.env.DATABASE_URL) return; // embedded PGlite opens lazily

  console.info("[horizon-ea] Connecting to PostgreSQL…");
  getDb().then(
    () => console.info("[horizon-ea] Database ready (migrations applied)."),
    (error) => {
      const { code, message, hint } = describeDbError(error);
      console.error(`[horizon-ea] Database unavailable${code ? ` (${code})` : ""}: ${message}`);
      if (hint) console.error(`[horizon-ea] Hint: ${hint}`);
      console.error("[horizon-ea] The web server keeps running; the connection is retried on the next request.");
    },
  );
}
