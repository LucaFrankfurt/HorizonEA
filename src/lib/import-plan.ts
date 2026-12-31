import { getTableConfig } from "drizzle-orm/pg-core";
import { z } from "zod";
import { IMPORT_ORDER, REFERENCES, RESOURCES, type Reference, type ResourceKey } from "./api/resources";
import { changedFields, recordName } from "./changes";
import type { Asset } from "./db/schema";
import { environmentOfLink, keptEnvironment, type FoundIn, type PlaceEntry } from "./runtime";
import { crossRules, parsePartial, zodIssues, type Issues } from "./validation";

/**
 * Decides what an import does to every record, without touching the database.
 * The dry run and the import itself use the same plan, so whatever would make
 * the import fail has to be found here.
 */
export type Row = Record<string, unknown>;
type Collections = Partial<Record<ResourceKey, Row[]>>;

export interface RowProblem {
  /** URL name of the collection. */
  resource: string;
  row: number;
  issues: Issues;
}

export interface ImportWarning {
  resource: string;
  row?: number;
  message: string;
}

/** The content of a JSON or CSV file. */
export interface ImportFile {
  collections: Collections;
  /** Row numbers of a CSV file as a spreadsheet shows them. Records of a JSON file count from 1. */
  rowNumbers?: number[];
  errors: RowProblem[];
  warnings: ImportWarning[];
}

export type ImportSummary = Partial<Record<ResourceKey, { created: number; updated: number; unchanged: number }>>;

export interface CollectionPlan {
  key: ResourceKey;
  /** Complete new records. */
  creates: Row[];
  /** Records before and after the import. Records that stay the same are left out. */
  updates: { before: Row; after: Row }[];
}

export interface ImportPlan {
  collections: CollectionPlan[];
  summary: ImportSummary;
  errors: RowProblem[];
  warnings: ImportWarning[];
}

/** Maintained by the server. Only a replace import restores the times. */
const TIMES = ["createdAt", "updatedAt", "eolCheckedAt"];
export const SERVER_FIELDS = [...TIMES, "revision"];
const timeSchema = z.coerce.date({ error: "Must be a point in time such as 2026-01-31T12:00:00Z" }).min(new Date(0)).max(new Date("9999-12-31"));

/** A null character or half of a surrogate pair: valid in JSON, but not in PostgreSQL. */
const UNSTORABLE = /[\0\p{Surrogate}]/u;

const guid = z.guid();
const text = (value: unknown) => (value === undefined || value === null ? "" : String(value).trim());
const fold = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

function groupBy(rows: Row[], keyOf: (row: Row) => string) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
}

/** Whether the database refuses two records with the same natural key. */
export const hasUniqueKey = (key: ResourceKey) => getTableConfig(RESOURCES[key].table).indexes.some((index) => index.config.unique);

/** The natural key of a stored or validated record. */
export const naturalKey = (key: ResourceKey, row: Row) => RESOURCES[key].naturalKey.map((field) => row[field] ?? "").join("\0");

/** A record with its natural key spelled out, so that two that say the same in different words are one: a link without an environment is about that of its asset, or about where a connection has found the application. */
type Meaning = (row: Row) => Row;
const entryOf = (row: Row) => ({ ...row, environment: row.environment ?? null, role: text(row.role) }) as PlaceEntry;
const meaningIn = (key: ResourceKey, assets: Map<string, Asset>, found: FoundIn): Meaning =>
  key === "applicationAsset" ? (row) => ({ ...row, environment: environmentOfLink(entryOf(row), assets.get(String(row.assetId)), found) }) : (row) => row;

/** Unvalidated input with the fields of its natural key as they would be stored; null when a part is missing or invalid. */
function inputKeyReader(key: ResourceKey) {
  const { schema, naturalKey: fields } = RESOURCES[key];
  const keySchema = schema.pick(Object.fromEntries(fields.map((field) => [field, true])) as never);
  return (input: Row): Row | null => {
    const parsed = keySchema.safeParse(input);
    return parsed.success ? { ...input, ...(parsed.data as Row) } : null;
  };
}

/** One row of the file on its way to becoming a record. */
interface Entry {
  row: number;
  raw: Row;
  /** Fields as they get validated: references are ids. */
  input: Row;
  issues: Issues;
  /** Id given in the file. PostgreSQL returns ids in lower case. */
  fileId: string | null;
  id: string;
  /** Stored record that this row changes. */
  stored?: Row;
  after?: Row;
}

function readEntry(key: ResourceKey, raw: Row, row: number): Entry {
  const entry: Entry = { row, raw, input: {}, issues: {}, fileId: null, id: "" };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...entry, raw: {}, issues: { _: "Record must be an object" } };
  for (const field of Object.keys(RESOURCES[key].schema.shape)) {
    if (!(field in raw)) continue;
    const value = raw[field];
    if (typeof value === "string" && UNSTORABLE.test(value)) entry.issues[field] = "Contains characters that cannot be stored";
    else entry.input[field] = value;
  }
  if (guid.safeParse(text(raw.id)).success) entry.fileId = text(raw.id).toLowerCase();
  return entry;
}

/** The records of a collection as they are after the import, for the references of other rows. */
class Target {
  readonly names = new Map<string, string>();
  /** Ids in the file of rows that matched a stored record with another id. */
  private readonly aliases = new Map<string, string>();
  /** Ids by name, from the strictest to the most lenient comparison. */
  private readonly levels: Map<string, string[]>[];

  constructor(key: ResourceKey, untouched: Row[], entries: Entry[]) {
    const rows = [...untouched, ...entries.map((e): Row => ({ ...e.stored, ...e.input, id: e.id }))];
    for (const row of rows) this.names.set(String(row.id), (recordName(key, row) ?? "").trim());
    for (const e of entries) if (e.fileId) this.aliases.set(e.fileId, e.id);
    const index = (nameOf: (row: Row) => string) =>
      new Map([...groupBy(rows, nameOf)].map(([name, group]) => [name, group.map((row) => String(row.id))]));
    this.levels = [index((row) => this.names.get(String(row.id))!), index((row) => fold(this.names.get(String(row.id))!))];
    // "Redis" is the entry without a version when there is one, even next to "Redis 7".
    if (key === "technology") this.levels.push(index((row) => fold(`${text(row.name)} ${text(row.version)}`)), index((row) => fold(text(row.name))));
  }

  byId(id: string) {
    const wanted = id.toLowerCase();
    const found = this.aliases.get(wanted) ?? wanted;
    return this.names.has(found) ? found : null;
  }

  byName(name: string): string[] {
    for (const [i, level] of this.levels.entries()) {
      const found = level.get(i ? fold(name) : name);
      if (found) return found;
    }
    return [];
  }
}

/** Turns the id or name of a linked record into the id it has after the import. */
function resolveReference(entry: Entry, { field, label, target }: Reference, records: Target): string | null {
  const id = text(entry.raw[field]);
  const name = text(entry.raw[label]);
  if (id) {
    const found = records.byId(id);
    entry.input[field] = found ?? id;
    if (!found) entry.issues[field] = `Unknown ${target} id "${id}"`;
    else if (name && !records.byName(name).includes(found) && records.byId(name) !== found) {
      return `${label} "${name}" was ignored, because ${field} belongs to "${records.names.get(found)}"`;
    }
  } else if (name) {
    const found = records.byId(name) ?? records.byName(name);
    if (typeof found === "string") entry.input[field] = found;
    else if (found.length === 1) entry.input[field] = found[0];
    else entry.issues[label] = found.length ? `"${name}" is ambiguous` : `Unknown ${target} "${name}"`;
  } else if (field in entry.raw || label in entry.raw) {
    entry.input[field] = null;
  }
  return null;
}

const labelOf = (key: ResourceKey, field: string) => REFERENCES[key]?.find((r) => r.field === field)?.label ?? field;
/** Names of natural key fields for people, e.g. "application and asset". */
const listOf = (key: ResourceKey, fields: string[]) => new Intl.ListFormat("en-GB").format(fields.map((field) => labelOf(key, field)));
/** What tells records apart, e.g. "the environment or the id". */
const anyOf = (key: ResourceKey, fields: string[]) => new Intl.ListFormat("en-GB", { type: "disjunction" }).format([...fields, "id"].map((field) => `the ${labelOf(key, field)}`));

/**
 * Finds the only record that rows with none of the `optionalKeys` can mean, and
 * fills them in. Not when another row of the file already stands for it.
 */
function completeKeys(key: ResourceKey, entries: Entry[], stored: Row[], taken: Map<string, Entry>, meantBy: (row: Row) => string): Map<Entry, Row> {
  const { naturalKey: fields, optionalKeys } = RESOURCES[key];
  const completed = new Map<Entry, Row>();
  if (!optionalKeys) return completed;
  const isComplete = ({ input }: Entry) => optionalKeys.some((field) => field in input);
  const incomplete = entries.filter((entry) => !entry.stored && !isComplete(entry));
  if (!incomplete.length) return completed;
  const rest = fields.filter((field) => !optionalKeys.includes(field));
  const restOf = (row: Row) => fold(rest.map((field) => row[field] ?? "").join("\0"));
  const keyOf = inputKeyReader(key);
  const named = new Set<string>();
  for (const entry of entries) {
    const row = isComplete(entry) && keyOf(entry.input);
    if (row) named.add(meantBy(row));
  }
  const similar = groupBy(stored.filter((row) => !taken.has(String(row.id)) && !named.has(meantBy(row))), restOf);
  for (const entry of incomplete) {
    const { input, issues } = entry;
    const candidates = similar.get(restOf(input)) ?? [];
    if (candidates.length === 1) {
      for (const field of optionalKeys) input[field] = candidates[0][field];
      completed.set(entry, candidates[0]);
    }
    // One that has nothing there either is what the row says.
    else if (candidates.length && candidates.every((row) => optionalKeys.some((field) => row[field]))) issues._ = `${candidates.length} existing records have the same ${listOf(key, rest)}; add ${anyOf(key, optionalKeys)} of the one to change`;
  }
  return completed;
}

/**
 * Finds the stored record each row stands for: by id, then by natural key
 * without regard to letter case, or else by what the key means. Rows with an id
 * choose first, wherever they are in the file. Reports rows that stand for the
 * same record.
 */
function matchEntries(key: ResourceKey, entries: Entry[], stored: Row[], meaning: Meaning) {
  const fields = RESOURCES[key].naturalKey;
  const fieldList = listOf(key, fields);
  const issueField = fields.includes("name") ? "name" : "_";
  const storedById = new Map(stored.map((row) => [String(row.id), row]));
  const meantBy = (row: Row) => fold(naturalKey(key, meaning(row)));
  const [storedByKey, storedByMeaning] = [groupBy(stored, (row) => naturalKey(key, row)), groupBy(stored, meantBy)];
  const keyOf = inputKeyReader(key);
  const taken = new Map<string, Entry>();

  for (const entry of entries) {
    if (!entry.fileId) continue;
    const twin = taken.get(entry.fileId);
    if (twin) entry.issues.id = `Same id as row ${twin.row}`;
    else taken.set(entry.fileId, entry);
    entry.stored = storedById.get(entry.fileId);
    entry.id = entry.fileId;
  }
  const completed = completeKeys(key, entries, stored, taken, meantBy);
  /** The records a row without an id can stand for. The same words are not enough: the link of a connection leaves the environment empty as well, and can mean another one. */
  const candidatesFor = (entry: Entry, input: Row) => {
    const only = completed.get(entry);
    if (only) return [only];
    const same = storedByKey.get(naturalKey(key, input))?.filter((row) => meantBy(row) === meantBy(input));
    return same?.length ? same : (storedByMeaning.get(meantBy(input)) ?? []);
  };

  const keyed = new Map<Entry, Row>();
  const byMeaning = new Map<string, Entry>();
  for (const entry of entries) {
    if (entry.issues.id) continue;
    const input = keyOf({ ...entry.stored, ...entry.input });
    if (input) {
      const free = entry.stored ? [entry.stored] : candidatesFor(entry, input).filter((row) => !taken.has(String(row.id)));
      const row = { ...(free.length === 1 && free[0]), ...input };
      if (key === "applicationAsset") {
        if (free.length === 1) row.environment = entry.input.environment = keptEnvironment(entryOf(free[0]), entryOf(row), (link) => entryOf(meaning(link)).environment);
        // Only one entry can leave the environment empty. Next to another one it has to be named.
        if (storedByKey.get(naturalKey(key, { ...row, environment: null }))?.some((other) => other !== free[0])) row.environment = entry.input.environment = entryOf(meaning(row)).environment;
      }
      keyed.set(entry, row);
      const twin = byMeaning.get(meantBy(row));
      if (!twin) byMeaning.set(meantBy(row), entry);
      // Only ids can tell two such rows apart.
      else if (!entry.fileId || !twin.fileId) entry.issues[issueField] ??= `Same ${fieldList} as row ${twin.row}`;
      if (!entry.issues[issueField]) {
        if (free.length > 1) entry.issues[issueField] = `${free.length} existing records have the same ${fieldList}; add the id of the one to change`;
        else entry.stored = free[0];
      }
    }
    entry.id = entry.stored ? String(entry.stored.id) : (entry.fileId ?? crypto.randomUUID());
    taken.set(entry.id, entry);
  }

  const untouched = stored.filter((row) => !taken.has(String(row.id)));
  if (hasUniqueKey(key)) {
    const holders = new Map<string, Entry | null>(untouched.map((row) => [naturalKey(key, row), null]));
    const held = new Set(untouched.map((row) => naturalKey(key, meaning(row))));
    const firsts = new Map<string, { entry: Entry; arrives: boolean }>();
    for (const [entry, row] of keyed) {
      const exact = naturalKey(key, row);
      const holder = holders.get(exact);
      const meant = naturalKey(key, meaning(row));
      // Two records that already mean the same may stay; none is moved or added next to another one.
      const arrives = !entry.stored || naturalKey(key, meaning(entry.stored)) !== meant;
      if (holder) entry.issues[issueField] ??= `Same ${fieldList} as row ${holder.row}`;
      else if (holder === null || (arrives && held.has(meant))) entry.issues[issueField] ??= `Another record with the same ${fieldList} already exists`;
      else holders.set(exact, entry);
      // The same goes for two rows, but both of a snapshot come back.
      const first = firsts.get(meant);
      if (!first) firsts.set(meant, { entry, arrives });
      else if ((arrives || first.arrives) && (entry.stored || first.entry.stored)) entry.issues[issueField] ??= `Same ${fieldList} as row ${first.entry.row}`;
    }
  }
  return untouched;
}

/** Validates a row as a new record, or as a change of the stored one: columns missing in the file keep their value. */
function validateEntry(key: ResourceKey, entry: Entry, restoreTimes: boolean) {
  const { schema, table } = RESOURCES[key];
  const { input, stored, issues, raw } = entry;
  const parsed = stored ? parsePartial(schema, input) : schema.safeParse(input);
  if (!parsed.success) {
    for (const [field, message] of Object.entries(zodIssues(parsed.error))) {
      // An unknown name already explains why the id is missing.
      const label = REFERENCES[key]?.find((r) => r.field === field)?.label;
      if (label && !input[field]) issues[label] ??= "Required (name or id)";
      else issues[field] ??= message;
    }
    return;
  }
  const after: Row = { ...stored, ...(parsed.data as Row), id: entry.id };
  for (const [field, message] of Object.entries(crossRules[key](after))) issues[field] ??= message;
  if (restoreTimes) {
    for (const field of TIMES) {
      if (!(field in table) || !text(raw[field])) continue;
      const time = timeSchema.safeParse(raw[field]);
      if (time.success) after[field] = time.data;
      else issues[field] = "Must be a point in time such as 2026-01-31T12:00:00Z";
    }
  }
  entry.after = after;
}

/** Ids of the records that are their own ancestor. */
function findLoops(parentOf: Map<string, string | null>) {
  const loops = new Set<string>();
  const done = new Set<string>();
  for (const start of parentOf.keys()) {
    const path = new Set<string>();
    let id: string | null = start;
    while (id && !done.has(id) && !path.has(id)) {
      path.add(id);
      id = parentOf.get(id) ?? null;
    }
    // Everything on the path from the repeated id on is part of the loop.
    let inLoop = false;
    for (const member of path) {
      inLoop ||= member === id;
      if (inLoop) loops.add(member);
      done.add(member);
    }
  }
  return loops;
}

function reportLoops({ field, label }: Reference, entries: Entry[], untouched: Row[], names: Map<string, string>) {
  const rows: Row[] = [...untouched, ...entries.map((e) => e.after ?? { id: e.id })];
  const parentOf = new Map(rows.map((row) => [String(row.id), (row[field] as string | null) ?? null]));
  const loops = findLoops(parentOf);
  for (const { id, issues } of entries) {
    if (!loops.has(id) || issues[field]) continue;
    const path = [names.get(id)];
    let next = parentOf.get(id)!;
    for (; next !== id && path.length < 5; next = parentOf.get(next)!) path.push(names.get(next));
    if (next !== id) path.push("…");
    issues[label] ??= `Goes round in a circle: ${[...path, names.get(id)].join(" → ")}`;
  }
}

export function planImport(file: ImportFile, stored: Collections, options: { restoreTimes: boolean; found: FoundIn }): ImportPlan {
  const plan: ImportPlan = { collections: [], summary: {}, errors: [...file.errors], warnings: [...file.warnings] };
  const targets = new Map<ResourceKey, Target>();
  /** As they are after the import. */
  const assets = new Map<string, Asset>();

  for (const key of IMPORT_ORDER) {
    const { slug } = RESOURCES[key];
    const all = (file.collections[key] ?? []).map((raw, i) => readEntry(key, raw, file.rowNumbers?.[i] ?? i + 1));
    const entries = all.filter((entry) => !entry.issues._);
    for (const { raw, row, fileId } of entries) {
      if (!fileId && text(raw.id)) plan.warnings.push({ resource: slug, row, message: `id "${text(raw.id)}" is not a UUID and was ignored` });
    }
    const references = REFERENCES[key] ?? [];
    const resolve = (chosen: Reference[]) => {
      for (const entry of entries) {
        for (const reference of chosen) {
          const message = resolveReference(entry, reference, targets.get(reference.target)!);
          if (message) plan.warnings.push({ resource: slug, row: entry.row, message });
        }
      }
    };

    resolve(references.filter((r) => r.target !== key));
    const untouched = matchEntries(key, entries, stored[key] ?? [], meaningIn(key, assets, options.found));
    targets.set(key, new Target(key, untouched, entries));
    // Rows of the same collection may come in any order, so they are linked once all of them are known.
    const own = references.filter((r) => r.target === key);
    resolve(own);
    for (const entry of entries) validateEntry(key, entry, options.restoreTimes);
    if (key === "asset") for (const row of [...untouched, ...entries.flatMap(({ after }): Row[] => (after ? [after] : []))]) assets.set(String(row.id), row as Asset);
    for (const reference of own) reportLoops(reference, entries, untouched, targets.get(key)!.names);

    for (const { row, issues } of all) if (Object.keys(issues).length) plan.errors.push({ resource: slug, row, issues });
    if (!all.length) continue;
    const valid = entries.filter((entry) => !Object.keys(entry.issues).length);
    const creates = valid.filter((entry) => !entry.stored).map((entry) => entry.after!);
    const updates = valid.flatMap(({ stored: before, after }) => (before && after && changedFields(key, before, after).length ? [{ before, after }] : []));
    plan.collections.push({ key, creates, updates });
    plan.summary[key] = { created: creates.length, updated: updates.length, unchanged: valid.length - creates.length - updates.length };
  }
  if (file.errors.length) plan.errors.sort((a, b) => a.row - b.row); // both kinds are about one CSV file
  return plan;
}
