import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import type { Principal } from "../src/lib/auth/principal";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { clearDatabase } = await import("../src/lib/db/collections");
const { createRecord, deleteRecord, updateRecord } = await import("../src/lib/api/records");
const { listHistory, listPeople, parseHistoryQuery, restoreRecord } = await import("../src/lib/audit");
const { fieldLabel, fieldValue } = await import("../src/lib/history-labels");
const { importData, readCollections } = await import("../src/lib/import-export");
const schema = await import("../src/lib/db/schema");
const audit = await import("../src/app/api/audit/route");
const restore = await import("../src/app/api/audit/[id]/restore/route");
const demoData = await import("../src/app/api/demo-data/route");

const ana: Principal = { id: null, name: "Ana", role: "editor", source: "ui" };
const bo: Principal = { id: "7", name: "Bo", role: "editor", source: "mcp" };

describe("change history", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  before(async () => {
    db = await getDb();
  });
  beforeEach(async () => {
    await clearDatabase(db);
    await db.delete(schema.auditLog);
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  const create = async (key: Parameters<typeof createRecord>[1], input: Record<string, unknown>, by = ana) => String((await createRecord(db, key, input, by)).id);
  const app = (name: string) => create("application", { name, businessDomain: "Logistics" });
  const history = async (filter: Record<string, string> = {}) => (await listHistory(db, parseHistoryQuery(Object.entries(filter)))).entries;
  /** The entry that recorded the deletion of a record. */
  const deletion = async (id: string) => (await history({ action: "delete", record: id })).find((entry) => entry.recordId === id)!;
  const lines = async (filter: Record<string, string> = {}) => (await history(filter)).map((e) => `${e.by} ${e.action} ${e.collection} ${e.name}`);

  it("shows who changed which field from what to what, with names instead of ids", async () => {
    const linux = await create("technology", { name: "Linux", version: "9", category: "Operating System" });
    const windows = await create("technology", { name: "Windows", version: "2022", category: "Operating System" });
    const asset = await create("asset", { name: "srv", assetType: "Server", operatingSystemId: linux });
    await updateRecord(db, "asset", asset, { operatingSystemId: windows, eolDate: "2027-06-30" }, bo);
    await updateRecord(db, "technology", windows, { version: "2025" }, ana);
    await deleteRecord(db, "technology", linux, ana);

    const [entry] = await history({ record: asset, person: "Bo" });
    assert.deepEqual([entry.by, entry.action, entry.source, entry.collection, entry.name], ["Bo", "update", "mcp", "assets", "srv"]);
    assert.ok(Math.abs(Date.now() - Date.parse(entry.at)) < 60_000);
    assert.deepEqual(entry.fields, [
      { field: "operatingSystemId", from: linux, to: windows, fromName: "Linux 9", toName: "Windows 2025" },
      { field: "eolDate", from: null, to: "2027-06-30" },
    ]);
    assert.deepEqual(entry.fields.map((f) => `${fieldLabel(f.field)}: ${fieldValue(f.field, f.from, f.fromName)} → ${fieldValue(f.field, f.to, f.toName)}`), [
      "Operating system: Linux 9 → Windows 2025",
      "EOL date: — → 30 Jun 2027",
    ]);
  });

  it("shows the changes of links, interfaces and initiative items on the application", async () => {
    const [wms, erp, other] = [await app("WMS"), await app("ERP"), await app("Other")];
    const tech = await create("technology", { name: "Java", version: "21", category: "Language" });
    const initiative = await create("initiative", { name: "Move", strategy: "Replace" });
    const link = await create("applicationTechnology", { applicationId: wms, technologyId: tech });
    await create("interface", { name: "Orders", sourceApplicationId: erp, targetApplicationId: wms });
    await create("initiativeItem", { initiativeId: initiative, kind: "Application", sourceApplicationId: erp, targetApplicationId: wms });
    await create("applicationCost", { applicationId: wms, category: "Licence", annualAmount: 100 });
    await create("interface", { name: "Unrelated", sourceApplicationId: erp, targetApplicationId: other });
    await deleteRecord(db, "applicationTechnology", link, bo);

    assert.deepEqual(await lines({ record: wms }), [
      "Bo delete application-technologies WMS · Java 21",
      "Ana create application-costs WMS · Licence",
      "Ana create initiative-items Move · ERP · WMS",
      "Ana create interfaces Orders",
      "Ana create application-technologies WMS · Java 21",
      "Ana create applications WMS",
    ]);
    assert.deepEqual(await lines({ record: wms, collection: "applications" }), ["Ana create applications WMS"], "a collection narrows it to the record itself");
  });

  it("filters and pages without losing or repeating entries", async () => {
    for (let i = 0; i < 7; i++) await create("application", { name: `App ${i}`, businessDomain: "X" }, i % 2 ? ana : bo);
    await db.update(schema.auditLog).set({ at: new Date("2026-03-01T23:30:00Z") }).where(eq(schema.auditLog.recordName, "App 0"));

    const seen: (string | null)[] = [];
    let cursor: number | null = null;
    do {
      const page = await listHistory(db, parseHistoryQuery(Object.entries({ limit: "3", cursor: cursor ? String(cursor) : "" })));
      assert.equal(page.total, cursor ? 8 : 7);
      seen.push(...page.entries.map((e) => e.name));
      cursor = page.nextCursor;
      if (seen.length === 3) await app("Added while paging");
    } while (cursor);
    assert.deepEqual(seen, [6, 5, 4, 3, 2, 1, 0].map((i) => `App ${i}`));

    assert.equal((await history({ person: "Ana" })).length, 4);
    assert.deepEqual(await listPeople(db), ["Ana", "Bo"]);
    assert.deepEqual((await history({ from: "2026-03-01", to: "2026-03-01" })).map((e) => e.name), ["App 0"], "both days are included, in UTC");
    assert.equal((await history({ to: "2026-02-28" })).length, 0);
    assert.equal((await history({ to: "2026-03-01T23:29:00Z" })).length, 0);
    assert.deepEqual((await history({ q: "app 3", action: "create", collection: "applications" })).map((e) => e.name), ["App 3"]);
    assert.equal((await history({ q: "%" })).length, 0, "wildcards are plain text");
  });

  it("answers over HTTP and names filters it does not understand", async () => {
    await app("WMS");
    const get = (query: string) => audit.GET(new NextRequest(`http://localhost/api/audit?${query}`));
    const ok = await get("collection=applications&person=");
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).entries.map((e: { name: string }) => e.name), ["WMS"]);
    for (const [query, field] of [["colection=x", "_"], ["collection=nonsense", "collection"], ["from=yesterday", "from"], ["record=1", "record"], ["limit=9999", "limit"], ["action=x", "action"]]) {
      const res = await get(query);
      const { issues } = await res.json();
      assert.deepEqual([res.status, Object.keys(issues)], [400, [field]], query);
    }
    assert.match((await (await get("colection=x")).json()).issues._, /colection/);
    assert.equal((await (await get("from=1970-01-01&to=9999-12-31")).json()).entries.length, 1);
    const today = new Date().toISOString().slice(0, 10);
    assert.deepEqual([(await (await get(`to=${today}`)).json()).entries.length, (await (await get("to=2020-01-01")).json()).entries.length], [1, 0]);
  });

  it("survives clearing, seeding and replacing the repository", async () => {
    const wms = await app("WMS");
    await deleteRecord(db, "application", wms, ana);
    const post = (query: string) => demoData.POST(new Request(`http://localhost/api/demo-data${query}`, { method: "POST" }));
    assert.equal((await post("?empty=1")).status, 200);
    assert.equal((await post("")).status, 200);
    const file = readCollections({ applications: [{ name: "New", businessDomain: "X" }] });
    const { deletes } = await importData(db, file, { mode: "replace", dryRun: true }, { ...ana, role: "admin" });
    await importData(db, file, { mode: "replace", confirmDelete: deletes }, { ...ana, role: "admin" });

    const entries = await history();
    assert.deepEqual(entries.map((e) => [e.action, e.collection]), [["import", null], ["seed", null], ["clear", null], ["delete", "applications"], ["create", "applications"]]);
    assert.deepEqual([entries[0].source, entries[0].counts, entries[1].counts?.applications], ["import", { applications: 1 }, 30]);
    await restoreRecord(db, entries[3].id, ana);
    assert.equal((await db.select().from(schema.applications).where(eq(schema.applications.id, wms))).length, 1, "still restorable afterwards");
  });

  it("restores an application with everything that was deleted with it", async () => {
    const [wms, erp] = [await app("WMS"), await app("ERP")];
    const tech = await create("technology", { name: "Java", category: "Language" });
    const asset = await create("asset", { name: "srv", assetType: "Server" });
    const capability = await create("capability", { name: "Warehousing" });
    const initiative = await create("initiative", { name: "Move", strategy: "Replace" });
    await create("interface", { name: "Orders", sourceApplicationId: erp, targetApplicationId: wms });
    await create("interface", { name: "Stock", sourceApplicationId: wms, targetApplicationId: erp });
    await create("applicationTechnology", { applicationId: wms, technologyId: tech, usage: "Backend" });
    await create("applicationAsset", { applicationId: wms, assetId: asset });
    await create("applicationCapability", { applicationId: wms, capabilityId: capability });
    await create("applicationCost", { applicationId: wms, category: "Licence", annualAmount: 100, validFrom: "2026-01-01" });
    await create("initiativeItem", { initiativeId: initiative, kind: "Application", sourceApplicationId: wms, targetApplicationId: erp });
    const snapshot = async () => {
      const tables = [schema.applications, schema.interfaces, schema.applicationTechnologies, schema.applicationAssets, schema.applicationCapabilities, schema.applicationCosts, schema.initiativeItems];
      const rows = await Promise.all(tables.map((table) => db.select().from(table).orderBy(table.id)));
      return rows.map((list) => list.map((row) => ({ ...row, revision: 0, updatedAt: 0 })));
    };
    const stored = await snapshot();
    await deleteRecord(db, "application", wms, ana);
    assert.equal((await db.select().from(schema.interfaces)).length, 0);

    const entry = await deletion(wms);
    assert.deepEqual([entry.linked, entry.restorable], [7, true]);
    const linked = (await history({ change: entry.changeId, cascaded: "true" })).find((e) => e.name === "Orders")!;
    assert.deepEqual([linked.restorable, linked.needs, linked.partOf], [false, 'application "WMS"', { action: "delete", collection: "applications", name: "WMS" }]);
    await assert.rejects(restoreRecord(db, linked.id, bo), /The interface "Orders" cannot be restored: the application "WMS" no longer exists/);

    const res = await restore.POST(new Request("http://localhost", { method: "POST" }), { params: Promise.resolve({ id: String(entry.id) }) });
    assert.equal(res.status, 200);
    const report = await res.json();
    assert.deepEqual(report.record, { collection: "applications", id: wms, name: "WMS" });
    assert.deepEqual(report.restored, { applications: 1, interfaces: 2, "application-technologies": 1, "application-assets": 1, "application-capabilities": 1, "application-costs": 1, "initiative-items": 1 });
    assert.deepEqual(report.leftOut, []);
    assert.deepEqual(await snapshot(), stored, "same ids, same values, same creation time");

    assert.deepEqual((await history({ record: wms })).slice(0, 2).map((e) => [e.action, e.collection, e.linked]), [["restore", "applications", 7], ["delete", "applications", 7]], "its page shows one entry for each");

    const restored = await history({ action: "restore" });
    assert.equal(restored.length, 8);
    assert.equal(new Set(restored.map((e) => e.changeId)).size, 1);
    assert.equal((await deletion(wms)).restorable, false);
    await assert.rejects(restoreRecord(db, entry.id, ana), /cannot be restored: it exists again/);
    const [row] = await db.select().from(schema.applications).where(eq(schema.applications.id, wms));
    assert.equal(row.revision, 2, "a restored record is a new version");
  });

  it("restores phases and items of an initiative", async () => {
    const initiative = await create("initiative", { name: "Move", strategy: "Replace" });
    await create("initiativePhase", { initiativeId: initiative, name: "Build", startDate: "2026-01-01" });
    await create("initiativeItem", { initiativeId: initiative, kind: "Application", sourceApplicationId: await app("WMS") });
    await deleteRecord(db, "initiative", initiative, ana);
    const report = await restoreRecord(db, (await deletion(initiative)).id, bo);
    assert.deepEqual(report.restored, { initiatives: 1, "initiative-items": 1, "initiative-phases": 1 });
  });

  it("links again what the deletion had unlinked, unless it has moved on", async () => {
    const linux = await create("technology", { name: "Linux", category: "Operating System" });
    const windows = await create("technology", { name: "Windows", category: "Operating System" });
    const [kept, moved, gone] = [
      await create("asset", { name: "kept", assetType: "Server", operatingSystemId: linux }),
      await create("asset", { name: "moved", assetType: "Server", operatingSystemId: linux }),
      await create("asset", { name: "gone", assetType: "Server", operatingSystemId: linux }),
    ];
    await deleteRecord(db, "technology", linux, ana);
    await updateRecord(db, "asset", moved, { operatingSystemId: windows }, ana);
    await deleteRecord(db, "asset", gone, ana);
    const report = await restoreRecord(db, (await deletion(linux)).id, bo);
    assert.equal(report.relinked, 1);
    assert.deepEqual(report.leftOut.map((r) => [r.name, r.reason]).sort(), [["gone", "it no longer exists"], ["moved", "it has another operating system now"]]);
    const rows = await db.select().from(schema.assets);
    assert.deepEqual(Object.fromEntries(rows.map((r) => [r.name, r.operatingSystemId])), { kept: linux, moved: windows });
    const [change] = await history({ record: kept });
    assert.deepEqual([change.by, change.action, change.cascaded, change.partOf?.name, change.fields[0].toName], ["Bo", "update", true, "Linux", "Linux"]);

    // The other way round: the asset comes back, its platform is gone.
    await deleteRecord(db, "asset", kept, ana);
    await deleteRecord(db, "technology", linux, ana);
    const partial = await restoreRecord(db, (await deletion(kept)).id, ana);
    assert.deepEqual(partial.leftOut.map((r) => [r.collection, r.name, r.reason]), [["technologies", "Linux", "it no longer exists"]]);
    assert.equal((await db.select().from(schema.assets).where(eq(schema.assets.id, kept)))[0].operatingSystemId, null);
  });

  it("rebuilds the capability tree without closing a loop", async () => {
    const top = await create("capability", { name: "Top" });
    const middle = await create("capability", { name: "Middle", parentId: top });
    const [low, side] = [await create("capability", { name: "Low", parentId: middle }), await create("capability", { name: "Side", parentId: middle })];
    await deleteRecord(db, "capability", middle, ana);
    await updateRecord(db, "capability", top, { parentId: low }, ana); // Low is above Top now, and Top will be above Middle again
    const report = await restoreRecord(db, (await deletion(middle)).id, ana);
    assert.deepEqual(report.leftOut.map((r) => [r.name, r.reason]), [["Low", "it is above the restored capability now"]]);
    const parents = Object.fromEntries((await db.select().from(schema.capabilities)).map((c) => [c.id, c.parentId]));
    assert.deepEqual(parents, { [top]: low, [middle]: top, [low]: null, [side]: middle });
  });

  it("leaves out links to partners that no longer exist and brings them back later", async () => {
    const [wms, erp, crm] = [await app("WMS"), await app("ERP"), await app("CRM")];
    const orders = await create("interface", { name: "Orders", sourceApplicationId: erp, targetApplicationId: wms });
    await create("interface", { name: "Customers", sourceApplicationId: crm, targetApplicationId: wms });
    await deleteRecord(db, "application", wms, ana);
    await deleteRecord(db, "application", erp, ana);
    const report = await restoreRecord(db, (await deletion(wms)).id, ana);
    assert.deepEqual(report.restored, { applications: 1, interfaces: 1 });
    assert.deepEqual(report.leftOut, [{ collection: "interfaces", id: orders, name: "Orders", reason: 'the application "ERP" no longer exists' }]);

    await restoreRecord(db, (await deletion(erp)).id, ana);
    const entry = await deletion(orders);
    assert.deepEqual([entry.restorable, entry.needs], [true, undefined]);
    assert.deepEqual((await restoreRecord(db, entry.id, ana)).restored, { interfaces: 1 });
  });

  it("explains why a record cannot come back, and changes nothing then", async () => {
    const old = await app("WMS");
    await deleteRecord(db, "application", old, ana);
    const entry = await deletion(old);
    const successor = await app("WMS");
    const before = (await history()).length;
    await assert.rejects(restoreRecord(db, entry.id, ana), { status: 409, message: 'The application "WMS" cannot be restored: another application is called "WMS" now. Rename that one first.' });
    assert.equal((await history()).length, before);

    await updateRecord(db, "application", successor, { name: "WMS 2" }, ana);
    await restoreRecord(db, entry.id, ana);
    await deleteRecord(db, "application", old, ana);
    await assert.rejects(restoreRecord(db, entry.id, ana), /restored and deleted again later/);

    const [created] = await history({ action: "create" });
    await assert.rejects(restoreRecord(db, created.id, ana), { status: 422 });
    const post = (id: string) => restore.POST(new Request("http://localhost", { method: "POST" }), { params: Promise.resolve({ id }) });
    for (const id of ["999999", "abc", "99999999999999"]) assert.equal((await post(id)).status, 404, id);
  });

  it("restores once when two people do it at the same time", async () => {
    const wms = await app("WMS");
    await deleteRecord(db, "application", wms, ana);
    const { id } = await deletion(wms);
    const results = await Promise.allSettled([restoreRecord(db, id, ana), restoreRecord(db, id, bo)]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  });
});
