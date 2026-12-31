import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { createRecord } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const { MAX_HITS_PER_TYPE, searchRecords } = await import("../src/lib/data/search");
const views = await import("../src/app/api/views/route");
const view = await import("../src/app/api/views/[id]/route");
type Model = Awaited<ReturnType<typeof loadModelFrom>>;

after(async () => {
  await (await globalThis.__horizonDb)?.close();
});

describe("search", () => {
  let model: Model;
  before(async () => {
    const db = await getDb();
    await createRecord(db, "application", { name: "100% _Special", businessDomain: "Sales & CRM" }, SYSTEM);
    const { interfaces } = await loadModelFrom(db);
    const { id } = await createRecord(db, "dataObject", { name: "Consignment note", classification: "Restricted" }, SYSTEM);
    await createRecord(db, "interfaceDataObject", { interfaceId: interfaces.find((i) => i.name === "Freight orders")!.id, dataObjectId: id }, SYSTEM);
    const { id: flowId } = await createRecord(db, "flow", { name: "Customer orders furniture", trigger: "An order comes in" }, SYSTEM);
    await createRecord(db, "flowStep", { flowId, name: "Print the parcel label", interfaceId: interfaces[0].id }, SYSTEM);
    model = await loadModelFrom(db);
  });
  const names = (q: string) => searchRecords(model, q).map((hit) => `${hit.type}: ${hit.name}`);

  it("finds every type of record", () => {
    for (const [query, expected] of [
      ["siebel", "Applications: Siebel CRM"],
      ["kubernetes 1.34", "Technologies: Kubernetes 1.34"],
      [model.assets[0].name.toLowerCase(), `IT assets: ${model.assets[0].name}`],
      [model.interfaces[0].name, `Interfaces: ${model.interfaces[0].name}`],
      ["consignment", "Data objects: Consignment note"],
      ["consignment", "Interfaces: Freight orders"],
      ["furniture", "Flows: Customer orders furniture"],
      ["parcel label", "Steps of flows: Print the parcel label"],
      ["legacy crm", "Initiatives: Legacy CRM Replacement"],
      ["payroll", "Capabilities: Payroll"],
    ]) assert.ok(names(query).includes(expected), `${query} → ${names(query).join(", ")}`);
  });

  it("leads to pages that exist and ranks names first", () => {
    const hits = searchRecords(model, "sap");
    assert.ok(hits[0].name.startsWith("SAP"), hits[0].name);
    for (const hit of searchRecords(model, "e")) assert.match(hit.href, /^\/(applications|technologies|assets|interfaces|data-objects|flows|transformations|capabilities)\/[0-9a-f-]{36}(#step-[0-9a-f-]{36})?$/);
    const iface = model.interfaces[0];
    assert.equal(searchRecords(model, iface.name).find((h) => h.id === iface.id)!.href, `/interfaces/${iface.id}`);
    const [step] = model.flowSteps.filter(({ name }) => name === "Print the parcel label");
    const [hit] = searchRecords(model, "parcel label");
    assert.deepEqual([hit.href, hit.detail], [`/flows/${step.flowId}#step-${step.id}`, "In Customer orders furniture"]);
  });

  it("needs every word, takes characters literally and limits the hits per type", () => {
    assert.deepEqual(names("siebel kubernetes"), []);
    assert.deepEqual(names("100% _s"), ["Applications: 100% _Special"]);
    assert.deepEqual(names("   "), []);
    const hits = searchRecords(model, "a");
    assert.equal(Math.max(...hits.map(({ type }) => hits.filter((h) => h.type === type).length)), MAX_HITS_PER_TYPE);
  });
});

describe("address and refresh", () => {
  it("have one way to load a page again, which survives a change of the address", () => {
    const files = (readdirSync("src", { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file) && !file.endsWith("components/url-state.ts"));
    assert.ok(files.length > 100);
    assert.deepEqual(files.filter((file) => readFileSync(`src/${file}`, "utf8").includes("router.refresh(")), [], "use useRefresh() from url-state.ts");
  });
});

describe("saved views", () => {
  const post = (body: unknown) => views.POST(new NextRequest("http://localhost/api/views", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  const list = async (query = "") => (await views.GET(new NextRequest(`http://localhost/api/views${query}`))).json();

  it("are saved per page, replaced by name and deleted", async () => {
    const first = await post({ name: " Tier 1 ", path: "/applications", query: "criticality=Tier+1" });
    assert.equal(first.status, 201);
    const saved = await first.json();
    assert.equal(saved.name, "Tier 1");
    assert.equal((await (await post({ name: "Tier 1", path: "/applications", query: "criticality=Tier+1&sort=-risk" })).json()).id, saved.id);
    await post({ name: "Tier 1", path: "/landscape", query: "criticality=Tier+1" });
    assert.deepEqual((await list("?path=/applications")).map((v: { query: string }) => v.query), ["criticality=Tier+1&sort=-risk"]);
    assert.equal((await list()).length, 2);

    const remove = (id: string) => view.DELETE(new Request("http://localhost/x", { method: "DELETE" }), { params: Promise.resolve({ id }) });
    assert.deepEqual([(await remove(saved.id)).status, (await remove(saved.id)).status, (await remove("nonsense")).status], [204, 404, 404]);
  });

  it("only point to pages of the app", async () => {
    for (const path of ["https://example.com", "//example.com", "/a/../b", "javascript:alert(1)", "applications", "/applications?x=1"]) {
      assert.equal((await post({ name: "x", path, query: "" })).status, 422, path);
    }
  });
});
