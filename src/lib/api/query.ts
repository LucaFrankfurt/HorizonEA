import { and, asc, desc, eq, getTableColumns, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { isISODate } from "../dates";
import { MAX_INT } from "../validation";
import { ApiError } from "./errors";
import { RESOURCES, type ResourceKey } from "./resources";

/**
 * Query parameters of the list endpoints. Every one is checked: a misspelt
 * filter that is ignored would answer with the full list, which looks valid.
 */
export type FieldKind = "text" | "enum" | "id" | "number" | "date" | "timestamp";

const KINDS: Record<string, FieldKind> = {
  PgText: "text",
  PgEnumColumn: "enum",
  PgUUID: "id",
  PgInteger: "number",
  PgDateString: "date",
  PgTimestamp: "timestamp",
};

const DAY_MS = 86_400_000;
/** PostgreSQL does not read the way JavaScript writes later years. */
const LAST_MOMENT = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
const wholeNumber = (min: number) =>
  z.string().trim().regex(/^\d+$/, "Must be a whole number").transform(Number).pipe(z.number().min(min, `Must be ≥ ${min}`).max(MAX_INT, `Must be ≤ ${MAX_INT}`));
const flag = z.string().trim().toLowerCase().pipe(z.enum(["true", "false"], "Must be true or false")).transform((value) => value === "true");

/**
 * A point in time as the span it stands for: a date is that whole day in UTC,
 * a time is one millisecond, because responses leave out the microseconds the
 * database stores. So `updatedAt[gt]` with the last value seen skips that record.
 */
const timestamp = z
  .string()
  .trim()
  .refine((value) => isISODate(value.slice(0, 10)) && (value.length === 10 || z.iso.datetime({ offset: true }).safeParse(value).success), {
    error: "Use YYYY-MM-DD or a time with its offset, e.g. 2027-06-30T12:00:00Z",
  })
  .transform((value) => ({ from: new Date(value), to: new Date(Math.min(Date.parse(value) + (value.length === 10 ? DAY_MS : 1), LAST_MOMENT)) }));

export const idParameter = z.string().trim().pipe(z.guid("Must be a valid id"));

/** How to read a filter on a column that only the server writes. */
const SERVER_SCHEMAS: Partial<Record<FieldKind, z.ZodType>> = { id: idParameter, number: wholeNumber(0), timestamp };

export interface Field {
  name: string;
  kind: FieldKind;
  column: PgColumn;
  schema: z.ZodType;
  /** Filled in by the server; not part of the input. */
  readOnly: boolean;
}

/** Every column of a collection, in the order of the responses. */
export function fieldsOf(key: ResourceKey): Field[] {
  const { table, schema } = RESOURCES[key];
  const input = schema.shape as Record<string, z.ZodType>;
  return Object.entries(getTableColumns(table) as Record<string, PgColumn>).map(([name, column]) => {
    const kind = KINDS[column.columnType];
    const readOnly = !Object.hasOwn(input, name);
    return { name, kind, column, schema: readOnly ? SERVER_SCHEMAS[kind]! : input[name], readOnly };
  });
}

export const COMPARISONS = ["gt", "gte", "lt", "lte"] as const;
type Comparison = (typeof COMPARISONS)[number];
const compare = { gt, gte, lt, lte };
export const isComparable = ({ kind }: Field) => kind === "number" || kind === "date" || kind === "timestamp";

/** Why a parameter is refused. */
class Refusal extends Error {}

function read<T>(schema: z.ZodType<T>, value: string): T {
  if (value.includes("\0")) throw new Refusal("Contains an invalid character");
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Refusal(parsed.error.issues[0].message);
  return parsed.data;
}

function single(values: string[]): string {
  if (values.length > 1) throw new Refusal("Use this parameter only once");
  return values[0];
}

/** A blank value would stand for "empty" or, for a list of choices, for its default. */
function readField(field: Field, value: string): unknown {
  if (!value.trim()) throw new Refusal(`Needs a value; use ${field.name}[empty]=true for records without one`);
  return read(field.schema, value);
}

function equalsAny(field: Field, values: unknown[]): SQL {
  if (field.kind !== "timestamp") return inArray(field.column, values);
  return or(...(values as z.infer<typeof timestamp>[]).map(({ from, to }) => and(gte(field.column, from), lt(field.column, to))))!;
}

function compares(field: Field, operator: Comparison, value: unknown): SQL {
  if (field.kind !== "timestamp") return compare[operator](field.column, value);
  const { from, to } = value as z.infer<typeof timestamp>;
  return { gt: gte(field.column, to), gte: gte(field.column, from), lt: lt(field.column, from), lte: lt(field.column, to) }[operator];
}

function isEmpty({ kind, column }: Field, empty: boolean): SQL {
  if (kind !== "text") return empty ? isNull(column) : isNotNull(column);
  return empty ? or(isNull(column), eq(column, ""))! : and(isNotNull(column), ne(column, ""))!;
}

function filter(field: Field, operator: string | undefined, values: string[]): SQL {
  if (operator === undefined) return equalsAny(field, values.map((value) => readField(field, value)));
  if (operator === "empty") return isEmpty(field, read(flag, single(values)));
  if (!(COMPARISONS as readonly string[]).includes(operator)) throw new Refusal(`Unknown operator; use ${COMPARISONS.join(", ")} or empty`);
  if (!isComparable(field)) throw new Refusal("Only dates and numbers can be compared");
  return compares(field, operator as Comparison, readField(field, single(values)));
}

/** `name,-eolDate`: descending with a minus. Records without a value come last in both directions. */
function sorting(fields: Map<string, Field>, values: string[]): SQL[] {
  return values.join(",").split(",").map((part) => {
    const descending = part.trim().startsWith("-");
    const name = part.trim().slice(descending ? 1 : 0);
    const field = fields.get(name);
    if (!field) throw new Refusal(`Cannot sort by "${name}"; use ${[...fields.keys()].join(", ")}, with a leading - for descending`);
    return sql`${descending ? desc(field.column) : asc(field.column)} nulls last`;
  });
}

/** Hands every parameter to `accept`, which refuses it by throwing. The error names all refused ones. */
function eachParameter(params: Iterable<[string, string]>, accept: (name: string, values: string[]) => void) {
  const given = new Map<string, string[]>();
  for (const [name, value] of params) {
    if (!given.has(name)) given.set(name, []);
    given.get(name)!.push(value);
  }
  const issues: [string, string][] = [];
  for (const [name, values] of given) {
    try {
      accept(name, values);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      issues.push([name, error.message]);
    }
  }
  if (issues.length) throw new ApiError(400, `Invalid query parameters: ${issues.map(([name]) => name).join(", ")}`, Object.fromEntries(issues));
}

/** Query parameters of any other endpoint. All are optional; unknown ones are refused as well. */
export function parseParameters<S extends Record<string, z.ZodType>>(params: Iterable<[string, string]>, schemas: S): { [K in keyof S]?: z.infer<S[K]> } {
  const query: { [K in keyof S]?: z.infer<S[K]> } = {};
  eachParameter(params, (name, values) => {
    if (!Object.hasOwn(schemas, name)) throw new Refusal(`Unknown parameter; use ${Object.keys(schemas).join(", ")}`);
    query[name as keyof S] = read(schemas[name], single(values)) as z.infer<S[keyof S]>;
  });
  return query;
}

export interface ListQuery {
  where?: SQL;
  orderBy: (SQL | PgColumn)[];
  limit?: number;
  offset: number;
}

/**
 * - `field=value` equals; repeat it for alternatives. Values may be spelled as loosely as in a record.
 * - `field[gt|gte|lt|lte]=value` compares dates and numbers, `field[empty]=true|false` asks for a missing value.
 * - `q` searches the name; `sort`, `limit` and `offset` page through the result.
 */
export function parseListQuery(key: ResourceKey, params: Iterable<[string, string]>): ListQuery {
  const fields = new Map(fieldsOf(key).map((field) => [field.name, field]));
  const nameColumn = fields.get("name")?.column;
  const filters: SQL[] = [];
  const query: ListQuery = { orderBy: RESOURCES[key].orderBy, offset: 0 };
  eachParameter(params, (name, values) => {
    const [, fieldName, operator] = /^(\w+)(?:\[(\w*)\])?$/.exec(name) ?? [];
    const field = fields.get(fieldName);
    if (field) filters.push(filter(field, operator, values));
    else if (name === "limit") query.limit = read(wholeNumber(1), single(values));
    else if (name === "offset") query.offset = read(wholeNumber(0), single(values));
    else if (name === "sort") query.orderBy = sorting(fields, values);
    else if (name === "q" && nameColumn) filters.push(ilike(nameColumn, `%${read(z.string().trim(), single(values)).replace(/[\\%_]/g, "\\$&")}%`));
    else throw new Refusal(`Unknown parameter; use ${nameColumn ? "q, " : ""}sort, limit, offset or a field: ${[...fields.keys()].join(", ")}`);
  });
  // The id decides between equal rows, so that paging returns every row exactly once.
  return { ...query, where: and(...filters), orderBy: [...query.orderBy, fields.get("id")!.column] };
}
