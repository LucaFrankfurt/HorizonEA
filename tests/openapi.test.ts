import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { z } from "zod";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { collectionHandlers } = await import("../src/lib/api/crud");
const { openApiDocument } = await import("../src/lib/api/openapi");
const { fieldsOf } = await import("../src/lib/api/query");
const { RESOURCES } = await import("../src/lib/api/resources");
import type { ResourceKey } from "../src/lib/api/resources";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const API = path.resolve("src/app/api");
// As a client reads it.
const document: Json = JSON.parse(JSON.stringify(openApiDocument()));
const keys = Object.keys(RESOURCES) as ResourceKey[];
const nameOf = (key: ResourceKey) => key.charAt(0).toUpperCase() + key.slice(1);

const resolve = (ref: string): Json => {
  const target = ref.replace(/^#\//, "").split("/").reduce((node: Json | undefined, part) => node?.[part], document);
  assert.ok(ref.startsWith("#/") && target, `${ref} exists`);
  return target;
};
/** Replaces every reference, so that Zod can read a schema on its own. */
const inline = (node: unknown): unknown =>
  Array.isArray(node) ? node.map(inline) : node && typeof node === "object" ? ("$ref" in node ? inline(resolve(String(node.$ref))) : Object.fromEntries(Object.entries(node).map(([k, v]) => [k, inline(v)]))) : node;
const validator = (schema: Json) => z.fromJSONSchema(inline(schema) as never) as z.ZodType;
const matches = (schema: Json, value: unknown, hint: string) => {
  const parsed = validator(schema).safeParse(value);
  assert.ok(parsed.success, `${hint}: ${parsed.error && z.prettifyError(parsed.error)}`);
};

/** A value the schema allows. */
function sample(schema: Json): unknown {
  if (schema.anyOf) return sample(schema.anyOf[0]);
  if (schema.type === "array") return sample(schema.items);
  if (schema.enum) return schema.enum[0];
  if (schema.type === "integer") return Math.max(1, schema.minimum ?? 1);
  if (schema.type === "boolean") return true;
  return { uuid: "00000000-0000-4000-8000-000000000001", date: "2027-06-30", "date-time": "2027-06-30T12:00:00Z" }[schema.format as string] ?? "x";
}

function operations(): { path: string; method: string; operation: Json }[] {
  return Object.entries(document.paths as Json).flatMap(([route, methods]) => Object.entries(methods as Json).map(([method, operation]) => ({ path: route, method, operation })));
}

function checkSchema(schema: Json, at: string) {
  if (schema.$ref) return void resolve(schema.$ref);
  const types = [schema.type ?? []].flat();
  assert.ok(types.length || schema.anyOf || schema.enum, `${at} says what it is`);
  for (const type of types) assert.ok(["string", "integer", "number", "boolean", "object", "array", "null"].includes(type), `${at}: type ${type}`);
  if (schema.enum) assert.ok(schema.enum.length && new Set(schema.enum).size === schema.enum.length, `${at}: enum`);
  if (schema.enum && schema.default !== undefined) assert.ok(schema.enum.includes(schema.default), `${at}: default`);
  for (const name of schema.required ?? []) assert.ok(schema.properties?.[name], `${at}: required ${name} is a property`);
  for (const [name, property] of Object.entries(schema.properties ?? {})) checkSchema(property as Json, `${at}.${name}`);
  for (const option of schema.anyOf ?? []) checkSchema(option, at);
  if (types.includes("array")) checkSchema(schema.items, `${at}[]`);
  if (schema.pattern) new RegExp(schema.pattern, "u");
}

const checkContent = (content: Json, at: string) => {
  assert.ok(Object.keys(content).length, at);
  for (const [type, { schema }] of Object.entries(content)) {
    assert.match(type, /^[\w.+-]+\/[\w.+-]+$/, at);
    checkSchema(schema, `${at} ${type}`);
  }
};

describe("OpenAPI document", () => {
  before(async () => {
    await getDb();
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  it("describes every route and method, and none that does not exist", async () => {
    const files = readdirSync(API, { recursive: true, encoding: "utf8" }).filter((file) => path.basename(file) === "route.ts");
    assert.ok(files.length > 30);
    const actual: string[] = [];
    for (const file of files) {
      const route = path.dirname(file).split(path.sep).filter((part) => !/^\(.*\)$/.test(part)).map((part) => part.replace(/^\[{1,2}(?:\.{3})?(\w+)\]{1,2}$/, "{$1}")).join("/");
      const handlers = await import(path.join(API, file));
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) if (method in handlers) actual.push(`${method} /api/${route}`);
    }
    const documented = operations().map(({ path: route, method }) => `${method.toUpperCase()} ${route}`);
    assert.deepEqual(actual.filter((route) => !documented.includes(route)), [], "add an entry to ENDPOINTS in src/lib/api/openapi.ts");
    assert.deepEqual(documented.filter((route) => !actual.includes(route)), [], "remove the entry");
  });

  it("has every group of endpoints for scripts in the README, too", () => {
    const others = ["/api/auth", "/api/views", "/api/mcp"]; // the app itself uses them, and MCP has a section of its own
    const section = readFileSync("README.md", "utf8").split(/^## /m).find((text) => text.startsWith("REST API"))!;
    const groups = new Set(operations().map(({ path: route }) => route.split("/").slice(0, 3).join("/")));
    assert.deepEqual([...groups].filter((group) => !others.includes(group) && !section.includes(group)), []);
  });

  it("is a valid OpenAPI 3.1 document", () => {
    assert.match(document.openapi, /^3\.1\.\d+$/);
    assert.ok(document.info.title && document.info.version);
    const tags = document.tags.map((tag: Json) => tag.name);
    assert.equal(new Set(tags).size, tags.length);
    const ids = operations().map(({ operation }) => operation.operationId);
    assert.equal(new Set(ids).size, ids.length, "operation ids are unique");

    for (const { path: route, method, operation } of operations()) {
      const at = `${method} ${route}`;
      assert.match(route, /^\/api\/[\w./{}-]+$/);
      assert.match(operation.operationId, /^[a-zA-Z]\w*$/);
      assert.ok(operation.summary && operation.tags.every((tag: string) => tags.includes(tag)), at);
      for (const requirement of operation.security) for (const scheme of Object.keys(requirement)) assert.ok(document.components.securitySchemes[scheme], at);

      const parameters: Json[] = operation.parameters ?? [];
      assert.equal(new Set(parameters.map((p) => `${p.in} ${p.name}`)).size, parameters.length, `${at}: parameters are unique`);
      for (const parameter of parameters) {
        assert.ok(parameter.name && ["path", "query", "header"].includes(parameter.in), at);
        checkSchema(parameter.schema, `${at} ${parameter.name}`);
      }
      const inPath = parameters.filter((p) => p.in === "path");
      assert.ok(inPath.every((p) => p.required === true), at);
      assert.deepEqual(inPath.map((p) => p.name), [...route.matchAll(/\{(\w+)\}/g)].map(([, name]) => name), at);

      if (operation.requestBody) checkContent(operation.requestBody.content, `${at} body`);
      assert.ok(Object.keys(operation.responses).some((status) => status !== "default"), at);
      for (const [status, given] of Object.entries(operation.responses as Json)) {
        assert.match(status, /^([1-5]\d\d|default)$/, at);
        const response = given.$ref ? resolve(given.$ref) : given;
        assert.ok(response.description, `${at} ${status}`);
        if (response.content) checkContent(response.content, `${at} ${status}`);
        for (const [name, header] of Object.entries((response.headers ?? {}) as Json)) checkSchema(header.schema, `${at} ${name}`);
      }
    }
    for (const [name, schema] of Object.entries(document.components.schemas as Json)) checkSchema(schema, name);
  });

  it("requires exactly the fields a new record needs", () => {
    for (const key of keys) {
      const { properties, required } = document.components.schemas[`${nameOf(key)}Input`];
      const { schema } = RESOURCES[key];
      assert.deepEqual(Object.keys(properties), Object.keys(schema.shape), key);
      const minimal = Object.fromEntries(required.map((name: string) => [name, sample(properties[name])]));
      const parsed = schema.safeParse(minimal);
      assert.ok(parsed.success, `${key}: the required fields are enough`);
      for (const [name, { default: fallback }] of Object.entries(properties as Json)) if (fallback !== undefined) assert.equal((parsed.data as Json)[name], fallback, `${key}.${name}`);
      for (const name of required) assert.ok(!schema.safeParse({ ...minimal, [name]: undefined }).success, `${key}.${name} is required`);
      const update = document.components.schemas[`${nameOf(key)}Update`];
      assert.ok(!update.required && Object.values(update.properties as Json).every((property) => !("default" in property)), `${key}: an update needs nothing`);
    }
  });

  it("describes the responses and every accepted list parameter as they are", async () => {
    for (const key of keys) {
      const { slug } = RESOURCES[key];
      const { parameters, responses } = document.paths[`/api/${slug}`].get;
      const call = (query = "") => collectionHandlers(key).GET(new NextRequest(`http://localhost/api/${slug}${query}`));
      const res = await call();
      matches(responses["200"].content["application/json"].schema, await res.json(), key);
      for (const header of res.headers.keys()) if (header !== "content-type") assert.ok(Object.keys(responses["200"].headers).some((name) => name.toLowerCase() === header), header);

      const documented = parameters.map((p: Json) => p.name);
      assert.deepEqual(fieldsOf(key).filter(({ name }) => !documented.includes(name)), [], `${key}: every field is a filter`);
      const everything = new URLSearchParams(parameters.map((p: Json) => [p.name, String(sample(p.schema))]));
      const all = await call(`?${everything}`);
      assert.equal(all.status, 200, `${key}: ${await all.text()}`);
    }
  });

  it("describes an error and the other analysis endpoints as they are", async () => {
    const refused = await collectionHandlers("application").GET(new NextRequest("http://localhost/api/applications?nme=x"));
    matches(document.components.schemas.Error, await refused.json(), "error");

    const [app] = await (await collectionHandlers("application").GET(new NextRequest("http://localhost/api/applications?name=SAP ECC 6.0"))).json();
    const { GET } = await import("../src/app/api/impact/route");
    const impact = await (await GET(new NextRequest(`http://localhost/api/impact?applicationId=${app.id}`))).json();
    assert.ok(impact.total > 0);
    matches(document.components.schemas.Impact, impact, "impact");
    const { GET: serve } = await import("../src/app/api/openapi.json/route");
    assert.deepEqual(await (await serve(new Request("http://localhost/api/openapi.json"))).json(), document);
  });
});
