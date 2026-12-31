import { and, count, desc, eq, getTableColumns, gt, gte, ilike, inArray, isNull, lt, lte, max, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { QueryBuilder, type PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { findDependents, type Dependent } from "./api/dependents";
import { ApiError } from "./api/errors";
import { nounOf } from "./api/nouns";
import { settlePlace } from "./api/records";
import { REFERENCES, RESOURCES, type ResourceKey } from "./api/resources";
import type { Principal } from "./auth/principal";
import { fieldChanges, recordName, withChanges, type Change, type RepositoryChange } from "./changes";
import { isISODate } from "./dates";
import type { Database } from "./db/client";
import { auditLog, flowSteps, type AuditEntry, type FlowStep } from "./db/schema";
import { AUDIT_ACTIONS, fieldLabel, type AuditAction } from "./history-labels";
import { resourceBySlug } from "./import-export";
import { crossRules, zodIssues } from "./validation";

type Row = Record<string, unknown>;
const KEYS = Object.keys(RESOURCES) as ResourceKey[];
/** Leaves out collections that only a newer version knows. After a rollback their entries are still there. */
const READABLE = or(isNull(auditLog.collection), inArray(auditLog.collection, KEYS));

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------
const moment = z.union([z.string().refine(isISODate), z.iso.datetime({ offset: true })], { error: "Use YYYY-MM-DD or an ISO 8601 time" });

const historyQuery = z.strictObject({
  collection: z.enum(KEYS.map((key) => RESOURCES[key].slug)).optional(),
  /** Without `collection`, this includes the links, interfaces, items, phases and costs that belong to the record. */
  record: z.guid("Must be a valid id").toLowerCase().optional(),
  /** Everything one operation did, e.g. a delete with all it took along. */
  change: z.guid("Must be a valid id").optional(),
  person: z.string().optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  /** Part of the record name. */
  q: z.string().optional(),
  from: moment.optional(),
  /** Inclusive: a date means the end of that day (UTC). */
  to: moment.optional(),
  /** false leaves out consequences of another change, e.g. an interface deleted with its application. */
  cascaded: z.enum(["true", "false"]).optional(),
  /** `nextCursor` of the previous page. */
  cursor: z.coerce.number("Must be a number").int().positive().optional(),
  limit: z.coerce.number("Must be a number").int().min(1).max(200).default(50),
});
export type HistoryQuery = z.infer<typeof historyQuery>;

/** Reads filters from a query string. Blank ones count as not set, unknown ones are refused. */
export function parseHistoryQuery(params: Iterable<[string, string]>): HistoryQuery {
  const parsed = historyQuery.safeParse(Object.fromEntries([...params].filter(([, value]) => value.trim() !== "")));
  if (!parsed.success) {
    const issues = zodIssues(parsed.error);
    throw new ApiError(400, `Invalid query parameters: ${Object.entries(issues).map(([name, message]) => (name === "_" ? message : name)).join(", ")}`, issues);
  }
  return parsed.data;
}

/** Fields that tie a record to the one it is deleted with. */
const PARTS = KEYS.map((key) => [key, (REFERENCES[key] ?? []).filter((ref) => ref.onDelete === "cascade").map((ref) => ref.field)] as const).filter(
  ([, fields]) => fields.length,
);

/** Changes of a record and of its parts. What a part went through because of the record itself is left out: `linked` counts it. */
function about(id: string) {
  const own = and(inArray(auditLog.collection, KEYS), eq(auditLog.recordId, id));
  const causedByIt = new QueryBuilder().select({ id: auditLog.changeId }).from(auditLog).where(and(own, eq(auditLog.cascaded, false)));
  const parts = PARTS.map(([key, fields]) =>
    and(eq(auditLog.collection, key), or(...fields.flatMap((field) => [auditLog.before, auditLog.after].map((row) => sql`${row} ->> ${field}::text = ${id}`)))),
  );
  return or(own, and(or(...parts), or(eq(auditLog.cascaded, false), notInArray(auditLog.changeId, causedByIt))));
}

function conditions(query: HistoryQuery): SQL | undefined {
  const { collection, record, change, person, action, q, from, to, cascaded } = query;
  return and(
    READABLE,
    collection ? eq(auditLog.collection, resourceBySlug(collection)!.key) : undefined,
    record ? (collection ? eq(auditLog.recordId, record) : about(record)) : undefined,
    change ? eq(auditLog.changeId, change) : undefined,
    person ? eq(auditLog.actorName, person) : undefined,
    action ? eq(auditLog.action, action) : undefined,
    q ? ilike(auditLog.recordName, `%${q.trim().replace(/[\\%_]/g, "\\$&")}%`) : undefined,
    from ? gte(auditLog.at, new Date(from)) : undefined,
    to ? (isISODate(to) ? sql`${auditLog.at} < (${to}::date + 1)::timestamp at time zone 'UTC'` : lte(auditLog.at, new Date(to))) : undefined,
    cascaded ? eq(auditLog.cascaded, cascaded === "true") : undefined,
  );
}

export interface HistoryEntry {
  id: number;
  /** Shared by everything one operation changed. */
  changeId: string;
  at: string;
  by: string;
  source: string;
  action: AuditAction;
  /** Null when the whole repository was changed; then `counts` may say how many records were loaded. */
  collection: string | null;
  recordId: string | null;
  name: string | null;
  /** Whether the record exists at the moment. */
  exists: boolean;
  /** Changed fields. Links carry the names of the records as well as their ids. */
  fields: { field: string; from: unknown; to: unknown; fromName?: string | null; toName?: string | null }[];
  counts?: Record<string, unknown>;
  /** A consequence of the change `partOf`. */
  cascaded: boolean;
  partOf?: { action: AuditAction; collection: string; name: string | null };
  /** How many linked records this change took along. */
  linked: number;
  /** The record is gone and this entry can bring it back. */
  restorable: boolean;
  /** Why it cannot come back on its own, e.g. `application "WMS"` has to be restored first. */
  needs?: string;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  total: number;
  nextCursor: number | null;
}

/** Newest entries first. */
export async function listHistory(db: Database, query: HistoryQuery): Promise<HistoryPage> {
  const where = conditions(query);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select()
      .from(auditLog)
      .where(and(where, query.cursor ? lt(auditLog.id, query.cursor) : undefined))
      .orderBy(desc(auditLog.id))
      .limit(query.limit + 1),
    db.select({ total: count() }).from(auditLog).where(where),
  ]);
  const page = rows.slice(0, query.limit);
  return { entries: await present(db, page), total, nextCursor: rows.length > page.length ? page[page.length - 1].id : null };
}

export async function listPeople(db: Database): Promise<string[]> {
  return (await db.selectDistinct({ name: auditLog.actorName }).from(auditLog).orderBy(auditLog.actorName)).map((row) => row.name);
}

interface KnownRecord {
  key: ResourceKey;
  name: string | null;
  exists: boolean;
}

/** Looks up the given records and everything they refer to: the current name, or the last one in the history. */
async function lookUp(db: Database, records: { key: ResourceKey; row: Row }[]): Promise<Map<string, KnownRecord>> {
  const wanted = new Map<ResourceKey, Set<string>>();
  const want = (key: ResourceKey, id: unknown) => id && wanted.set(key, (wanted.get(key) ?? new Set()).add(String(id)));
  for (const { key, row } of records) {
    want(key, row.id);
    for (const { field, target } of REFERENCES[key] ?? []) want(target, row[field]);
  }
  const known = new Map<string, KnownRecord>();
  for (const [key, ids] of wanted) {
    const { table } = RESOURCES[key];
    const rows = (await db.select().from(table).where(inArray(table.id, [...ids]))) as Row[];
    for (const row of rows) known.set(String(row.id), { key, name: recordName(key, row), exists: true });
    const gone = [...ids].filter((id) => !known.has(id));
    if (!gone.length) continue;
    const last = await db
      .selectDistinctOn([auditLog.recordId], { id: auditLog.recordId, name: auditLog.recordName })
      .from(auditLog)
      .where(and(eq(auditLog.collection, key), inArray(auditLog.recordId, gone)))
      .orderBy(auditLog.recordId, desc(auditLog.id));
    for (const { id, name } of last) known.set(id!, { key, name, exists: false });
  }
  return known;
}

/** Links have no name of their own; the records they connect describe them, and what tells two links between the same records apart. */
function titleOf(key: ResourceKey, row: Row, known: Map<string, KnownRecord>): string | null {
  const parts = (REFERENCES[key] ?? []).filter(({ onDelete }) => onDelete === "cascade").map(({ field }) => known.get(String(row[field]))?.name);
  if (key === "applicationCost") parts.push(String(row.category));
  if (key === "applicationAsset" && row.environment) parts.push(String(row.environment));
  return recordName(key, row) ?? (parts.filter(Boolean).join(" · ") || null);
}

const inWords = (key: ResourceKey, name: string | null | undefined) => (name ? `${nounOf(key)} "${name}"` : nounOf(key));

/** The first record a deleted one cannot exist without and that is gone as well. */
const missingPartner = (key: ResourceKey, row: Row, known: Map<string, KnownRecord>) =>
  (REFERENCES[key] ?? []).find(({ field, onDelete }) => onDelete === "cascade" && row[field] && !known.get(String(row[field]))?.exists);

async function present(db: Database, rows: AuditEntry[]): Promise<HistoryEntry[]> {
  if (!rows.length) return [];
  const keyOf = (entry: AuditEntry) => entry.collection as ResourceKey;
  const deleted = rows.filter((entry) => entry.action === "delete").map((entry) => entry.recordId!);
  // One change can have several causes, each recorded right before its consequences.
  const causes = db.$with("causes").as(
    db
      .select({
        id: auditLog.id,
        cascaded: auditLog.cascaded,
        cause: sql<number>`max(${auditLog.id}) filter (where not ${auditLog.cascaded}) over (partition by ${auditLog.changeId} order by ${auditLog.id})`.as("cause"),
      })
      .from(auditLog)
      .where(inArray(auditLog.changeId, [...new Set(rows.map((entry) => entry.changeId))])),
  );
  const ids = rows.map((entry) => entry.id);
  const [known, roots, linked, newest] = await Promise.all([
    lookUp(db, rows.flatMap((entry) => [entry.before, entry.after].flatMap((row) => (entry.collection && row ? [{ key: keyOf(entry), row }] : [])))),
    db
      .with(causes)
      .select({ id: causes.id, action: auditLog.action, collection: auditLog.collection, name: auditLog.recordName })
      .from(causes)
      .innerJoin(auditLog, eq(auditLog.id, causes.cause))
      .where(and(READABLE, inArray(causes.id, ids), eq(causes.cascaded, true))),
    db
      .with(causes)
      .select({ cause: causes.cause, total: count() })
      .from(causes)
      .where(and(inArray(causes.cause, ids), eq(causes.cascaded, true)))
      .groupBy(causes.cause),
    deleted.length
      ? db
          .select({ id: max(auditLog.id) })
          .from(auditLog)
          .where(and(inArray(auditLog.collection, KEYS), inArray(auditLog.recordId, deleted), eq(auditLog.action, "delete")))
          .groupBy(auditLog.recordId)
      : [],
  ]);
  const rootOf = new Map(roots.map((entry) => [entry.id, entry]));
  const linkedTo = new Map(linked.map((entry) => [entry.cause, entry.total]));
  const latest = new Set(newest.map((entry) => entry.id));

  return rows.map((entry) => {
    const { id, changeId, source, recordId, cascaded, before, after } = entry;
    const action = entry.action as AuditAction;
    const common = { id, changeId, at: entry.at.toISOString(), by: entry.actorName, source, action, recordId, cascaded };
    if (!entry.collection) return { ...common, collection: null, name: null, exists: true, fields: [], counts: after ?? {}, linked: 0, restorable: false };

    const key = keyOf(entry);
    const row = (after ?? before)!;
    const references = new Set((REFERENCES[key] ?? []).map((ref) => ref.field));
    const nameOf = (value: unknown) => (value ? (known.get(String(value))?.name ?? null) : null);
    const exists = !!known.get(String(recordId))?.exists;
    const partner = action === "delete" && !exists && latest.has(id) ? missingPartner(key, row, known) : undefined;
    const root = rootOf.get(id);
    return {
      ...common,
      collection: RESOURCES[key].slug,
      name: titleOf(key, row, known),
      exists,
      fields: fieldChanges(key, before ?? undefined, after ?? undefined).map((change) =>
        references.has(change.field) ? { ...change, fromName: nameOf(change.from), toName: nameOf(change.to) } : change,
      ),
      partOf: root?.collection ? { action: root.action as AuditAction, collection: RESOURCES[root.collection as ResourceKey].slug, name: root.name } : undefined,
      linked: linkedTo.get(id) ?? 0,
      restorable: action === "delete" && !exists && latest.has(id) && !partner,
      needs: partner && inWords(partner.target, nameOf(row[partner.field])),
    };
  });
}

// ---------------------------------------------------------------------------
// Restoring
// ---------------------------------------------------------------------------
export interface RestoreReport {
  record: { collection: string; id: string; name: string | null };
  /** Restored records per collection, including the record itself. */
  restored: Record<string, number>;
  /** Records that had lost their link to the restored one and have it back. */
  relinked: number;
  leftOut: { collection: string; id: string; name: string | null; reason: string }[];
}

/** Turns a row from the history into column values; there, times are text. */
function toValues(key: ResourceKey, row: Row): Row {
  const values: Row = {};
  for (const [field, column] of Object.entries(getTableColumns(RESOURCES[key].table) as Record<string, PgColumn>)) {
    const value = row[field];
    values[field] = column.dataType === "date" && typeof value === "string" ? new Date(value) : value;
  }
  return { ...values, revision: Number(row.revision) + 1, updatedAt: new Date() };
}

/** Whether `id` is the capability itself or one of the levels above it. */
async function isAtOrAbove(tx: Database, id: string, capability: string) {
  const { table } = RESOURCES.capability;
  const seen = new Set<string>();
  for (let current: string | null = capability; current && !seen.has(current); ) {
    if (current === id) return true;
    seen.add(current);
    const [row] = await tx.select({ parentId: table.parentId }).from(table).where(eq(table.id, current));
    current = (row?.parentId as string | null) ?? null;
  }
  return false;
}

/**
 * Leaves a restored step its old place in the flow. When all others there were
 * added or moved after the entry `since`, with which it was deleted, they came
 * after it: they and everything behind them move on by one. One that has been
 * there all along happened at the same time, and still does.
 */
async function makeRoom(tx: Database, changes: (Change | RepositoryChange)[], { id, flowId, position }: FlowStep, since: number) {
  const behind = await tx.select().from(flowSteps).where(and(eq(flowSteps.flowId, flowId), gte(flowSteps.position, position), ne(flowSteps.id, id))).orderBy(flowSteps.position, flowSteps.id);
  const there = behind.filter((step) => step.position === position);
  if (!there.length) return;
  const came = (
    await tx
      .selectDistinctOn([auditLog.recordId], { action: auditLog.action, before: auditLog.before })
      .from(auditLog)
      .where(
        and(
          gt(auditLog.id, since),
          eq(auditLog.collection, "flowStep"),
          inArray(auditLog.recordId, there.map(({ id }) => id)),
          inArray(auditLog.action, ["create", "update"]),
          sql`(${auditLog.before} ->> 'flowId', ${auditLog.before} ->> 'position') is distinct from (${auditLog.after} ->> 'flowId', ${auditLog.after} ->> 'position')`,
        ),
      )
      .orderBy(auditLog.recordId, auditLog.id)
  ).filter(({ before }) => !before || before.flowId !== flowId || before.position !== position);
  if (came.length < there.length) return;
  for (const before of behind) {
    const [after] = await tx.update(flowSteps).set({ position: before.position + 1 }).where(eq(flowSteps.id, before.id)).returning();
    changes.push({ action: "update", key: "flowStep", before, after, cascaded: true });
  }
}

/** What the deletion of a record took along, as the change it was part of recorded it. */
async function recordedDependents(tx: Database, { changeId }: AuditEntry, root: Dependent) {
  const entries = await tx.select().from(auditLog).where(and(eq(auditLog.changeId, changeId), eq(auditLog.cascaded, true))).orderBy(auditLog.id);
  return findDependents(root.key, String(root.row.id), (key, references) =>
    entries.flatMap(({ collection, action, before }) =>
      collection === key && references.some(({ field, ids, onDelete }) => (action === "delete") === (onDelete === "cascade") && ids.has(String(before![field]))) ? [before!] : [],
    ),
  );
}

/**
 * Brings back a deleted record under its old id, with everything that was
 * deleted because of it, and links again what the deletion had unlinked.
 * Fails when the record itself cannot come back; linked records that cannot are
 * left out and reported.
 */
export async function restoreRecord(db: Database, entryId: number, by: Principal): Promise<RestoreReport> {
  return withChanges(db, by, async (tx, changes) => {
    // Locked, so that a second person restoring the same record waits and then sees that it is back.
    const [entry] = await tx.select().from(auditLog).where(and(READABLE, eq(auditLog.id, entryId))).for("update");
    if (!entry) throw new ApiError(404, "There is no such entry in the history");
    if (entry.action !== "delete" || !entry.before) throw new ApiError(422, "Only deleted records can be restored");
    const root = { key: entry.collection as ResourceKey, row: entry.before };
    const rootId = String(entry.recordId);

    const { deleted, unlinked } = await recordedDependents(tx, entry, root);
    const known = await lookUp(tx, [root, ...deleted, ...unlinked]);
    const name = titleOf(root.key, root.row, known);
    const report: RestoreReport = { record: { collection: RESOURCES[root.key].slug, id: rootId, name }, restored: {}, relinked: 0, leftOut: [] };
    const leaveOut = (key: ResourceKey, id: unknown, title: string | null, reason: string) => {
      if (report.leftOut.some((record) => record.id === id)) return; // several records had a link to it
      report.leftOut.push({ collection: RESOURCES[key].slug, id: String(id), name: title, reason });
    };

    /** Inserts a deleted record again, or says why that is impossible. */
    async function bringBack({ key, row }: Dependent, cascaded: boolean): Promise<string | undefined> {
      if (known.get(String(row.id))?.exists) return "it exists again";
      const partner = missingPartner(key, row, known);
      if (partner) return `the ${inWords(partner.target, known.get(String(row[partner.field]))?.name)} no longer exists`;
      const values = toValues(key, row);
      for (const { field, target } of REFERENCES[key] ?? []) {
        if (!values[field] || known.get(String(values[field]))?.exists) continue;
        leaveOut(target, values[field], known.get(String(values[field]))?.name ?? null, "it no longer exists");
        values[field] = null;
      }
      const [issue] = Object.values(crossRules[key](values));
      if (issue) return `its values are not allowed (${issue})`;
      const { table } = RESOURCES[key];
      // Nobody could link a record that was gone, so only a link restored on its own can meet its successor.
      const place = !cascaded && key === "applicationAsset" ? await settlePlace(tx, values) : null;
      const [after] = place?.taken ? [] : ((await tx.insert(table).values({ ...values, ...(place && { environment: place.environment }) }).onConflictDoNothing().returning()) as Row[]);
      if (!after) return recordName(key, row) ? `another ${nounOf(key)} is called "${recordName(key, row)}" now. Rename that one first` : "the same link was added again";
      known.set(String(after.id), { key, name: recordName(key, after), exists: true });
      changes.push({ action: "restore", key, after, ...(cascaded ? { cascaded } : {}) } satisfies Change);
      if (key === "flowStep") await makeRoom(tx, changes, after as unknown as FlowStep, entry.id);
      report.restored[RESOURCES[key].slug] = (report.restored[RESOURCES[key].slug] ?? 0) + 1;
    }

    const [{ newer }] = await tx
      .select({ newer: count() })
      .from(auditLog)
      .where(and(eq(auditLog.collection, root.key), eq(auditLog.recordId, rootId), eq(auditLog.action, "delete"), gt(auditLog.id, entry.id)));
    const problem = newer ? "it was restored and deleted again later. Use the newest entry of its history" : await bringBack(root, false);
    if (problem) throw new ApiError(409, `The ${inWords(root.key, name)} cannot be restored: ${problem}.`);

    // The steps of flows in their order, so that each finds its old place among the others.
    const placeOf = ({ key, row }: Dependent) => (key === "flowStep" ? Number(row.position) : Number.MIN_SAFE_INTEGER);
    for (const record of deleted.sort((a, b) => placeOf(a) - placeOf(b))) {
      const reason = await bringBack(record, true);
      if (reason) leaveOut(record.key, record.row.id, titleOf(record.key, record.row, known), reason);
    }
    for (const { key, row, fields } of unlinked) {
      const { table } = RESOURCES[key];
      const [before] = (await tx.select().from(table).where(eq(table.id, row.id)).for("update")) as Row[];
      const links: Row = {};
      for (const field of fields) {
        const target = known.get(String(row[field]))!;
        const reason = !before
          ? "it no longer exists"
          : !target.exists
            ? `the ${inWords(target.key, target.name)} no longer exists`
            : before[field]
              ? `it has another ${fieldLabel(field).toLowerCase()} now`
              : key === "capability" && (await isAtOrAbove(tx, String(row.id), String(row[field])))
                ? "it is above the restored capability now"
                : null;
        if (reason) leaveOut(key, row.id, titleOf(key, before ?? row, known), reason);
        else links[field] = row[field];
      }
      if (!Object.keys(links).length) continue;
      const [after] = (await tx.update(table).set(links).where(eq(table.id, row.id)).returning()) as Row[];
      changes.push({ action: "update", key, before, after, cascaded: true });
      report.relinked++;
    }
    return report;
  }, { exclusive: true }); // links it has to check again must not change meanwhile
}
