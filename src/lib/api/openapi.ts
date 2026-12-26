import { z } from "zod";
import packageJson from "../../../package.json";
import { SESSION_COOKIE } from "../auth/cookies";
import { ROLES, type Role } from "../domain";
import { nounOf } from "../mcp/lookup";
import { FIELD_DESCRIPTIONS } from "../mcp/schemas";
import { COMPARISONS, fieldsOf, isComparable, type Field } from "./query";
import { REFERENCES, RESOURCES, type ResourceKey } from "./resources";

/**
 * OpenAPI 3.1 description of the REST API. The collections are derived from
 * RESOURCES and the validation schemas; every other route has one entry in
 * ENDPOINTS. `tests/openapi.test.ts` fails when a route or method has none.
 */
export type JsonSchema = Record<string, unknown>;
/** Media type → schema. */
type Content = Record<string, JsonSchema>;
export type Method = "get" | "post" | "put" | "patch" | "delete";

export interface Endpoint {
  tag: string;
  summary: string;
  description?: string;
  /** Lowest role that may call it; null when it needs no login. */
  role: Role | null;
  /** Schemas of the `{names}` in the path; text by default. */
  path?: Record<string, JsonSchema>;
  /** Optional query parameters: name → schema, with a description in it. */
  query?: Record<string, JsonSchema>;
  /** Parameters that need more than that, as OpenAPI objects. */
  parameters?: JsonSchema[];
  body?: Content;
  /** Status of a success, 200 by default. */
  status?: number;
  /** Body of a success; left out when there is none. */
  returns?: Content;
  headers?: Record<string, JsonSchema>;
  /** Statuses from ERRORS it can answer with, besides the ones every endpoint has. */
  errors?: (keyof typeof ERRORS)[];
}

export const asJson = (schema: JsonSchema): Content => ({ "application/json": schema });
export const ref = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });
export const listOf = (items: JsonSchema): JsonSchema => ({ type: "array", items });
export const text = (description: string, more: JsonSchema = {}): JsonSchema => ({ type: "string", description, ...more });
/** An object that always has all of the given properties. */
export const object = (properties: Record<string, JsonSchema>, description?: string): JsonSchema => ({
  type: "object",
  ...(description ? { description } : {}),
  properties,
  required: Object.keys(properties),
});

/** Ways to sign in. Every endpoint with a role accepts all of them. */
const SECURITY_SCHEMES: Record<string, JsonSchema> = {
  token: { type: "http", scheme: "bearer", description: "API token from Settings → API tokens. For scripts and other systems." },
  session: { type: "apiKey", in: "cookie", name: SESSION_COOKIE, description: "Set by signing in to the app." },
  basic: { type: "http", scheme: "basic", description: "The shared login, where one is set (BASIC_AUTH_PASSWORD)." },
};

const ERRORS = {
  400: "A query parameter or the body cannot be read; `issues` names the parameter",
  401: "Not signed in",
  403: "The role is not sufficient, or the instance does not allow it",
  404: "Not found",
  409: "A record with the same unique key exists",
  412: "The record has changed since the revision in `If-Match`; `current` holds the stored one",
  413: "The body is too large",
  415: "The content type is not supported",
  422: "Validation failed; `issues` names the fields",
  429: "Too many failed attempts; `Retry-After` says when to try again",
  503: "The database cannot be used",
};

const COLLECTION = { type: "string", enum: Object.values(RESOURCES).map((r) => r.slug) };
const ROLE = { type: "string", enum: [...ROLES], default: "viewer" };
const ACCOUNT = { email: text("E-mail address", { format: "email" }), name: text("Name"), role: ROLE, password: { type: "string", minLength: 8 } };
const WEBHOOK: JsonSchema = {
  type: "object",
  properties: {
    name: text("Name"),
    url: text("Receiver, https or http", { format: "uri" }),
    events: { ...listOf({ type: "string", enum: ["record.changed", "eol.digest"] }), description: "Empty = every event" },
    active: { type: "boolean", default: true },
  },
};
const uuid = { type: "string", format: "uuid" };

/** Every route besides the collections, keyed by its path. */
export const ENDPOINTS: Record<string, Partial<Record<Method, Endpoint>>> = {
  "/api/dashboard": {
    get: {
      tag: "Analysis",
      summary: "KPIs, end-of-life dates, risks and distributions",
      role: "viewer",
      returns: asJson({ type: "object", description: "The figures of the dashboard page" }),
    },
  },
  "/api/search": {
    get: {
      tag: "Analysis",
      summary: "Find records of every type by text",
      description: "All words have to occur in the record. A few hits per type, matches in the name first.",
      role: "viewer",
      query: { q: text("Words to look for, at most 200 characters") },
      returns: asJson(object({ hits: listOf(object({ type: text("e.g. Applications"), id: { type: "string", format: "uuid" }, name: text("Name"), detail: text("What distinguishes it"), href: text("Page of the record") })) })),
    },
  },
  "/api/views": {
    get: {
      tag: "Saved views",
      summary: "Saved views",
      role: "viewer",
      query: { path: text("Only those of this page, e.g. /applications") },
      returns: asJson(listOf({ type: "object" })),
    },
    post: {
      tag: "Saved views",
      summary: "Save a view",
      description: "Replaces the view of the same name on the page.",
      role: "editor",
      body: asJson(object({ name: text("Name"), path: text("Page, e.g. /applications"), query: text('Query string without "?"') })),
      status: 201,
      returns: asJson({ type: "object" }),
      errors: [415, 422],
    },
  },
  "/api/views/{id}": {
    delete: { tag: "Saved views", summary: "Delete a saved view", role: "editor", status: 204, errors: [404] },
  },
  "/api/technologies/eol-lookup": {
    post: {
      tag: "Analysis",
      summary: "Compare lifecycle dates with endoflife.date",
      description: "Returns a proposal per technology. Stores nothing. EOL_LOOKUP=false switches it off (403); 502 when the service cannot be reached.",
      role: "editor",
      body: asJson({ type: "object", properties: { ids: listOf({ type: "string", format: "uuid" }) }, additionalProperties: false }),
      returns: asJson(object({ proposals: listOf({ type: "object" }) })),
      errors: [415, 422],
    },
    patch: {
      tag: "Analysis",
      summary: "Store accepted lifecycle dates",
      description: "All of them or, when a technology was changed in the meantime (412), none.",
      role: "editor",
      body: asJson(object({ accept: listOf({ type: "object", description: "id, revision, product, cycle, releaseDate, eolDate and extendedSupportEndDate of a proposal" }) })),
      returns: asJson(object({ updated: { type: "integer" } })),
      errors: [412, 415, 422],
    },
  },
  "/api/jobs/eol-digest": {
    get: {
      tag: "Analysis",
      summary: "What the next end-of-life digest would report",
      role: "viewer",
      returns: asJson({ type: "object" }),
    },
    post: {
      tag: "Analysis",
      summary: "Send the end-of-life digest to the webhooks now",
      description: "Reports what is new since the last digest. It also runs by itself every hour.",
      role: "editor",
      returns: asJson({ type: "object" }),
    },
  },
  "/api/initiatives/{id}/complete": {
    get: {
      tag: "Analysis",
      summary: "What completing an initiative would change in the landscape",
      role: "viewer",
      returns: asJson(object({ revision: { type: "integer" }, steps: listOf({ type: "object" }) })),
      errors: [404],
    },
    post: {
      tag: "Analysis",
      summary: "Complete an initiative and apply the accepted changes",
      description: "All or nothing. 409 when the landscape has changed since the preview.",
      role: "editor",
      body: asJson(object({ accept: listOf(text("Id of a step from the preview")) })),
      returns: asJson({ type: "object" }),
      errors: [404, 409, 412, 415, 422],
    },
  },
  "/api/impact": {
    get: {
      tag: "Analysis",
      summary: "What is affected when something goes away",
      description:
        "Follows the dependencies from one application, asset or technology over any number of steps. Give exactly one of the three ids. The nearest applications come first, then the most critical ones.",
      role: "viewer",
      query: {
        applicationId: { ...uuid, description: "Start at this application" },
        assetId: { ...uuid, description: "Start at this IT asset" },
        technologyId: { ...uuid, description: "Start at this technology" },
        state: text("Landscape to analyse. By default As-Is, or To-Be for an application that exists only there", { enum: ["As-Is", "To-Be"] }),
      },
      returns: asJson(ref("Impact")),
      errors: [404],
    },
  },
  "/api/export": {
    get: {
      tag: "Import and export",
      summary: "Snapshot of all collections",
      role: "viewer",
      returns: asJson(ref("Snapshot")),
    },
  },
  "/api/export/{resource}": {
    get: {
      tag: "Import and export",
      summary: "One collection with readable reference columns",
      role: "viewer",
      path: { resource: { ...COLLECTION, description: "Collection" } },
      query: { format: { type: "string", enum: ["csv", "json"], default: "csv" } },
      returns: { "text/csv": { type: "string" }, ...asJson(listOf({ type: "object" })) },
      errors: [404],
    },
  },
  "/api/import": {
    post: {
      tag: "Import and export",
      summary: "Import a snapshot or a CSV file",
      description: "All or nothing: when a row is invalid, nothing is written and the report of the 422 answer lists every problem. `mode=replace` deletes all data first and needs the role admin, the switch ALLOW_REPLACE_IMPORT and confirmDelete.",
      role: "editor",
      query: {
        mode: { type: "string", enum: ["merge", "replace"], default: "merge", description: "For a JSON body; a form has its own field" },
        dryRun: { type: "boolean", default: false, description: "For a JSON body; a form has its own field" },
        confirmDelete: { type: "integer", description: "With mode=replace: number of records that are deleted, as named by the 409 answer without it" },
      },
      body: {
        ...asJson(ref("Snapshot")),
        "multipart/form-data": {
          type: "object",
          properties: {
            file: { type: "string", format: "binary", description: "Snapshot (.json) or one collection (.csv)" },
            resource: { ...COLLECTION, description: "Collection in the CSV file" },
            mode: { type: "string", enum: ["merge", "replace"], default: "merge" },
            dryRun: { type: "boolean", default: false },
            confirmDelete: { type: "integer" },
          },
          required: ["file"],
        },
      },
      returns: asJson({ type: "object", description: "Report with the number of created and updated records of each collection" }),
      errors: [409, 413, 415, 422],
    },
  },
  "/api/audit": {
    get: {
      tag: "Change history",
      summary: "Who changed what, newest first",
      role: "viewer",
      query: {
        collection: COLLECTION,
        record: text("Id of a record; without a collection its links and other parts are included", { format: "uuid" }),
        change: text("Everything one operation did", { format: "uuid" }),
        person: text("Name of the person, token or system"),
        action: text("create, update, delete, restore, import, clear or seed"),
        q: text("Part of the record name"),
        from: text("Date or time"),
        to: text("Date (inclusive) or time"),
        cascaded: { type: "boolean", description: "false leaves out what happened as a consequence, e.g. links deleted with an application" },
        cursor: { type: "integer", description: "`nextCursor` of the previous page" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
      returns: asJson({ type: "object" }),
    },
  },
  "/api/audit/{id}/restore": {
    post: {
      tag: "Change history",
      summary: "Bring back a deleted record",
      description: "Restores the record under its old id with everything that was deleted along with it. The answer names what had to be left out.",
      role: "editor",
      path: { id: { type: "integer", description: "Id of the entry that records the deletion" } },
      returns: asJson({ type: "object" }),
      errors: [404, 409, 422],
    },
  },
  "/api/webhooks": {
    get: { tag: "Webhooks", summary: "Webhooks and their latest outcome", role: "admin", returns: asJson(listOf({ type: "object" })) },
    post: {
      tag: "Webhooks",
      summary: "Add a webhook",
      description: "The answer is the only one that contains the secret for the signature.",
      role: "admin",
      body: asJson(WEBHOOK),
      status: 201,
      returns: asJson({ type: "object" }),
      errors: [415, 422],
    },
  },
  "/api/webhooks/{id}": {
    patch: { tag: "Webhooks", summary: "Change or pause a webhook", role: "admin", body: asJson(WEBHOOK), returns: asJson({ type: "object" }), errors: [404, 415, 422] },
    delete: { tag: "Webhooks", summary: "Delete a webhook", role: "admin", status: 204, errors: [404] },
  },
  "/api/webhooks/{id}/deliveries": {
    get: { tag: "Webhooks", summary: "The 50 latest deliveries with their errors", role: "admin", returns: asJson(listOf({ type: "object" })), errors: [404] },
  },
  "/api/webhooks/{id}/secret": {
    post: { tag: "Webhooks", summary: "Replace the secret", description: "Shows the new one once.", role: "admin", returns: asJson({ type: "object" }), errors: [404] },
  },
  "/api/webhooks/{id}/test": {
    post: { tag: "Webhooks", summary: "Send a test event now", role: "admin", returns: asJson({ type: "object" }), errors: [404] },
  },
  "/api/users": {
    get: { tag: "Administration", summary: "Accounts", role: "admin", returns: asJson(listOf({ type: "object" })) },
    post: {
      tag: "Administration",
      summary: "Add an account",
      description: "Without a password the person signs in through the identity provider, with the same e-mail address.",
      role: "admin",
      body: asJson({ type: "object", properties: ACCOUNT, required: ["email", "name"] }),
      status: 201,
      returns: asJson({ type: "object" }),
      errors: [409, 415, 422],
    },
  },
  "/api/users/{id}": {
    patch: {
      tag: "Administration",
      summary: "Change, deactivate or reactivate an account",
      role: "admin",
      body: asJson({ type: "object", properties: { ...ACCOUNT, active: { type: "boolean" } } }),
      returns: asJson({ type: "object" }),
      errors: [404, 409, 415, 422],
    },
    delete: { tag: "Administration", summary: "Delete an account", role: "admin", status: 204, errors: [404, 409] },
  },
  "/api/tokens": {
    get: { tag: "Administration", summary: "API tokens, without their values", role: "admin", returns: asJson(listOf({ type: "object" })) },
    post: {
      tag: "Administration",
      summary: "Create an API token",
      description: "The answer is the only one that contains the token.",
      role: "admin",
      body: asJson({ type: "object", properties: { name: text("Name"), role: ROLE, expiresOn: { type: ["string", "null"], format: "date", description: "Last day on which it works" } }, required: ["name"] }),
      status: 201,
      returns: asJson({ type: "object" }),
      errors: [415, 422],
    },
  },
  "/api/tokens/{id}": {
    delete: { tag: "Administration", summary: "Revoke an API token", role: "admin", status: 204, errors: [404] },
  },
  "/api/auth/login": {
    post: {
      tag: "Sign-in",
      summary: "Sign in with e-mail address and password",
      description: "Starts a session and sets its cookie. Scripts should use an API token instead.",
      role: null,
      body: asJson(object({ email: text("E-mail address"), password: text("Password") })),
      returns: asJson({ type: "object" }),
      errors: [400, 401, 404, 415, 429],
    },
  },
  "/api/auth/logout": { post: { tag: "Sign-in", summary: "End the session", role: null, returns: asJson({ type: "object" }) } },
  "/api/auth/oidc": {
    get: { tag: "Sign-in", summary: "Go to the identity provider", role: null, query: { next: text("Page to open afterwards") }, status: 303 },
  },
  "/api/auth/oidc/callback": {
    get: { tag: "Sign-in", summary: "Return address for the identity provider", role: null, status: 303 },
  },
  "/api/demo-data": {
    post: {
      tag: "Administration",
      summary: "Replace all data with the demo landscape, or delete it",
      role: "admin",
      query: { empty: text("Any value, e.g. 1: delete everything and load nothing") },
      returns: asJson({ type: "object" }),
    },
  },
  "/api/health": {
    get: {
      tag: "Administration",
      summary: "State of the server and its database",
      role: null,
      query: { ready: text("When present, the answer is 503 unless the database can be used") },
      returns: asJson(object({ status: { type: "string", enum: ["ok", "degraded"] }, database: { type: "object" } })),
      errors: [503],
    },
  },
  "/api/openapi.json": {
    get: { tag: "Administration", summary: "This document", role: "viewer", returns: asJson({ type: "object" }) },
  },
  "/api/mcp": {
    post: {
      tag: "MCP",
      summary: "Model Context Protocol endpoint for AI assistants",
      description: "JSON-RPC over Streamable HTTP. It has its own tokens and access rules; use an MCP client.",
      role: "viewer",
      body: asJson({ type: "object" }),
      returns: { ...asJson({ type: "object" }), "text/event-stream": { type: "string" } },
    },
    get: { tag: "MCP", summary: "Not supported: always answers 405", role: "viewer", status: 405 },
    delete: { tag: "MCP", summary: "Not supported: always answers 405", role: "viewer", status: 405 },
  },
};

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------
const pascal = (words: string) => words.split(/[^A-Za-z0-9]+/).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
const schemaName = (key: ResourceKey) => pascal(key);
const withArticle = (noun: string) => `${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun}`;

const READ_ONLY: Record<string, string> = {
  id: "Id of the record",
  revision: "Counts the versions of the record; its `ETag`",
  createdAt: "When the record was created",
  updatedAt: "When the record was last changed",
  eolCheckedAt: "When endoflife.date last answered for this technology",
};

/** The value itself, without null and default. */
function valueSchema(field: Field, input: Record<string, JsonSchema>): JsonSchema {
  if (field.kind === "timestamp") return { type: "string", format: "date-time" };
  if (field.kind === "id") return uuid;
  if (field.readOnly) return { type: "integer", minimum: 0 };
  const declared = input[field.name] as { anyOf?: JsonSchema[] };
  const schema: JsonSchema = { ...(declared.anyOf?.find((option) => option.type !== "null") ?? declared) };
  delete schema.default;
  return field.kind === "date" ? { ...schema, format: "date" } : schema;
}

interface Property {
  field: Field;
  value: JsonSchema;
  nullable: boolean;
  default?: unknown;
  description?: string;
}

function propertiesOf(key: ResourceKey): Property[] {
  const input = z.toJSONSchema(RESOURCES[key].schema, { io: "output" }).properties as Record<string, JsonSchema>;
  return fieldsOf(key).map((field) => {
    const reference = REFERENCES[key]?.find((r) => r.field === field.name);
    const description = field.readOnly ? READ_ONLY[field.name] : FIELD_DESCRIPTIONS[key][reference?.label ?? field.name];
    return {
      field,
      value: valueSchema(field, input),
      nullable: !field.column.notNull,
      default: input[field.name]?.default,
      description: reference ? `${description} (id)` : description,
    };
  });
}

const describe = ({ value, nullable, description }: Property, more: JsonSchema = {}): JsonSchema => ({
  ...(nullable ? { anyOf: [value, { type: "null" }] } : value),
  ...(description ? { description } : {}),
  ...more,
});

/** The record as stored, as it is created and as it is changed. Only the first two have required fields. */
function recordSchemas(key: ResourceKey): Record<string, JsonSchema> {
  const all = propertiesOf(key);
  const input = all.filter(({ field }) => !field.readOnly);
  const required = input.filter((p) => !p.nullable && p.default === undefined).map((p) => p.field.name);
  const noun = nounOf(key);
  return {
    [schemaName(key)]: object(Object.fromEntries(all.map((p) => [p.field.name, describe(p, p.field.readOnly ? { readOnly: true } : {})])), `Stored ${noun}`),
    [`${schemaName(key)}Input`]: {
      type: "object",
      description: `New ${noun}`,
      properties: Object.fromEntries(input.map((p) => [p.field.name, describe(p, p.default === undefined ? {} : { default: p.default })])),
      required,
    },
    [`${schemaName(key)}Update`]: {
      type: "object",
      description: `Changes to ${withArticle(noun)}; fields that are not sent keep their value`,
      properties: Object.fromEntries(input.map((p) => [p.field.name, describe(p)])),
    },
  };
}

const COMPARISON_TEXT = { gt: "after or above", gte: "from", lt: "before or below", lte: "up to and including" };

function filterParameters(key: ResourceKey): Record<string, JsonSchema> {
  const query: Record<string, JsonSchema> = {};
  for (const { field, value, nullable, default: fallback } of propertiesOf(key)) {
    const { name, kind } = field;
    const schema = kind === "timestamp" ? { anyOf: [{ type: "string", format: "date" }, value] } : value;
    query[name] = { ...listOf(schema), description: `Only this ${name}; repeat it for alternatives` };
    if (isComparable(field)) for (const comparison of COMPARISONS) query[`${name}[${comparison}]`] = { ...schema, description: `${name} ${COMPARISON_TEXT[comparison]} this value` };
    if (nullable || fallback === "") query[`${name}[empty]`] = { type: "boolean", description: `true = only records without ${name}, false = only records with it` };
  }
  return query;
}

const TOTAL = { description: "Number of matching records on all pages", schema: { type: "integer" } };
const ETAG = { description: "Revision of the record, for `If-Match`", schema: { type: "string" } };
const IF_MATCH = { name: "If-Match", in: "header", schema: { type: "string" }, description: 'Change the record only if it still has this revision, e.g. "3"' };

function collectionEndpoints(key: ResourceKey): typeof ENDPOINTS {
  const { slug, label } = RESOURCES[key];
  const names = fieldsOf(key).map((field) => field.name);
  const shared = { tag: label };
  const one = withArticle(nounOf(key));
  const record = asJson(ref(schemaName(key)));
  const item = { ...shared, path: { id: uuid } };
  const update: Endpoint = {
    ...item,
    summary: `Update ${one}`,
    description: "Fields that are not sent keep their value; null clears an optional field.",
    role: "editor",
    parameters: [IF_MATCH],
    body: asJson(ref(`${schemaName(key)}Update`)),
    returns: record,
    headers: { ETag: ETAG },
    errors: [404, 409, 412, 415, 422],
  };
  return {
    [`/api/${slug}`]: {
      get: {
        ...shared,
        summary: `List ${slug.replaceAll("-", " ")}`,
        description: "All matching records, or one page of them with `limit`.",
        role: "viewer",
        query: {
          ...(names.includes("name") ? { q: text("Text that the name contains, in any case") } : {}),
          limit: { type: "integer", minimum: 1, description: "Largest number of records to return; all by default" },
          offset: { type: "integer", minimum: 0, default: 0, description: "Number of records to skip" },
          ...filterParameters(key),
        },
        parameters: [
          {
            name: "sort",
            in: "query",
            description: "Fields to sort by, separated by commas; a leading - sorts descending. Records without a value come last.",
            schema: listOf({ type: "string", enum: names.flatMap((name) => [name, `-${name}`]) }),
            explode: false,
          },
        ],
        returns: asJson(listOf(ref(schemaName(key)))),
        headers: { "X-Total-Count": TOTAL, Link: { description: "With `limit`: the first, previous and next page (RFC 8288), as relative URLs", schema: { type: "string" } } },
      },
      post: {
        ...shared,
        summary: `Create ${one}`,
        role: "editor",
        body: asJson(ref(`${schemaName(key)}Input`)),
        status: 201,
        returns: record,
        headers: { ETag: ETAG },
        errors: [409, 415, 422],
      },
    },
    [`/api/${slug}/{id}`]: {
      get: { ...item, summary: `Get ${one}`, role: "viewer", returns: record, headers: { ETag: ETAG }, errors: [404] },
      patch: update,
      put: { ...update, summary: `Update ${one} (same as PATCH)` },
      delete: { ...item, summary: `Delete ${one}`, description: "Also deletes the records that cannot exist without it.", role: "editor", parameters: [IF_MATCH], status: 204, errors: [404, 412] },
    },
  };
}

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------
const named = (enumeration: readonly string[]) => ({ type: "string", enum: enumeration });
const thing = (types: string[]) => object({ type: named(types), id: uuid, name: { type: "string" } });

const SCHEMAS: Record<string, JsonSchema> = {
  Error: {
    type: "object",
    properties: {
      error: { type: "string" },
      issues: { type: "object", additionalProperties: { type: "string" }, description: "Problem of each field or parameter" },
      current: { type: "object", description: "With status 412: the stored record" },
    },
    required: ["error"],
  },
  Snapshot: {
    type: "object",
    properties: {
      format: { type: "string", const: "horizon-ea" },
      version: { type: "integer" },
      exportedAt: { type: "string", format: "date-time" },
      data: { type: "object", properties: Object.fromEntries(Object.values(RESOURCES).map((r) => [r.slug, listOf({ type: "object" })])) },
    },
    required: ["data"],
  },
  Impact: object({
    start: thing(["application", "asset", "technology"]),
    state: named(["As-Is", "To-Be"]),
    inState: { type: "boolean", description: "false when the application does not exist in this landscape, so nothing depends on it" },
    total: { type: "integer" },
    affected: listOf(
      object({
        id: uuid,
        name: { type: "string" },
        businessDomain: { type: "string" },
        criticality: { type: "string" },
        lifecycleStatus: { type: "string" },
        owner: { type: ["string", "null"] },
        distance: { type: "integer", minimum: 1, description: "Number of steps on the path" },
        certain: { type: "boolean", description: "false when a step on the path only may be a dependency" },
        path: listOf(
          object({
            via: { ...named(["interface", "usage", "platform", "hosting"]), description: "An interface, the use of a technology, an asset that runs on a technology, or an application that runs on an asset" },
            id: { ...uuid, description: "Id of the interface, link or asset" },
            name: { type: ["string", "null"] },
            integrationPattern: { type: ["string", "null"], description: "For an interface" },
            certain: { type: "boolean" },
            to: { ...thing(["application", "asset"]), description: "What this step reaches" },
          }),
        ),
      }),
    ),
  }),
};

function toOperation(method: Method, path: string, endpoint: Endpoint): JsonSchema {
  const { tag, summary, description, role, body, returns, headers, status = 200 } = endpoint;
  const inPath = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
  const errors = [
    ...(endpoint.query || body ? [400 as const] : []),
    ...(role ? [401 as const] : []),
    ...(role && role !== "viewer" ? [403 as const] : []),
    ...(endpoint.errors ?? []),
  ].sort();
  const parameters = [
    ...inPath.map((name) => ({ name, in: "path", required: true, schema: endpoint.path?.[name] ?? { type: "string" } })),
    ...Object.entries(endpoint.query ?? {}).map(([name, { description, ...schema }]) => ({ name, in: "query", ...(description ? { description } : {}), schema })),
    ...(endpoint.parameters ?? []),
  ];
  const content = (types: Content) => ({ content: Object.fromEntries(Object.entries(types).map(([type, schema]) => [type, { schema }])) });
  return {
    operationId: method + pascal(path.replace(/^\/api/, "").replace(/\{(\w+)\}/g, "by-$1")),
    tags: [tag],
    summary,
    ...(description ? { description } : {}),
    // For schemes without scopes, OpenAPI 3.1 lists the roles that are needed here.
    security: role ? Object.keys(SECURITY_SCHEMES).map((scheme) => ({ [scheme]: [role] })) : [],
    ...(parameters.length ? { parameters } : {}),
    ...(body ? { requestBody: { required: true, ...content(body) } } : {}),
    responses: {
      [status]: { description: status < 400 ? "Success" : summary, ...(headers ? { headers } : {}), ...(returns ? content(returns) : {}) },
      ...Object.fromEntries(errors.map((code) => [code, { $ref: `#/components/responses/${code}` }])),
      default: { $ref: "#/components/responses/default" },
    },
  };
}

const errorResponse = (description: string) => ({ description, content: { "application/json": { schema: ref("Error") } } });

function build() {
  const keys = Object.keys(RESOURCES) as ResourceKey[];
  const endpoints: typeof ENDPOINTS = Object.assign({}, ...keys.map(collectionEndpoints), ENDPOINTS);
  const operations = Object.entries(endpoints).map(
    ([path, methods]) => [path, Object.fromEntries(Object.entries(methods).map(([method, endpoint]) => [method, toOperation(method as Method, path, endpoint)]))] as const,
  );
  return {
    openapi: "3.1.0",
    info: {
      title: "HorizonEA",
      version: packageJson.version,
      description:
        "Applications, technologies, IT assets, interfaces and transformation initiatives. Values are accepted in loose spelling (`tier1`, `31.12.2027`) and always returned as documented here.",
    },
    servers: [{ url: "/" }],
    tags: [...new Set(Object.values(endpoints).flatMap((methods) => Object.values(methods).map((endpoint) => endpoint.tag)))].map((name) => ({ name })),
    paths: Object.fromEntries(operations),
    components: {
      securitySchemes: SECURITY_SCHEMES,
      schemas: { ...Object.assign({}, ...keys.map(recordSchemas)), ...SCHEMAS },
      responses: {
        ...Object.fromEntries(Object.entries(ERRORS).map(([code, description]) => [code, errorResponse(description)])),
        default: errorResponse("Unexpected error"),
      },
    },
  };
}

let document: ReturnType<typeof build> | undefined;
/** The description is the same for the life of the process. */
export const openApiDocument = () => (document ??= build());
