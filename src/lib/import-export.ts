import { inArray, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { ApiError } from "./api/errors";
import { IMPORT_ORDER, REFERENCES, RESOURCES, type ResourceKey } from "./api/resources";
import type { Principal } from "./auth/principal";
import { recordName, withChanges, type Change, type RepositoryChange } from "./changes";
import { parseCsv } from "./csv";
import type { Database } from "./db/client";
import { loadFoundIn } from "./data/flows";
import { clearDatabase, lockCollections, readConsistently } from "./db/collections";
import { hasUniqueKey, naturalKey, planImport, SERVER_FIELDS, type CollectionPlan, type ImportFile, type ImportPlan, type Row } from "./import-plan";

export { toCsv } from "./csv";

export const SNAPSHOT_FORMAT = "horizon-ea";
export const SNAPSHOT_VERSION = 1;

export function resourceBySlug(slug: string) {
  return Object.values(RESOURCES).find((r) => r.slug === slug);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
async function loadAll(db: Database, keys: ResourceKey[] = IMPORT_ORDER) {
  const all: Partial<Record<ResourceKey, Row[]>> = {};
  // Exported times have milliseconds, so finer differences must not decide the order either.
  const sortable = (column: PgColumn): PgColumn | SQL => (column.columnType === "PgTimestamp" ? sql`date_trunc('milliseconds', ${column})` : column);
  for (const key of keys) {
    const r = RESOURCES[key];
    all[key] = (await db
      .select()
      .from(r.table)
      .orderBy(...r.orderBy.map(sortable), r.table.id)) as Row[];
  }
  return all;
}

const loadConsistently = (db: Database, keys?: ResourceKey[]) => readConsistently(db, (tx) => loadAll(tx, keys));

export async function exportSnapshot(db: Database) {
  const all = await loadConsistently(db);
  const data: Record<string, Row[]> = {};
  // The revision only detects conflicting edits of this instance; a restore continues counting.
  for (const key of IMPORT_ORDER) {
    data[RESOURCES[key].slug] = all[key]!.map((row) => {
      const exported = { ...row };
      delete exported.revision;
      return exported;
    });
  }
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    exportedAt: new Date().toISOString(),
    data,
  };
}

/** Flat rows for one resource including human readable reference labels (for CSV / reporting). */
export async function exportRows(db: Database, key: ResourceKey) {
  const refs = REFERENCES[key] ?? [];
  const all = await loadConsistently(db, [...new Set([key, ...refs.map((r) => r.target)])]);
  const labels = new Map<string, string>();
  for (const { target } of refs) for (const row of all[target]!) labels.set(String(row.id), recordName(target, row) ?? "");

  const fields = ["id", ...Object.keys(RESOURCES[key].schema.shape)];
  const columns = csvColumns(key);
  const rows = all[key]!.map((row) => {
    const out: Row = {};
    for (const f of fields) {
      out[f] = row[f] ?? "";
      const ref = refs.find((r) => r.field === f);
      if (ref) out[ref.label] = row[f] ? (labels.get(String(row[f])) ?? "") : "";
    }
    return out;
  });
  return { columns, rows };
}

/** CSV columns for a collection: id, fields, and a readable label column after each reference id. */
export function csvColumns(key: ResourceKey) {
  const refs = REFERENCES[key] ?? [];
  const columns: string[] = [];
  for (const f of ["id", ...Object.keys(RESOURCES[key].schema.shape)]) {
    columns.push(f);
    const ref = refs.find((r) => r.field === f);
    if (ref) columns.push(ref.label);
  }
  return columns;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------
const knownFields = (key: ResourceKey) => new Set([...csvColumns(key), ...SERVER_FIELDS]);

/** Reads a CSV file with the records of one collection. */
export function readCsv(key: ResourceKey, text: string): ImportFile {
  const { slug, label } = RESOURCES[key];
  const { columns, headerRow, rows, rowNumbers, errors, unnamed } = parseCsv(text);
  const known = knownFields(key);
  return {
    collections: { [key]: rows },
    rowNumbers,
    errors: errors.map(({ row, message }) => ({ resource: slug, row, issues: { _: message } })),
    warnings: [
      ...columns.filter((name) => !known.has(name)).map((name) => `Column "${name}" is not known in ${label} and was ignored`),
      ...unnamed.map((position) => `Column ${position} has no name and was ignored`),
    ].map((message) => ({ resource: slug, row: headerRow, message })),
  };
}

/** Reads a full snapshot, or an object with records by resource slug / key. */
export function readCollections(input: unknown): ImportFile {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ApiError(400, 'The import must be a JSON object with records by collection, e.g. { "applications": [...] }');
  let data = input as Row;
  if (data.format === SNAPSHOT_FORMAT) {
    if (data.version !== SNAPSHOT_VERSION) {
      throw new ApiError(422, `This snapshot has version ${JSON.stringify(data.version) ?? "none"}, but this instance reads version ${SNAPSHOT_VERSION}. Import it with the HorizonEA release that wrote it`);
    }
    if (!data.data || typeof data.data !== "object") throw new ApiError(400, "This snapshot contains no data");
    data = data.data as Row;
  }
  const file: ImportFile = { collections: {}, errors: [], warnings: [] };
  for (const [name, value] of Object.entries(data)) {
    const resource = resourceBySlug(name) ?? (Object.hasOwn(RESOURCES, name) ? RESOURCES[name as ResourceKey] : undefined);
    if (!resource) {
      if (Array.isArray(value)) file.warnings.push({ resource: name, message: "Unknown collection, its records were ignored" });
      continue;
    }
    if (!Array.isArray(value)) throw new ApiError(400, `"${name}" must be an array of records`);
    file.collections[resource.key] = [...(file.collections[resource.key] ?? []), ...value];

    const known = knownFields(resource.key);
    const ignored = new Map<string, number>();
    value.forEach((row, index) => {
      if (!row || typeof row !== "object") return;
      for (const field of Object.keys(row)) if (!known.has(field) && !ignored.has(field)) ignored.set(field, index + 1);
    });
    for (const [field, row] of ignored) file.warnings.push({ resource: resource.slug, row, message: `Field "${field}" is not known and was ignored` });
  }
  if (!Object.keys(file.collections).length) {
    throw new ApiError(400, `No known collections found. Expected keys such as: ${IMPORT_ORDER.map((k) => RESOURCES[k].slug).join(", ")}`);
  }
  return file;
}

export interface ImportOptions {
  /**
   * - merge:   rows are matched by `id`, then by natural key (e.g. name); matches are updated, others created.
   * - replace: all existing data is removed first.
   */
  mode: "merge" | "replace";
  dryRun?: boolean;
  /** A replace import has to name the number of records it deletes. */
  confirmDelete?: number;
}

export interface ImportReport extends Pick<ImportPlan, "summary" | "errors" | "warnings"> {
  mode: ImportOptions["mode"];
  dryRun: boolean;
  applied: boolean;
  /** Number of existing records a replace import deletes. */
  deletes: number;
}

const BATCH = 500;
/** Far more than an enterprise has. Millions of tiny records would exhaust the memory of the server. */
const MAX_RECORDS = 500_000;

/**
 * Validates and applies an import. All-or-nothing: if any row has a problem,
 * nothing is written and the report lists every problem.
 */
export async function importData(db: Database, file: ImportFile, options: ImportOptions, by: Principal): Promise<ImportReport> {
  const replace = options.mode === "replace";
  const dryRun = !!options.dryRun;
  const inFile = IMPORT_ORDER.filter((key) => file.collections[key]?.length);
  const total = inFile.reduce((sum, key) => sum + file.collections[key]!.length, 0);
  if (total > MAX_RECORDS) throw new ApiError(413, `The import has ${total} records; at most ${MAX_RECORDS} are possible at once`);
  if (replace && !total && !file.errors.length) throw new ApiError(422, "The import contains no records. Nothing was deleted");

  const needed = replace ? IMPORT_ORDER : IMPORT_ORDER.filter((key) => inFile.some((k) => k === key || REFERENCES[k]?.some((r) => r.target === key)));
  const prepare = async (tx: Database) => {
    const stored = await loadAll(tx, needed);
    const plan = planImport(file, replace ? {} : stored, { restoreTimes: replace, found: inFile.includes("applicationAsset") ? await loadFoundIn(tx) : () => null });
    const deletes = replace ? Object.values(stored).reduce((sum, rows) => sum + rows.length, 0) : 0;
    const report: ImportReport = { mode: options.mode, dryRun, applied: false, deletes, summary: plan.summary, errors: plan.errors, warnings: plan.warnings };
    if (!total && !file.errors.length) report.warnings.push({ resource: Object.keys(file.collections).map((key) => RESOURCES[key as ResourceKey].slug).join(", "), message: "The import contains no records" });
    // Snapshots from before data objects and flows existed, and files with interfaces only, would lose them without a word.
    const lost = (key: ResourceKey) => (replace && inFile.includes("interface") && !inFile.includes(key) ? stored[key]!.length : 0);
    const [links, flows] = [lost("interfaceDataObject"), lost("flow")];
    if (links) report.warnings.push({ resource: RESOURCES.interfaceDataObject.slug, message: `The file does not say which data objects its interfaces carry. Importing it removes ${links === 1 ? "the only link" : `all ${links} links`} between interfaces and data objects` });
    if (flows) report.warnings.push({ resource: RESOURCES.flow.slug, message: `The file contains no flows. Importing it removes ${flows === 1 ? "the only one with its steps" : `all ${flows} with their steps`}` });
    return { stored, plan, report };
  };
  if (dryRun) return (await readConsistently(db, prepare)).report;

  return withChanges(db, { ...by, source: by.source === "ui" ? "import" : by.source }, async (tx, changes) => {
    // What was validated is what gets written: nobody else changes the data in between.
    await lockCollections(tx, "EXCLUSIVE");
    const { stored, plan, report } = await prepare(tx);
    if (report.errors.length) return report;
    if (replace) {
      if (report.deletes && options.confirmDelete !== report.deletes) {
        throw new ApiError(409, `This import deletes ${report.deletes} existing records. Repeat it with confirmDelete=${report.deletes} to go ahead`, undefined, { deletes: report.deletes });
      }
      await replaceAll(tx, plan, stored, changes);
    } else {
      for (const collection of plan.collections) await mergeCollection(tx, collection, changes);
    }
    return { ...report, applied: true };
  }, { exclusive: true });
}

async function replaceAll(tx: Database, plan: ImportPlan, stored: Partial<Record<ResourceKey, Row[]>>, changes: (Change | RepositoryChange)[]) {
  await clearDatabase(tx);
  for (const { key, creates } of plan.collections) {
    // Someone may still have the old version of a record open; its revision must not come up again.
    const revisions = new Map(stored[key]!.map((row) => [row.id, Number(row.revision)]));
    await insertRecords(tx, key, creates.map((row) => ({ ...row, revision: (revisions.get(row.id) ?? 0) + 1 })));
  }
  changes.push({ action: "import", key: null, counts: Object.fromEntries(plan.collections.map(({ key, creates }) => [RESOURCES[key].slug, creates.length])) });
}

async function mergeCollection(tx: Database, { key, creates, updates }: CollectionPlan, changes: (Change | RepositoryChange)[]) {
  const { table, schema } = RESOURCES[key];
  if (hasUniqueKey(key)) await releaseKeys(tx, key, creates, updates);
  for (const after of await insertRecords(tx, key, creates)) changes.push({ action: "create", key, after });

  // An insert that finds every id taken is an update of many records in one statement.
  const updatedAt = new Date();
  const set = Object.fromEntries([...Object.keys(schema.shape), "revision", "updatedAt"].map((field) => [field, sql`excluded.${sql.identifier(table[field].name)}`]));
  for (let i = 0; i < updates.length; i += BATCH) {
    const batch = updates.slice(i, i + BATCH);
    const values = batch.map(({ before, after }) => ({ ...after, revision: Number(before.revision) + 1, updatedAt }));
    const rows = (await tx.insert(table).values(values).onConflictDoUpdate({ target: table.id, set }).returning()) as Row[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const { before } of batch) changes.push({ action: "update", key, before, after: byId.get(before.id) });
  }
}

async function insertRecords(tx: Database, key: ResourceKey, records: Row[]): Promise<Row[]> {
  const { table } = RESOURCES[key];
  const parent = REFERENCES[key]?.find((r) => r.target === key);
  const sorted = parent ? parentsFirst(records, parent.field) : records;
  const inserted: Row[] = [];
  for (let i = 0; i < sorted.length; i += BATCH) {
    for (const row of (await tx.insert(table).values(sorted.slice(i, i + BATCH)).returning()) as Row[]) inserted.push(row);
  }
  return inserted;
}

/** A batch can only refer to records that are already there. */
function parentsFirst(records: Row[], field: string): Row[] {
  const byId = new Map(records.map((row) => [row.id, row]));
  const sorted = new Set<Row>();
  for (const record of records) {
    const chain: Row[] = [];
    for (let row: Row | undefined = record; row && !sorted.has(row); row = byId.get(row[field])) chain.push(row);
    for (const row of chain.reverse()) sorted.add(row);
  }
  return [...sorted];
}

/**
 * PostgreSQL checks unique keys row by row. Records whose name goes to another
 * record give it up first, so that an import can swap names. Links have no name
 * to change; nothing refers to them, so they are removed and written again.
 */
async function releaseKeys(tx: Database, key: ResourceKey, creates: Row[], updates: CollectionPlan["updates"]) {
  const { table } = RESOURCES[key];
  const wanted = new Set([...creates, ...updates.map(({ after }) => after)].map((row) => naturalKey(key, row)));
  const ids = updates.filter(({ before, after }) => naturalKey(key, before) !== naturalKey(key, after) && wanted.has(naturalKey(key, before))).map(({ before }) => String(before.id));
  for (let i = 0; i < ids.length; i += BATCH) {
    const holders = inArray(table.id, ids.slice(i, i + BATCH));
    if ("name" in table) await tx.update(table).set({ name: sql`${table.id}::text` }).where(holders);
    else await tx.delete(table).where(holders);
  }
}
