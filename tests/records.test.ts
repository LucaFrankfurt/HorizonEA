import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { asc, eq } from "drizzle-orm";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { createRecord, deleteRecord, updateRecord } = await import("../src/lib/api/records");
const { collectionHandlers, itemHandlers } = await import("../src/lib/api/crud");
const { IMPORT_ORDER, REFERENCES, RESOURCES } = await import("../src/lib/api/resources");
const schema = await import("../src/lib/db/schema");
const { getTableConfig } = await import("drizzle-orm/pg-core");
import type { Principal } from "../src/lib/auth/principal";

const ana: Principal = { id: null, name: "Ana", role: "editor", source: "ui" };
const applications = itemHandlers("application");
const request = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/applications/x", { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const at = (id: unknown) => ({ params: Promise.resolve({ id: String(id) }) });

describe("record changes", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  const history = (collection: string) => db.select().from(schema.auditLog).where(eq(schema.auditLog.collection, collection)).orderBy(asc(schema.auditLog.id));
  before(async () => {
    db = await getDb();
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  it("knows every foreign key between collections and what a delete does to it", () => {
    for (const [key, resource] of Object.entries(RESOURCES)) {
      const actual = getTableConfig(resource.table).foreignKeys.map((fk) => {
        const { columns, foreignTable } = fk.reference();
        return `${columns[0].name} → ${getTableConfig(foreignTable).name}: ${fk.onDelete}`;
      });
      const declared = (REFERENCES[resource.key] ?? []).map((r) => `${resource.table[r.field].name} → ${getTableConfig(RESOURCES[r.target].table).name}: ${r.onDelete}`);
      assert.deepEqual(declared.sort(), actual.sort(), key);
    }
  });

  it("writes records after the ones they refer to, in an import and when they are restored", () => {
    assert.deepEqual([...IMPORT_ORDER].sort(), Object.keys(RESOURCES).sort());
    for (const key of IMPORT_ORDER) {
      for (const { target } of REFERENCES[key] ?? []) assert.ok(target === key || IMPORT_ORDER.indexOf(target) < IMPORT_ORDER.indexOf(key), `${target} before ${key}`);
    }
  });

  it("counts revisions and answers a stale edit with the current record", async () => {
    const app = await createRecord(db, "application", { name: "CRM", businessDomain: "Sales" }, ana);
    assert.equal(app.revision, 1);
    const loaded = await applications.GET(request("GET"), at(app.id));
    assert.equal(loaded.headers.get("etag"), '"1"');

    const first = await applications.PATCH(request("PATCH", { owner: "Ana" }, { "if-match": '"1"' }), at(app.id));
    assert.deepEqual([first.status, first.headers.get("etag")], [200, '"2"']);
    const second = await applications.PATCH(request("PATCH", { criticality: "Tier 1" }, { "if-match": '"1"' }), at(app.id));
    assert.equal(second.status, 412);
    const { current } = await second.json();
    assert.deepEqual([current.owner, current.criticality, current.revision], ["Ana", "Tier 2", 2]);
    for (const tag of ["*", '"1", "2"', 'W/"2"', undefined]) {
      const res = await applications.PATCH(request("PATCH", { owner: "Ana" }, tag ? { "if-match": tag } : {}), at(app.id));
      assert.equal(res.status, 200, String(tag));
    }
    assert.equal((await applications.PATCH(request("PATCH", { owner: "X" }, { "if-match": "nonsense" }), at(app.id))).status, 412);
    assert.equal((await applications.DELETE(request("DELETE", undefined, { "if-match": '"1"' }), at(app.id))).status, 412);
    await deleteRecord(db, "application", String(app.id), ana);
  });

  it("validates against the locked record, so parallel updates cannot combine into an invalid one", async () => {
    const app = await createRecord(db, "application", { name: "ERP", businessDomain: "Finance", goLiveDate: "2020-01-01", plannedEolDate: "2030-01-01" }, ana);
    const results = await Promise.allSettled([
      updateRecord(db, "application", String(app.id), { goLiveDate: "2026-01-01" }, ana),
      updateRecord(db, "application", String(app.id), { plannedEolDate: "2025-01-01" }, ana),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    await assert.rejects(db.insert(schema.applications).values({ name: "Bad", businessDomain: "X", goLiveDate: "2026-01-01", plannedEolDate: "2020-01-01" }), "the database enforces the order as well");
    await deleteRecord(db, "application", String(app.id), ana);
  });

  it("records who changed what, including everything a delete takes along", async () => {
    await db.delete(schema.auditLog);
    const os = await createRecord(db, "technology", { name: "Linux", version: "9", category: "Operating System" }, ana);
    const asset = await createRecord(db, "asset", { name: "srv", assetType: "Server", operatingSystemId: os.id }, ana);
    const app = await createRecord(db, "application", { name: "WMS", businessDomain: "Logistics" }, ana);
    await createRecord(db, "applicationTechnology", { applicationId: app.id, technologyId: os.id }, ana);
    await updateRecord(db, "application", String(app.id), { owner: "Bo" }, ana);
    await updateRecord(db, "application", String(app.id), { owner: "Bo" }, ana);
    await deleteRecord(db, "technology", String(os.id), ana);

    const apps = await history("application");
    assert.deepEqual(apps.map((e) => [e.action, e.actorName, e.source, e.recordName]), [["create", "Ana", "ui", "WMS"], ["update", "Ana", "ui", "WMS"]], "saving without a change is no change");
    assert.deepEqual([apps[1].before?.owner, apps[1].after?.owner], [null, "Bo"]);
    const [removed] = (await history("technology")).slice(-1);
    assert.deepEqual([removed.action, removed.recordName, removed.after], ["delete", "Linux 9", null]);
    const link = (await history("applicationTechnology")).at(-1)!;
    assert.deepEqual([link.action, link.cascaded, link.changeId], ["delete", true, removed.changeId]);
    const host = (await history("asset")).at(-1)!;
    assert.deepEqual([host.action, host.cascaded, host.before?.operatingSystemId, host.after?.operatingSystemId], ["update", true, os.id, null]);
    const [stored] = await db.select().from(schema.assets).where(eq(schema.assets.id, String(asset.id)));
    assert.deepEqual([stored.operatingSystemId, stored.revision], [null, 2]);
  });

  it("writes nothing at all when a part fails", async () => {
    const entries = (await db.select().from(schema.auditLog)).length;
    await assert.rejects(createRecord(db, "application", { name: "WMS", businessDomain: "Logistics" }, ana));
    assert.equal((await db.select().from(schema.auditLog)).length, entries);
  });

  it("accepts JSON only", async () => {
    const { POST } = collectionHandlers("application");
    const send = (type: string) => POST(new NextRequest("http://localhost/api/applications", { method: "POST", headers: { "content-type": type }, body: '{"name":"Form","businessDomain":"X"}' }));
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) assert.equal((await send(type)).status, 415, type);
    assert.equal((await send("application/json; charset=utf-8")).status, 201);
  });
});
