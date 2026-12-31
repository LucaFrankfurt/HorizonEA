import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;
for (const name of ["BASIC_AUTH_PASSWORD", "MCP_TOKEN", "ADMIN_EMAIL", "ADMIN_PASSWORD"]) delete process.env[name];
process.env.MCP_READ_TOKEN = "read-only-token";
process.env.MCP_TOKEN = "editor-token";

const { getDb } = await import("../src/lib/db/client");
const { handleMcpRequest } = await import("../src/lib/mcp/http");
const { createRecord, deleteRecord, updateRecord } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { onDataChange } = await import("../src/lib/events");
const { notifyClients } = await import("../src/lib/mcp/resources");
const { connectionFlows, connectionItems, connections } = await import("../src/lib/db/schema");
import type { ResourceKey } from "../src/lib/api/resources";
import type { ItemKind } from "../src/lib/connections/types";

describe("data flows for MCP clients", () => {
  const id: Record<string, string> = {};
  let client: Client;
  const connect = async (token: string) => {
    const connected = new Client({ name: "test", version: "1.0.0" });
    await connected.connect(new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), { fetch: (url, init) => handleMcpRequest(new Request(url, init)), requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return connected;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => (await client.callTool({ name, arguments: args })).structuredContent;

  before(async () => {
    const db = await getDb();
    const add = async (key: ResourceKey, name: string, row: object) => (id[name] = String((await createRecord(db, key, { name, ...row }, SYSTEM)).id));
    const link = async (key: ResourceKey, row: object) => String((await createRecord(db, key, { ...row }, SYSTEM)).id);
    for (const [name, hostingModel] of [["Shop", "Cloud"], ["Billing", "Cloud"], ["Mailing", "SaaS"], ["CDN", "SaaS"], ["Archive", "On-Premises"]]) await add("application", name, { businessDomain: "Sales", hostingModel });
    await add("asset", "web-1", { assetType: "Server", location: "Berlin" });
    await add("asset", "web-2", { assetType: "Server", location: "Paris" });
    await link("applicationAsset", { applicationId: id.Billing, assetId: id["web-1"], address: "https://billing.example.com", entryApplicationId: id.CDN, architectureState: "As-Is" });
    await link("applicationAsset", { applicationId: id.Billing, assetId: id["web-2"], address: "https://billing.example.com", architectureState: "To-Be" });
    const iface = (name: string, source: string, target: string, row: object = {}) => add("interface", name, { sourceApplicationId: id[source], targetApplicationId: id[target], ...row });
    await iface("Invoice lookup", "Shop", "Billing");
    await iface("Newsletter", "Shop", "Mailing");
    await iface("Yearly archive", "Billing", "Archive", { architectureState: "To-Be" });
    await add("dataObject", "Invoice", { classification: "Confidential", leadingApplicationId: id.Billing });
    await add("dataObject", "Customer", { personalData: true });
    id.link = await link("interfaceDataObject", { interfaceId: id["Invoice lookup"], dataObjectId: id.Invoice, direction: "Target to source", notes: "open ones" });
    await link("interfaceDataObject", { interfaceId: id["Yearly archive"], dataObjectId: id.Invoice });
    await link("interfaceDataObject", { interfaceId: id.Newsletter, dataObjectId: id.Customer });

    const [{ id: connectionId }] = await db.insert(connections).values({ kind: "grafana", name: "Traces", url: "https://grafana.example.com", token: "sealed-token" }).returning();
    const item = async (kind: ItemKind, name: string, record: string) =>
      (await db.insert(connectionItems).values({ connectionId, kind, name, externalId: `${kind}:${name}`, decision: "linked", recordId: id[record], snapshot: { facts: {}, technologies: [], unresolved: [], runsOn: [] } }).returning())[0].id;
    await db.insert(connectionFlows).values({ connectionId, fromItemId: await item("telemetry", "shop-web", "Shop"), toItemId: await item("host", "billing.example.com", "Billing"), evidence: "traces", protocol: "https", detail: "BILLING_URL", calls: 42 });

    // A read-only token is enough: nearly everything here only reads.
    client = await connect("read-only-token");
  });
  after(async () => {
    await client.close();
    await (await globalThis.__horizonDb)?.close();
  });

  it("get_interface tells what flows, how it runs and what was seen", async () => {
    const found = await call("get_interface", { interface: "invoice lookup" });
    assert.deepEqual(found.dataObjects, [{ linkId: id.link, id: id.Invoice, name: "Invoice", classification: "Confidential", personalData: false, direction: "Target to source", notes: "open ones" }]);

    // Billing moves from web-1 to web-2: in each landscape it is certain where it answers.
    assert.deepEqual(
      found.paths.map((p: { architectureState: string; environment: string; certain: boolean; from: { asset: null }; to: Record<string, unknown> }) => [p.architectureState, p.environment, p.certain, p.from.asset, p.to.asset, p.to.location, p.to.entryApplication, p.to.addresses]),
      [
        ["As-Is", "Prod", true, null, "web-1", "Berlin", "CDN", ["https://billing.example.com"]],
        ["To-Be", "Prod", true, null, "web-2", "Paris", null, ["https://billing.example.com"]],
      ],
    );

    assert.deepEqual([found.observed.status, found.observed.callsPerDay], ["seen", 42]);
    const [evidence] = found.observed.evidence;
    assert.deepEqual([evidence.connection, evidence.from, evidence.to, evidence.evidence, evidence.callsPerDay], ["Traces", "shop-web", "billing.example.com", "traces", 42]);
    assert.ok(!JSON.stringify(found).includes("sealed-token"));
    assert.ok(!JSON.stringify(found).includes("BILLING_URL"), "names of environment variables are for editors");
    const editor = await connect("editor-token");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { structuredContent } = (await editor.callTool({ name: "get_interface", arguments: { interface: "invoice lookup" } })) as any;
    assert.equal(structuredContent.observed.evidence[0].foundIn, "BILLING_URL");
    await editor.close();
  });

  it("get_interface is as certain about the way of today as the pages when a second place is only planned", async () => {
    const db = await getDb();
    const links = [];
    for (const place of [{ assetId: id["web-1"] }, { assetId: id["web-2"], architectureState: "To-Be" }]) links.push(await createRecord(db, "applicationAsset", { applicationId: id.Archive, ...place }, SYSTEM));
    const { id: nightly } = await createRecord(db, "interface", { name: "Nightly", sourceApplicationId: id.Shop, targetApplicationId: id.Archive }, SYSTEM);
    const { paths } = await call("get_interface", { interface: "Nightly" });
    assert.deepEqual(paths.map((p: { architectureState: string; certain: boolean; to: { asset: string } }) => [p.architectureState, p.to.asset, p.certain]), [["As-Is", "web-1", true], ["To-Be", "web-1", false], ["To-Be", "web-2", false]]);
    await deleteRecord(db, "interface", String(nightly), SYSTEM);
    for (const link of links) await deleteRecord(db, "applicationAsset", String(link.id), SYSTEM);
  });

  it("get_interface names a SaaS and what is not known", async () => {
    const found = await call("get_interface", { interface: id.Newsletter });
    assert.deepEqual([found.paths, found.observed.status, found.observed.evidence], [[], "not seen", []]);
    const planned = await call("get_interface", { interface: "Yearly archive" });
    // Only the landscape it exists in counts.
    assert.deepEqual(planned.paths.map((p: { architectureState: string; from: { asset: string }; to: { asset: null; external: boolean } }) => [p.architectureState, p.from.asset, p.to.asset, p.to.external]), [["To-Be", "web-2", null, false]]);
    assert.equal(planned.observed.status, "not checked");
  });

  it("list_data_objects names holders and who gets it outside", async () => {
    const { items } = await call("list_data_objects", {});
    assert.deepEqual(items.map((o: { name: string; externalRecipients: string[]; leadingApplication: string | null }) => [o.name, o.leadingApplication, o.externalRecipients]), [["Customer", null, ["Mailing"]], ["Invoice", "Billing", []]]);
    // A row of a list has names only, so that many holders and interfaces do not fill the answer.
    assert.deepEqual([items[1].sends, items[1].receives, items[1].interfaces, items[1].holders], [["Billing"], ["Shop"], ["Invoice lookup"], undefined]);
    const names = async (args: object) => (await call("list_data_objects", { ...args })).items.map((o: { name: string }) => o.name);
    assert.deepEqual(await names({ external: true }), ["Customer"]);
    assert.deepEqual(await names({ external: false }), ["Invoice"]);
    assert.deepEqual(await names({ personalData: true }), ["Customer"]);
    assert.deepEqual(await names({ classification: "Confidential" }), ["Invoice"]);
    assert.deepEqual(await names({ application: "Archive" }), [], "the archive is planned");
    assert.deepEqual(await names({ application: "archive", state: "to-be" }), ["Invoice"]);
    assert.deepEqual(await names({ application: "Billing" }), ["Invoice"]);
    assert.deepEqual(await names({ query: "custom" }), ["Customer"]);
  });

  it("list_data_objects counts an interface only where both its applications exist", async () => {
    const db = await getDb();
    const plan = await createRecord(db, "application", { name: "Loyalty", businessDomain: "Sales", hostingModel: "SaaS", architectureState: "To-Be" }, SYSTEM);
    const sync = await createRecord(db, "interface", { name: "Points", sourceApplicationId: id.Billing, targetApplicationId: String(plan.id) }, SYSTEM);
    await createRecord(db, "interfaceDataObject", { interfaceId: String(sync.id), dataObjectId: id.Invoice }, SYSTEM);
    const invoice = async (state: string) => {
      const [found] = (await call("list_data_objects", { query: "invoice", state })).items;
      return [found.interfaces.includes("Points"), found.receives.includes("Loyalty"), found.externalRecipients, (await call("list_data_objects", { application: "Loyalty", state })).total];
    };
    assert.deepEqual([await invoice("as-is"), await invoice("to-be")], [[false, false, [], 0], [true, true, ["Loyalty"], 1]]);
    await deleteRecord(db, "application", String(plan.id), SYSTEM);
  });

  it("list_data_objects does not name an application as leading in a landscape without it", async () => {
    const db = await getDb();
    const old = await createRecord(db, "application", { name: "Old CRM", businessDomain: "Sales", architectureState: "As-Is" }, SYSTEM);
    await updateRecord(db, "dataObject", id.Customer, { leadingApplicationId: String(old.id) }, SYSTEM);
    const customer = async (state: string) => {
      const { items } = await call("list_data_objects", { query: "customer", state });
      return [items[0].leadingApplication, items[0].leadingApplicationInState, (await call("list_data_objects", { application: "Old CRM", state })).total];
    };
    assert.deepEqual([await customer("as-is"), await customer("to-be")], [["Old CRM", true, 1], ["Old CRM", false, 0]]);
    await deleteRecord(db, "application", String(old.id), SYSTEM);
  });

  it("get_application lists the data objects of each interface, and search finds them", async () => {
    const { interfaces } = await call("get_application", { application: "Shop" });
    assert.deepEqual(interfaces.map((i: { name: string; dataObjects: { name: string; direction: string }[] }) => [i.name, i.dataObjects.map((o) => `${o.name} ${o.direction}`)]), [
      ["Invoice lookup", ["Invoice Target to source"]],
      ["Newsletter", ["Customer Source to target"]],
    ]);
    const hits = await call("search", { query: "customer" });
    assert.deepEqual(hits.items.map((h: { type: string; name: string }) => [h.type, h.name]), [["dataObject", "Customer"]]);
  });

  it("reports every application that shows a changed link or interface", async () => {
    const db = await getDb();
    const names = new Map(Object.entries(id).map(([name, value]) => [`horizon://applications/${value}`, name]));
    let reported: string[] = [];
    onDataChange("test", (change) => notifyClients(change, { listChanged: () => {}, updated: (uri) => names.has(uri) && reported.push(names.get(uri)!) }));
    const after = async (work: Promise<unknown>) => {
      reported = [];
      const row = (await work) as { id: string };
      return [String(row.id), reported.sort()] as const;
    };
    const [carried, onCreate] = await after(createRecord(db, "interfaceDataObject", { interfaceId: id["Invoice lookup"], dataObjectId: id.Customer }, SYSTEM));
    assert.deepEqual(onCreate, ["Billing", "Shop"], "get_application lists the data objects of both ends");
    assert.deepEqual((await after(updateRecord(db, "interfaceDataObject", carried, { interfaceId: id["Yearly archive"] }, SYSTEM)))[1], ["Archive", "Billing", "Shop"], "of the interface before and after");
    assert.deepEqual((await after(deleteRecord(db, "interfaceDataObject", carried, SYSTEM)))[1], ["Archive", "Billing"]);

    const [place, onPlace] = await after(createRecord(db, "applicationAsset", { applicationId: id.Shop, assetId: id["web-1"], entryApplicationId: id.CDN }, SYSTEM));
    assert.deepEqual(onPlace, ["CDN", "Shop"]);
    assert.deepEqual((await after(updateRecord(db, "applicationAsset", place, { entryApplicationId: id.Archive }, SYSTEM)))[1], ["Archive", "CDN", "Shop"], "what stood in front and what does now");
    assert.deepEqual((await after(deleteRecord(db, "applicationAsset", place, SYSTEM)))[1], ["Archive", "Shop"]);

    await updateRecord(db, "interface", id.Newsletter, { viaApplicationId: id.CDN }, SYSTEM);
    assert.deepEqual((await after(updateRecord(db, "interface", id.Newsletter, { viaApplicationId: id.Archive }, SYSTEM)))[1], ["Archive", "CDN", "Mailing", "Shop"]);
    assert.deepEqual((await after(updateRecord(db, "interface", id.Newsletter, { viaApplicationId: null }, SYSTEM)))[1], ["Archive", "Mailing", "Shop"]);
  });
});
