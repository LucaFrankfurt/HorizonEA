import { and, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { applicationAssets, assets, capabilities, type ApplicationAsset } from "../db/schema";
import type { Principal } from "../auth/principal";
import { wouldCycle } from "../capabilities";
import { changedFields, withChanges, type Change, type RepositoryChange } from "../changes";
import { environmentOfLink } from "../runtime";
import { crossRules, parsePartial, zodIssues } from "../validation";
import { findDependents } from "./dependents";
import { ApiError, LINKED_THERE } from "./errors";
import { parseListQuery } from "./query";
import { REFERENCES, RESOURCES, type ResourceDef, type ResourceKey } from "./resources";

/**
 * Validated record access shared by the REST API and the MCP server, so both
 * apply the same rules. No HTTP types in here: failures are `ApiError`s that
 * each interface renders in its own format.
 */
export type Row = Record<string, unknown>;

export { ApiError, toApiError } from "./errors";

/** Validates a full record (create) or a partial one merged onto `existing` (update). */
export function validateRecord(resource: ResourceDef, input: Row, existing?: Row): Row {
  const parsed = existing ? parsePartial(resource.schema, input) : resource.schema.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "Validation failed", zodIssues(parsed.error));
  const data = parsed.data as Row;
  const issues = crossRules[resource.key]({ ...(existing ?? {}), ...data });
  if (Object.keys(issues).length) throw new ApiError(422, "Validation failed", issues);
  return data;
}

const idSchema = z.guid();

export interface Page {
  rows: Row[];
  /** Number of matching records on all pages. */
  total: number;
  limit?: number;
  offset: number;
}

/** One page of a collection, or all of it without `limit`. `parseListQuery` explains the parameters. */
export async function listPage(db: Database, key: ResourceKey, params: Iterable<[string, string]>): Promise<Page> {
  const { where, orderBy, limit, offset } = parseListQuery(key, params);
  const query = db.select().from(table(key)).where(where).orderBy(...orderBy).offset(offset).$dynamic();
  const rows: Row[] = await (limit === undefined ? query : query.limit(limit));
  const total = limit === undefined && !offset ? rows.length : await db.$count(table(key), where);
  return { rows, total, limit, offset };
}

export const listRecords = async (db: Database, key: ResourceKey, params: Iterable<[string, string]> = []): Promise<Row[]> => (await listPage(db, key, params)).rows;

const table = (key: ResourceKey) => RESOURCES[key].table;
const notFound = (key: ResourceKey) => new ApiError(404, `${RESOURCES[key].label}: record not found`);

export async function getRecord(db: Database, key: ResourceKey, id: string): Promise<Row> {
  if (!idSchema.safeParse(id).success) throw new ApiError(404, "Not found");
  const [row] = await db.select().from(table(key)).where(eq(table(key).id, id));
  if (!row) throw notFound(key);
  return row as Row;
}

/** Loads and locks a record until the transaction ends, so what was validated is what gets written. */
export async function lockRecord(tx: Database, key: ResourceKey, id: string, revisions?: number[]): Promise<Row> {
  if (!idSchema.safeParse(id).success) throw new ApiError(404, "Not found");
  const [row] = (await tx.select().from(table(key)).where(eq(table(key).id, id)).for("update")) as Row[];
  if (!row) throw notFound(key);
  if (revisions && !revisions.includes(Number(row.revision))) {
    throw new ApiError(412, "Someone else has changed this record in the meantime", undefined, { current: row });
  }
  return row;
}

async function assertNoCycle(tx: Database, id: string, parentId: string) {
  const rows = await tx.select({ id: capabilities.id, name: capabilities.name, parentId: capabilities.parentId }).from(capabilities);
  if (wouldCycle(rows, id, parentId)) throw new ApiError(422, "Validation failed", { parentId: "A capability cannot be placed below itself" });
}

/**
 * Whether another entry is about the same application on the same asset in the same
 * environment. The unique indexes only compare what is stored, and an entry without
 * an environment means that of the asset. An update only counts when it moves the
 * entry: after a change of the asset, both of two that meet can still be edited.
 */
export async function isLinkedTwice(tx: Database, link: Row, before?: Row): Promise<boolean> {
  const { id, applicationId, assetId } = link as ApplicationAsset;
  const [asset] = await tx.select().from(assets).where(eq(assets.id, assetId));
  const own = environmentOfLink(link as ApplicationAsset, asset);
  if (!own || (before?.applicationId === applicationId && before.assetId === assetId && environmentOfLink(before as ApplicationAsset, asset) === own)) return false;
  const links = await tx.select().from(applicationAssets).where(and(eq(applicationAssets.applicationId, applicationId), eq(applicationAssets.assetId, assetId)));
  return links.some((other) => other.id !== id && environmentOfLink(other, asset) === own);
}

export interface WriteOptions {
  /** Only write when the stored record has one of these revisions (`If-Match`). */
  revisions?: number[];
}

export const createRecord = (db: Database, key: ResourceKey, input: Row, by: Principal): Promise<Row> =>
  withChanges(db, by, (tx, changes) => createIn(tx, changes, key, input), {
    // Two people could otherwise enter the same place at the same time.
    exclusive: key === "applicationAsset",
  });

/** `createRecord` as one step of a larger change. */
export async function createIn(tx: Database, changes: (Change | RepositoryChange)[], key: ResourceKey, input: Row): Promise<Row> {
  const [after] = (await tx.insert(table(key)).values(validateRecord(RESOURCES[key], input)).returning()) as Row[];
  if (key === "applicationAsset" && (await isLinkedTwice(tx, after))) throw new ApiError(409, LINKED_THERE);
  changes.push({ action: "create", key, after });
  return after;
}

/** Partial update: fields that are not in `input` keep their value. An update that changes nothing is not a change. */
export const updateRecord = (db: Database, key: ResourceKey, id: string, input: Row, by: Principal, options: WriteOptions = {}): Promise<Row> =>
  withChanges(db, by, (tx, changes) => updateIn(tx, changes, key, id, input, options), {
    // Two people moving capabilities at the same time could otherwise close a circle together, or move two entries to the same place.
    exclusive: key === "applicationAsset" || (key === "capability" && input.parentId !== undefined),
  });

/** `updateRecord` as one step of a larger change. */
export async function updateIn(tx: Database, changes: (Change | RepositoryChange)[], key: ResourceKey, id: string, input: Row, options: WriteOptions = {}): Promise<Row> {
  const before = await lockRecord(tx, key, id, options.revisions);
  const fields = { ...input };
  delete fields.id;
  const data = validateRecord(RESOURCES[key], fields, before);
  if (!changedFields(key, before, { ...before, ...data }).length) return before;
  if (key === "capability" && data.parentId) await assertNoCycle(tx, String(before.id), String(data.parentId));
  const [after] = (await tx.update(table(key)).set(data).where(eq(table(key).id, id)).returning()) as Row[];
  if (key === "applicationAsset" && (await isLinkedTwice(tx, after, before))) throw new ApiError(409, LINKED_THERE);
  changes.push({ action: "update", key, before, after });
  return after;
}

/** Deletes a record. What the database removes or unlinks along with it, over all levels, is recorded as well. */
export const deleteRecord = (db: Database, key: ResourceKey, id: string, by: Principal, options: WriteOptions = {}): Promise<Row> =>
  withChanges(db, by, (tx, changes) => deleteIn(tx, changes, key, id, options));

/** `deleteRecord` as one step of a larger change. */
export async function deleteIn(tx: Database, changes: (Change | RepositoryChange)[], key: ResourceKey, id: string, options: WriteOptions = {}): Promise<Row> {
  const before = await lockRecord(tx, key, id, options.revisions);
  const { deleted, unlinked } = await findDependents(key, String(before.id), (child, references) =>
    tx
      .select()
      .from(table(child))
      .where(or(...references.map(({ field, ids }) => inArray(table(child)[field], [...ids]))))
      .orderBy(table(child).id) // two deletes that share records wait for each other instead of ending in a deadlock
      .for("update"),
  );
  const after = new Map<unknown, Row>();
  for (const child of new Set(unlinked.map((record) => record.key))) {
    for (const { field } of REFERENCES[child]!) {
      const ids = unlinked.filter((record) => record.key === child && record.fields.includes(field)).map(({ row }) => String(row.id));
      if (!ids.length) continue;
      const rows = (await tx.update(table(child)).set({ [field]: null }).where(inArray(table(child).id, ids)).returning()) as Row[];
      for (const row of rows) after.set(row.id, row);
    }
  }
  await tx.delete(table(key)).where(eq(table(key).id, id));
  // The history relies on this order: consequences follow their cause.
  changes.push(
    { action: "delete", key, before },
    ...deleted.map((record): Change => ({ action: "delete", key: record.key, before: record.row, cascaded: true })),
    ...unlinked.map((record): Change => ({ action: "update", key: record.key, before: record.row, after: after.get(record.row.id), cascaded: true })),
  );
  return before;
}
