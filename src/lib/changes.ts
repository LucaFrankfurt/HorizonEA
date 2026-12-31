import { inArray, sql } from "drizzle-orm";
import { nounOf } from "./api/nouns";
import { RESOURCES, type ResourceKey } from "./api/resources";
import type { Principal } from "./auth/principal";
import type { Database } from "./db/client";
import { auditLog, interfaces } from "./db/schema";
import { announceDataChange, emitDataChange, type DataChange } from "./events";
import { fieldLabel } from "./history-labels";
import { techLabel } from "./risk";
import { pluralize } from "./utils";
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

/** The changed fields with their old and new value; ids of linked records stay ids. */
export const fieldChanges = (key: ResourceKey, before: Row | undefined, after: Row | undefined) =>
  changedFields(key, before, after).map((field) => ({ field, from: before?.[field] ?? null, to: after?.[field] ?? null }));

const VERBS = { create: "added", update: "changed", delete: "deleted", restore: "restored" };
const REPLACED = { clear: "cleared the whole repository", seed: "replaced the whole repository with the demo data", import: "replaced the whole repository through an import" };

/** One sentence for people, e.g. `Ana deleted the application "WMS" and 5 linked records`. */
export function summarizeChanges(person: string, changes: (Change | RepositoryChange)[]): string {
  const direct: Change[] = [];
  for (const change of changes) {
    if (change.key === null) return `${person} ${REPLACED[change.action]}`;
    if (!change.cascaded) direct.push(change);
  }
  const [first] = direct;
  const verb = first && direct.every((change) => change.action === first.action) ? VERBS[first.action] : "changed";
  const linked = changes.length - direct.length;
  const suffix = linked ? ` and ${pluralize(linked, "linked record")}` : "";
  if (direct.length !== 1) return `${person} ${verb} ${pluralize(direct.length, "record")}${suffix}`;

  const name = recordName(first.key, (first.after ?? first.before)!);
  const fields = first.action === "update" ? `: ${changedFields(first.key, first.before, first.after).map(fieldLabel).join(", ")}` : "";
  return `${person} ${verb} the ${nounOf(first.key)}${name ? ` "${name}"` : ""}${suffix}${fields}`;
}

/** Any number will do, as long as nothing else in the database uses it. */
const CHANGE_LOCK = 7_264_101;

interface ChangeOptions {
  /**
   * For work that reads and changes many records, such as an import: it waits for
   * changes that are under way, and new ones wait for it. Ordinary changes run side
   * by side. Taken before any other lock, so that the two never end in a deadlock.
   */
  exclusive?: boolean;
}

/**
 * What listeners hear about. A link between an interface and a data object only
 * names those two, but the applications at both ends show it as well. So do the
 * applications a step of a flow goes through. When the interface itself went
 * with it, its own entry names them.
 */
async function feedOf(tx: Database, changes: (Change | RepositoryChange)[]): Promise<DataChange> {
  if (changes.some((change) => change.key === null)) return null;
  const records = changes as Change[];
  const interfaceIds = ({ key, before, after }: Change) => (key === "interfaceDataObject" || key === "flowStep" ? [before, after].flatMap((row) => (row?.interfaceId ? [String(row.interfaceId)] : [])) : []);
  const wanted = [...new Set(records.flatMap(interfaceIds))];
  const applications = new Map<string, { ends: string[]; via: string | null }>();
  for (let i = 0; i < wanted.length; i += 500) {
    const rows = await tx.select({ id: interfaces.id, source: interfaces.sourceApplicationId, target: interfaces.targetApplicationId, via: interfaces.viaApplicationId }).from(interfaces).where(inArray(interfaces.id, wanted.slice(i, i + 500)));
    for (const { id, source, target, via } of rows) applications.set(id, { ends: [source, target], via });
  }
  return records.map((change) => {
    const { key, before, after } = change;
    const applicationIds = [
      ...new Set(
        interfaceIds(change).flatMap((id) => {
          const { ends = [], via = null } = applications.get(id) ?? {};
          return key === "flowStep" && via ? [...ends, via] : ends;
        }),
      ),
    ];
    return { key, id: String((after ?? before)!.id), before, after, ...(applicationIds.length ? { applicationIds } : {}) };
  });
}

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
  { exclusive = false }: ChangeOptions = {},
): Promise<T> {
  const changes: (Change | RepositoryChange)[] = [];
  let feed: DataChange = [];
  const result = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await tx.execute(sql.raw(`select pg_advisory_xact_lock${exclusive ? "" : "_shared"}(${CHANGE_LOCK})`));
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
      text: summarizeChanges(by.name, changes),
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
              fields: fieldChanges(change.key, change.before, change.after),
              cascaded: change.cascaded ?? false,
            },
      ),
    });
    feed = await feedOf(tx, changes);
    await announceDataChange(tx, feed);
    return value;
  });

  if (changes.length) {
    emitDataChange(feed);
    wakeWebhooks();
  }
  return result;
}
