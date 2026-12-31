import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { REFERENCES, type ResourceKey } from "./api/resources";
import { databaseKind, type Database } from "./db/client";

/** A record that was created, updated or deleted. */
export interface RecordChange {
  key: ResourceKey;
  id: string;
  /**
   * Full rows for changes made by this process. For those of another replica only
   * names, links and a fingerprint of the description, see `compact`.
   */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  /** Applications the change is about although the record does not name them: both ends of the interface whose data object was linked or unlinked, and what a step of a flow goes through. */
  applicationIds?: string[];
}

/** `null` means the whole repository was replaced (demo data, clear, replace import), or that anything may have changed. */
export type DataChange = RecordChange[] | null;
type Listener = (change: DataChange) => void;

declare global {
  var __horizonDataListeners: Map<string, Listener> | undefined;
  /** This process on the PostgreSQL channel; `listening` once a connection waits for the others. */
  var __horizonReplica: { id: string; listening: boolean } | undefined;
}

const CHANNEL = "horizon_data_change";
/** PostgreSQL refuses notifications of 8000 bytes and more. */
const MAX_PAYLOAD_BYTES = 7999;
const MAX_RETRY_MS = 30_000;

const replica = () => (globalThis.__horizonReplica ??= { id: crypto.randomUUID(), listening: false });

/**
 * Change feed: the service layer reports every committed write here and the MCP
 * endpoint turns it into change notifications. With PostgreSQL the writes of all
 * replicas arrive. Kept on `globalThis` because Next.js may load route modules
 * separately; listeners are named so a hot reload replaces its predecessor
 * instead of adding a second one.
 */
export function onDataChange(name: string, listener: Listener) {
  (globalThis.__horizonDataListeners ??= new Map()).set(name, listener);
  if (databaseKind() !== "postgres" || replica().listening) return;
  replica().listening = true;
  void listen();
}

/** Tells the listeners in this process. Call after the write is committed. A failing listener never fails the write. */
export function emitDataChange(change: DataChange) {
  for (const listener of globalThis.__horizonDataListeners?.values() ?? []) {
    try {
      listener(change);
    } catch (error) {
      console.error("[horizon-ea] Data change listener failed:", error);
    }
  }
}

/**
 * Tells the other replicas. Call it in the transaction of the write: PostgreSQL
 * delivers the notification when that commits, and never when it is rolled back.
 * The embedded database has a single process, so there is nobody to tell.
 */
export async function announceDataChange(tx: Database, change: DataChange) {
  if (databaseKind() !== "postgres") return;
  const message = (content: DataChange) => JSON.stringify({ from: replica().id, change: content });
  const full = message(change && change.map(({ key, before, after, ...rest }) => ({ ...rest, key, before: compact(key, before), after: compact(key, after) })));
  const payload = Buffer.byteLength(full) <= MAX_PAYLOAD_BYTES ? full : message(null);
  await tx.execute(sql`select pg_notify(${CHANNEL}, ${payload})`);
}

/** What listeners need to find affected records, small enough for a notification. */
function compact(key: ResourceKey, row: Record<string, unknown> | undefined) {
  if (!row) return undefined;
  const fields = ["name", "version", ...(REFERENCES[key] ?? []).map((r) => r.field)];
  return {
    ...Object.fromEntries(fields.filter((field) => row[field]).map((field) => [field, row[field]])),
    // Long text: enough to see whether it differs.
    ...(row.description ? { description: createHash("sha256").update(String(row.description)).digest("base64url").slice(0, 12) } : {}),
  };
}

/** Anybody with access to the database can write to the channel, so an odd message must not do harm. */
function parse(payload = ""): { from?: string; change: DataChange } {
  try {
    const { from, change } = JSON.parse(payload);
    return { from, change: Array.isArray(change) ? change : null };
  } catch {
    return { change: null };
  }
}

/** Waits for changes of other replicas on a connection of its own, and comes back when that is lost. */
async function listen(attempt = 0) {
  const { default: pg } = await import("pg");
  // Keep-alive packets reveal a connection that vanished without a goodbye.
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000, keepAlive: true, keepAliveInitialDelayMillis: 30_000 });
  let lost = false;
  const retry = (error?: Error) => {
    if (lost) return;
    lost = true;
    client.end().catch(() => {});
    if (!attempt) console.error(`[horizon-ea] No change notifications from other replicas for now: ${error?.message ?? "connection closed"}`);
    setTimeout(() => void listen(attempt + 1), Math.min(1000 * 2 ** attempt, MAX_RETRY_MS)).unref();
  };
  client.on("error", retry);
  client.on("end", () => retry());
  client.on("notification", ({ payload }) => {
    const { from, change } = parse(payload);
    if (from !== replica().id) emitDataChange(change); // the sender has told its own listeners already
  });
  try {
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
  } catch (error) {
    return retry(error as Error);
  }
  if (!attempt) return;
  console.info("[horizon-ea] Change notifications from other replicas are back.");
  attempt = 0;
  emitDataChange(null); // whatever happened in the meantime was missed
}
