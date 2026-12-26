import { and, eq, ilike, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { emitDataChange } from "../events";
import { crossRules, parsePartial, zodIssues, type Issues } from "../validation";
import { RESOURCES, type ResourceDef, type ResourceKey } from "./resources";

/**
 * Validated record access shared by the REST API and the MCP server, so both
 * apply the same rules. No HTTP types in here: failures are `ApiError`s that
 * each interface renders in its own format.
 */
export type Row = Record<string, unknown>;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public issues?: Issues,
  ) {
    super(message);
  }
}

/** Maps PostgreSQL constraint errors (also wrapped by drizzle) to API errors. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const e = error as { code?: string; detail?: string; constraint?: string; cause?: { code?: string; detail?: string; constraint?: string } };
  const code = e?.code ?? e?.cause?.code;
  const detail = e?.detail ?? e?.cause?.detail;
  switch (code) {
    case "23505":
      return new ApiError(409, `A record with the same unique key already exists${detail ? ` (${detail})` : ""}`);
    case "23503":
      return new ApiError(422, `Referenced record does not exist or is still in use${detail ? ` (${detail})` : ""}`);
    case "23514":
      return new ApiError(422, "The record violates a data integrity rule");
    case "22P02": // invalid text representation
    case "22003": // number out of range
    case "22007": // invalid date format
    case "22008": // date out of range
      return new ApiError(400, "Invalid identifier or value format");
  }
  console.error(error);
  return new ApiError(500, "Unexpected server error");
}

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

/** Lists a collection with optional equality filters; `q` searches the name. */
export async function listRecords(db: Database, key: ResourceKey, params: Iterable<[string, string]> = []): Promise<Row[]> {
  const resource = RESOURCES[key];
  const columns = resource.table as unknown as Record<string, unknown>;
  const filters: SQL[] = [];
  for (const [param, value] of params) {
    if (param === "q" && "name" in columns) {
      filters.push(ilike(resource.table.name, `%${value}%`));
    } else if (param in resource.schema.shape && param in columns) {
      filters.push(eq(resource.table[param], value));
    }
  }
  return db
    .select()
    .from(resource.table)
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(...resource.orderBy);
}

export async function getRecord(db: Database, key: ResourceKey, id: string): Promise<Row> {
  const resource = RESOURCES[key];
  if (!idSchema.safeParse(id).success) throw new ApiError(404, "Not found");
  const [row] = await db.select().from(resource.table).where(eq(resource.table.id, id));
  if (!row) throw new ApiError(404, `${resource.label}: record not found`);
  return row as Row;
}

export async function createRecord(db: Database, key: ResourceKey, input: Row): Promise<Row> {
  const resource = RESOURCES[key];
  const data = validateRecord(resource, input);
  const [row] = (await db.insert(resource.table).values(data).returning()) as Row[];
  emitDataChange([{ key, id: String(row.id), after: row }]);
  return row;
}

/** Partial update: fields that are not in `input` keep their value. */
export async function updateRecord(db: Database, key: ResourceKey, id: string, input: Row): Promise<Row> {
  const resource = RESOURCES[key];
  const before = await getRecord(db, key, id);
  const fields = { ...input };
  delete fields.id;
  const data = validateRecord(resource, fields, before);
  if (Object.keys(data).length === 0) return before;
  const [row] = (await db.update(resource.table).set(data).where(eq(resource.table.id, id)).returning()) as Row[];
  if (!row) throw new ApiError(404, `${resource.label}: record not found`);
  emitDataChange([{ key, id, before, after: row }]);
  return row;
}

export async function deleteRecord(db: Database, key: ResourceKey, id: string): Promise<Row> {
  const resource = RESOURCES[key];
  if (!idSchema.safeParse(id).success) throw new ApiError(404, "Not found");
  const [row] = (await db.delete(resource.table).where(eq(resource.table.id, id)).returning()) as Row[];
  if (!row) throw new ApiError(404, `${resource.label}: record not found`);
  emitDataChange([{ key, id, before: row }]);
  return row;
}
