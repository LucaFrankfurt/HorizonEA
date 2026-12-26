/**
 * MCP server over stdio, for hosts that start it as a local process:
 *   npx tsx scripts/mcp.ts [--read-only] [--embedded]
 *
 * Needs DATABASE_URL. The embedded PGlite database must never be opened by two
 * processes: both would succeed and one would silently lose its writes. While
 * the app runs, connect to http://localhost:3000/api/mcp instead. --embedded
 * opens it anyway, for use while the app is stopped.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

// stdout carries the protocol; everything else has to go to stderr.
console.log = console.info = console.debug = console.error;

// Hosts start the process in an arbitrary folder, so resolve project paths from this file.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.MIGRATIONS_DIR ??= path.join(root, "drizzle");
process.env.PGLITE_DATA_DIR ??= path.join(root, "data", "pglite");

async function main() {
  const flags = process.argv.slice(2);
  const unknown = flags.filter((flag) => flag !== "--read-only" && flag !== "--embedded");
  if (unknown.length) throw new Error(`Unknown option ${unknown.join(", ")}. Available: --read-only, --embedded`);
  if (!process.env.DATABASE_URL && !flags.includes("--embedded")) {
    throw new Error(
      "DATABASE_URL is not set. Connect your MCP client to the running app (http://localhost:3000/api/mcp), set DATABASE_URL, or pass --embedded while the app is stopped.",
    );
  }

  const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
  const { describeDbError, openDatabase } = await import("../src/lib/db/client");
  const { onDataChange } = await import("../src/lib/events");
  const { notifyClients } = await import("../src/lib/mcp/resources");
  const { createHorizonServer } = await import("../src/lib/mcp/server");

  const database = await openDatabase({ autoSeed: false }).catch((error) => {
    const { code, message, hint } = describeDbError(error);
    throw new Error(`Database unavailable${code ? ` (${code})` : ""}: ${message}${hint ? `\n[horizon-ea] Hint: ${hint}` : ""}`);
  });
  const access = flags.includes("--read-only") ? "read" : "write";
  const principal = { id: null, name: "MCP (stdio)", role: access === "read" ? ("viewer" as const) : ("admin" as const), source: "mcp" as const };
  const handle = serveStdio(({ era }) => {
    const server = createHorizonServer({ access, getDb: async () => database.db, principal }, era, "stdio");
    // Covers changes made through this process; the app itself runs in another one.
    onDataChange("mcp", (change) =>
      notifyClients(change, {
        listChanged: () => server.sendResourceListChanged(),
        // 2025-era clients would have to subscribe first, which this server does not offer them.
        updated: (uri) => era === "modern" && void server.server.sendResourceUpdated({ uri }).catch(() => {}),
      }),
    );
    return server;
  });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await handle.close().catch(() => {});
    await database.close().catch(() => {});
    process.exit(0);
  };
  process.stdin.once("end", shutdown);
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.error(`[horizon-ea] MCP server ready on stdio (${access === "read" ? "read-only" : "read and write"})`);
}

main().catch((error) => {
  console.error(`[horizon-ea] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
