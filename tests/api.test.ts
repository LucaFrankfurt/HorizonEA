import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { RESOURCES } = await import("../src/lib/api/resources");
import type { ResourceKey } from "../src/lib/api/resources";

type Row = Record<string, unknown>;
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Route = Partial<Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>>;

const route = (path: string): Promise<Route> => import(`../src/app/api/${path}/route.ts`);
const UNKNOWN = "11111111-2222-4333-8444-555555555555";

/** Calls the exported route handler the way Next.js does. */
async function call(path: string, method: keyof Route, options: { url?: string; body?: unknown; raw?: string; params?: Record<string, string> } = {}) {
  const handler = (await route(path))[method];
  assert.ok(handler, `${method} ${path}`);
  const body = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  const req = new NextRequest(`http://localhost/api/${options.url ?? path}`, { method, body, headers: body === undefined ? {} : { "content-type": "application/json" } });
  const res = await handler(req, { params: Promise.resolve(options.params ?? {}) });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, headers: res.headers, text, json: (text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : null) as any };
}

/** A valid record per collection, and a change to it. Later ones refer to earlier ones. */
const SAMPLES: [ResourceKey, (ids: Record<string, string>) => Row, Row][] = [
  ["technology", () => ({ name: "PostgreSQL", version: "17", category: "Database" }), { vendor: "PGDG" }],
  ["asset", (ids) => ({ name: "db-01", assetType: "Server", operatingSystemId: ids.technology }), { location: "FRA" }],
  ["application", () => ({ name: "CRM", businessDomain: "Sales" }), { owner: "Team CRM" }],
  ["capability", () => ({ name: "Order Management" }), { description: "From quote to cash" }],
  ["interface", (ids) => ({ name: "Orders", sourceApplicationId: ids.application, targetApplicationId: ids.partner }), { protocol: "REST" }],
  ["applicationTechnology", (ids) => ({ applicationId: ids.application, technologyId: ids.technology }), { usage: "Database" }],
  ["applicationAsset", (ids) => ({ applicationId: ids.application, assetId: ids.asset }), { role: "Database server" }],
  ["applicationCapability", (ids) => ({ applicationId: ids.application, capabilityId: ids.capability }), { supportLevel: "Partial" }],
  ["applicationCost", (ids) => ({ applicationId: ids.application, category: "Licence", annualAmount: 1200 }), { annualAmount: 1500 }],
  ["dataObject", (ids) => ({ name: "Customer", personalData: true, leadingApplicationId: ids.application }), { classification: "Confidential" }],
  ["interfaceDataObject", (ids) => ({ interfaceId: ids.interface, dataObjectId: ids.dataObject }), { direction: "Both ways" }],
  ["flow", () => ({ name: "Order to cash", trigger: "A customer orders" }), { owner: "Team CRM" }],
  ["flowStep", (ids) => ({ flowId: ids.flow, name: "Send the order", position: 1, interfaceId: ids.interface, dataObjectId: ids.dataObject }), { direction: "Both ways" }],
  ["initiative", () => ({ name: "CRM renewal", strategy: "Replace" }), { status: "In Progress" }],
  ["initiativeItem", (ids) => ({ initiativeId: ids.initiative, kind: "Application", sourceApplicationId: ids.application }), { notes: "Pilot first" }],
  ["initiativePhase", (ids) => ({ initiativeId: ids.initiative, name: "Pilot" }), { status: "Completed" }],
];

describe("REST API", () => {
  const ids: Record<string, string> = {};
  before(async () => {
    ids.partner = (await call("applications", "POST", { body: { name: "ERP", businessDomain: "Finance" } })).json.id;
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  it("has a sample and routes for every collection", () => {
    assert.deepEqual(SAMPLES.map(([key]) => key).sort(), Object.keys(RESOURCES).sort());
    for (const { slug } of Object.values(RESOURCES)) {
      for (const file of [`${slug}/route.ts`, `${slug}/[id]/route.ts`]) assert.ok(existsSync(new URL(`../src/app/api/${file}`, import.meta.url)), file);
    }
  });

  for (const [key, sample, change] of SAMPLES) {
    const { slug } = RESOURCES[key];
    it(`creates, reads, lists and updates ${slug}`, async () => {
      const input = sample(ids);
      const created = await call(slug, "POST", { body: input });
      assert.equal(created.status, 201, created.text);
      assert.equal(created.headers.get("etag"), '"1"');
      for (const [field, value] of Object.entries(input)) assert.equal(created.json[field], value, field);
      ids[key] = created.json.id;
      const params = { id: ids[key] };

      assert.deepEqual((await call(`${slug}/[id]`, "GET", { params })).json, created.json);
      assert.ok((await call(slug, "GET")).json.some((row: Row) => row.id === ids[key]));
      const updated = await call(`${slug}/[id]`, "PATCH", { params, body: change });
      assert.equal(updated.status, 200, updated.text);
      const { updatedAt, revision, ...rest } = updated.json;
      assert.deepEqual({ ...rest, updatedAt: null, revision: null }, { ...created.json, ...change, updatedAt: null, revision: null }, "only the sent fields change");
      assert.deepEqual([revision, updatedAt >= created.json.updatedAt], [2, true]);
      assert.equal((await call(`${slug}/[id]`, "PUT", { params, body: change })).status, 200);
    });

    it(`answers mistakes in ${slug} with the right status`, async () => {
      assert.equal((await call(slug, "POST", { raw: "{" })).status, 400);
      assert.equal((await call(slug, "POST", { raw: "[]" })).status, 400);
      const invalid = await call(slug, "POST", { body: {} });
      assert.equal(invalid.status, 422);
      assert.ok(Object.keys(invalid.json.issues).length, "names the fields");
      for (const id of [UNKNOWN, "not-an-id"]) {
        for (const method of ["GET", "DELETE"] as const) assert.equal((await call(`${slug}/[id]`, method, { params: { id } })).status, 404, `${method} ${id}`);
        assert.equal((await call(`${slug}/[id]`, "PATCH", { params: { id }, body: change })).status, 404);
      }
      const reference = Object.keys(sample(ids)).find((field) => field.endsWith("Id"));
      if (reference) assert.equal((await call(slug, "POST", { body: { ...sample(ids), name: "other", [reference]: UNKNOWN } })).status, 422, "unknown reference");
    });
  }

  it("answers duplicates with 409", async () => {
    for (const key of ["application", "technology", "asset", "capability", "initiative", "applicationTechnology", "applicationAsset", "applicationCapability"] as const) {
      const sample = SAMPLES.find(([k]) => k === key)![1](ids);
      const res = await call(RESOURCES[key].slug, "POST", { body: sample });
      assert.equal(res.status, 409, `${key}: ${res.text}`);
    }
    // One entry for each environment; the message has to say so, because the form shows it.
    const link = { applicationId: ids.application, assetId: ids.asset, environment: "Staging" };
    const added = await call("application-assets", "POST", { body: link });
    assert.equal(added.status, 201);
    const again = await call("application-assets", "POST", { body: link });
    assert.equal(again.status, 409);
    assert.match(again.json.error, /already linked to this IT asset in this environment/);
    await call("application-assets/[id]", "DELETE", { params: { id: added.json.id } });
  });

  it("filters lists and searches by name", async () => {
    const names = async (query: string) => (await call("applications", "GET", { url: `applications?${query}` })).json.map((a: Row) => a.name);
    assert.deepEqual(await names("businessDomain=Sales"), ["CRM"]);
    assert.deepEqual(await names("q=er"), ["ERP"]);
    assert.deepEqual(await names("q=nothing"), []);
  });

  it("exports collections and the whole repository", async () => {
    const csv = await call("export/[resource]", "GET", { url: "export/interfaces?format=csv", params: { resource: "interfaces" } });
    assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
    assert.match(csv.headers.get("content-disposition") ?? "", /interfaces-\d{4}-\d\d-\d\d\.csv/);
    assert.match(csv.text, /Orders,.*CRM,.*ERP/);
    assert.equal((await call("export/[resource]", "GET", { url: "export/interfaces?format=json", params: { resource: "interfaces" } })).json[0].sourceApplication, "CRM");
    assert.equal((await call("export/[resource]", "GET", { params: { resource: "nope" } })).status, 404);
    const snapshot = (await call("export", "GET")).json;
    assert.deepEqual(Object.keys(snapshot.data).sort(), Object.values(RESOURCES).map((r) => r.slug).sort());
  });

  it("reports the database state", async () => {
    assert.deepEqual((await call("health", "GET")).json, { status: "ok", database: { kind: "pglite", status: "ok" } });
    const working = globalThis.__horizonDb;
    const error = console.error;
    globalThis.__horizonDb = Promise.reject(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
    globalThis.__horizonDb.catch(() => {});
    console.error = () => {};
    try {
      const alive = await call("health", "GET");
      assert.deepEqual([alive.status, alive.json.status, alive.json.database.code], [200, "degraded", "ECONNREFUSED"]);
      assert.equal((await call("health", "GET", { url: "health?ready" })).status, 503);
      const list = await call("applications", "GET");
      assert.deepEqual([list.status, list.json], [500, { error: "Unexpected server error" }], "no internals in the answer");
    } finally {
      globalThis.__horizonDb = working;
      console.error = error;
    }
  });

  it("deletes records", async () => {
    for (const [key] of [...SAMPLES].reverse()) {
      const { slug } = RESOURCES[key];
      assert.equal((await call(`${slug}/[id]`, "DELETE", { params: { id: ids[key] } })).status, 204, slug);
      assert.equal((await call(`${slug}/[id]`, "GET", { params: { id: ids[key] } })).status, 404, slug);
    }
    assert.equal((await (await getDb()).query.interfaces.findMany()).length, 0);
  });
});
