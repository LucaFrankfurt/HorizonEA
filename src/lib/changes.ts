import { RESOURCES, type ResourceKey } from "./api/resources";
import type { Principal } from "./auth/principal";
import type { Database } from "./db/client";
import { auditLog } from "./db/schema";
import { announceDataChange, emitDataChange, type DataChange } from "./events";
import { techLabel } from "./risk";
import { enqueueWebhooks, wakeWebhooks } from "./webhooks";

type Row = Record<string, unknown>;

export interface Change {
  action: "create" | "update" | "delete" | "restore";
  key: ResourceKey;
  before?: Row;
  after?: Row;
  /** The change is a consequence of another one, e.g. an interface deleted with its application. */
  cascaded?: boolean;
}

/** The whole repository was replaced. Single records are not logged, only their number. */
export interface RepositoryChange {
  action: "clear" | "seed" | "import";
  key: null;
  counts: Record<string, number>;
}

export const recordName = (key: ResourceKey, row: Row) =>
  key === "technology" ? techLabel({ name: String(row.name ?? ""), version: String(row.version ?? "") }) : typeof row.name === "string" ? row.name : null;

/** Fields people can edit; ids, revisions and timestamps are left out. */
export const changedFields = (key: ResourceKey, before: Row | undefined, after: Row | undefined) =>
  Object.keys(RESOURCES[key].schema.shape).filter((field) => JSON.stringify(before?.[field] ?? null) !== JSON.stringify(after?.[field] ?? null));

/** Webhook payloads name at most this many records; `total` always carries the real number. */
const MAX_WEBHOOK_RECORDS = 200;

/**
 * The one way to change architecture records. `work` runs in a transaction and
 * reports what it did in `changes`; the history and the webhook outbox are
 * written in the same transaction, so there is never a change without its entry
 * or an entry without its change. Live listeners, here and on other replicas,
 * hear about it after the commit.
 */
export async function withChanges<T>(
  db: Database,
  by: Principal,
  work: (tx: Database, changes: (Change | RepositoryChange)[]) => Promise<T>,
): Promise<T> {
  const changes: (Change | RepositoryChange)[] = [];
  const feed = (): DataChange =>
    changes.some((c) => c.key === null)
      ? null
      : (changes as Change[]).map(({ key, before, after }) => ({ key, id: String((after ?? before)!.id), before, after }));
  const result = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const value = await work(tx, changes);
    if (!changes.length) return value;

    const changeId = crypto.randomUUID();
    const base = { changeId, actorId: by.id, actorName: by.name, source: by.source };
    const entries = changes.map((change) => {
      if (change.key === null) return { ...base, action: change.action, after: change.counts };
      const row = (change.after ?? change.before)!;
      return {
        ...base,
        action: change.action,
        collection: change.key,
        recordId: String(row.id),
        recordName: recordName(change.key, row),
        before: change.before ?? null,
        after: change.after ?? null,
        cascaded: change.cascaded ?? false,
      };
    });
    for (let i = 0; i < entries.length; i += 500) await tx.insert(auditLog).values(entries.slice(i, i + 500));

    await enqueueWebhooks(tx, "record.changed", {
      changeId,
      at: new Date().toISOString(),
      by: by.name,
      source: by.source,
      total: changes.length,
      changes: changes.slice(0, MAX_WEBHOOK_RECORDS).map((change) =>
        change.key === null
          ? { action: change.action, counts: change.counts }
          : {
              action: change.action,
              collection: RESOURCES[change.key].slug,
              id: String((change.after ?? change.before)!.id),
              name: recordName(change.key, (change.after ?? change.before)!),
              fields: change.action === "update" ? changedFields(change.key, change.before, change.after) : undefined,
              cascaded: change.cascaded ?? false,
            },
      ),
    });
    await announceDataChange(tx, feed());
    return value;
  });

  if (changes.length) {
    emitDataChange(feed());
    wakeWebhooks();
  }
  return result;
}
