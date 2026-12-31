import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;
for (const name of ["BASIC_AUTH_PASSWORD", "ADMIN_EMAIL", "ADMIN_PASSWORD"]) delete process.env[name];
process.env.MCP_READ_TOKEN = "read-only-token";
process.env.MCP_TOKEN = "editor-token";

const { getDb } = await import("../src/lib/db/client");
const { handleMcpRequest } = await import("../src/lib/mcp/http");
const { createRecord, deleteRecord, listRecords, updateRecord } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { onDataChange } = await import("../src/lib/events");
const { notifyClients } = await import("../src/lib/mcp/resources");
const { connectionFlows, connectionItems, connections } = await import("../src/lib/db/schema");
import type { ResourceKey } from "../src/lib/api/resources";
import type { ItemKind } from "../src/lib/connections/types";

/** Shop calls Billing; Billing sends through the Broker to Mailing (SaaS) today, and to Archive in the target landscape. */
describe("flows for MCP clients", () => {
  const id: Record<string, string> = {};
  let reader: Client, editor: Client;
  const connect = async (token: string) => {
    const connected = new Client({ name: "test", version: "1.0.0" });
    await connected.connect(new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), { fetch: (url, init) => handleMcpRequest(new Request(url, init)), requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return connected;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (name: string, args: Record<string, unknown> = {}, client = reader): Promise<any> => {
    const { content, structuredContent, isError } = await client.callTool({ name, arguments: args });
    if (isError && !structuredContent) throw new Error((content as { text: string }[])[0].text);
    return structuredContent;
  };
  const names = (rows: { name: string }[]) => rows.map((row) => row.name);
  const add = async (key: ResourceKey, name: string, row: object) => (id[name] = String((await createRecord(await getDb(), key, { name, ...row }, SYSTEM)).id));

  before(async () => {
    const db = await getDb();
    for (const [name, more] of [["Shop", {}], ["Billing", {}], ["Broker", {}], ["Mailing", { hostingModel: "SaaS", architectureState: "As-Is" }], ["Archive", { architectureState: "To-Be" }]] as const) await add("application", name, { businessDomain: "Sales", hostingModel: "Cloud", ...more });
    const iface = (name: string, source: string, target: string, row: object = {}) => add("interface", name, { sourceApplicationId: id[source], targetApplicationId: id[target], ...row });
    await iface("Invoice API", "Shop", "Billing");
    await iface("Mails", "Billing", "Mailing", { viaApplicationId: id.Broker });
    await iface("Filing", "Billing", "Archive", { architectureState: "To-Be" });
    await iface("Lost", "Mailing", "Archive");
    await add("dataObject", "Invoice", { classification: "Confidential" });
    await add("dataObject", "Customer", { classification: "Internal", personalData: true });
    await add("flow", "Order to cash", { trigger: "A customer orders", owner: "Finance", description: "Until the money is there" });
    await add("flow", "Archiving", { trigger: "Every night at 2" });
    const step = (name: string, position: number, row: object, flow = "Order to cash") => add("flowStep", name, { flowId: id[flow], position, ...row });
    await step("File it", 4, { interfaceId: id.Filing, dataObjectId: id.Invoice });
    await step("Ask for the invoice", 1, { interfaceId: id["Invoice API"] });
    await step("Get the invoice", 2, { interfaceId: id["Invoice API"], dataObjectId: id.Invoice, direction: "Target to source", notes: "as PDF" });
    await step("Send a mail", 3, { interfaceId: id.Mails, dataObjectId: id.Customer });
    await step("Book it", 3, { applicationId: id.Billing, dataObjectId: id.Invoice });
    await step("Never", 5, { interfaceId: id.Lost });
    await step("Clean up", 1, { applicationId: id.Archive }, "Archiving");

    const [{ id: connectionId }] = await db.insert(connections).values({ kind: "grafana", name: "Traces", url: "https://grafana.example.com", token: "sealed-token" }).returning();
    const item = async (kind: ItemKind, name: string, record: string) =>
      (await db.insert(connectionItems).values({ connectionId, kind, name, externalId: `${kind}:${name}`, decision: "linked", recordId: id[record], snapshot: { facts: {}, technologies: [], unresolved: [], runsOn: [] } }).returning())[0].id;
    await db.insert(connectionFlows).values({ connectionId, fromItemId: await item("telemetry", "shop-web", "Shop"), toItemId: await item("host", "billing.example.com", "Billing"), evidence: "traces", calls: 42 });
    // A read-only token is enough to read flows.
    [reader, editor] = [await connect("read-only-token"), await connect("editor-token")];
  });
  after(async () => {
    await reader.close();
    await editor.close();
    await (await globalThis.__horizonDb)?.close();
  });

  it("list_flows names what a flow goes through and who gets data outside", async () => {
    const { items } = await call("list_flows");
    assert.deepEqual(items, [
      { id: id.Archiving, name: "Archiving", trigger: "Every night at 2", applications: [], classification: null, personalData: false, externalRecipients: [], stepCount: 0, missingStepCount: 1 },
      { id: id["Order to cash"], name: "Order to cash", trigger: "A customer orders", applications: ["Shop", "Billing", "Broker", "Mailing"], classification: "Confidential", personalData: true, externalRecipients: ["Mailing"], stepCount: 4, missingStepCount: 2 },
    ]);
    const [, planned] = (await call("list_flows", { state: "to-be" })).items;
    assert.deepEqual([planned.applications, planned.personalData, planned.externalRecipients, planned.stepCount, planned.missingStepCount], [["Shop", "Billing", "Archive"], false, [], 4, 2]);

    const found = async (args: Record<string, unknown>) => names((await call("list_flows", args)).items);
    assert.deepEqual(await found({ application: "broker" }), ["Order to cash"], "what only passes data on counts");
    assert.deepEqual([await found({ application: "Archive" }), await found({ application: "Archive", state: "to-be" })], [[], ["Archiving", "Order to cash"]]);
    assert.deepEqual([await found({ classification: "Confidential" }), await found({ classification: "Internal" })], [["Order to cash"], []]);
    assert.deepEqual([await found({ personalData: true }), await found({ external: false }), await found({ external: true, state: "to-be" })], [["Order to cash"], ["Archiving"], []]);
    assert.deepEqual([await found({ query: "customer orders" }), await found({ query: "clean" })], [["Order to cash"], ["Archiving"]]);
    await assert.rejects(call("list_flows", { application: "Shopp" }), /Did you mean: Shop/);
  });

  it("get_flow tells the steps in order, in the direction of the data", async () => {
    const flow = await call("get_flow", { flow: "order to cash" });
    assert.deepEqual([flow.name, flow.trigger, flow.owner, flow.description, flow.state, flow.dataObjects], ["Order to cash", "A customer orders", "Finance", "Until the money is there", "as-is", ["Customer", "Invoice"]]);
    type Step = Record<string, unknown> & { dataObject: { name: string } | null };
    assert.deepEqual(flow.steps.map((s: Step) => [s.number, s.name, s.from, s.to, s.viaApplication, s.interface, s.dataObject?.name ?? null, s.observed]), [
      ["1", "Ask for the invoice", "Shop", "Billing", null, "Invoice API", null, "seen"],
      ["2", "Get the invoice", "Billing", "Shop", null, "Invoice API", "Invoice", "seen"],
      ["3a", "Send a mail", "Billing", "Mailing", "Broker", "Mails", "Customer", "not checked"],
      ["3b", "Book it", "Billing", "Billing", null, null, "Invoice", null],
    ]);
    assert.deepEqual(flow.steps[1], {
      ...{ number: "2", id: id["Get the invoice"], position: 2, name: "Get the invoice", from: "Billing", to: "Shop", viaApplication: null, interface: "Invoice API", interfaceId: id["Invoice API"] },
      ...{ direction: "Target to source", dataObject: { id: id.Invoice, name: "Invoice", classification: "Confidential", personalData: false }, notes: "as PDF", observed: "seen" },
    });
    assert.deepEqual(flow.missingSteps.map((s: Step) => [s.id, s.name, s.from, s.to, s.existsIn]), [[id["File it"], "File it", "Billing", "Archive", "to-be"], [id.Never, "Never", "Mailing", "Archive", null]], "named, not left out");
    const planned = await call("get_flow", { flow: id["Order to cash"], state: "to-be" });
    assert.deepEqual([planned.steps.map((s: Step) => `${s.number} ${s.name}`), planned.missingSteps.map((s: Step) => [s.name, s.existsIn])], [["1 Ask for the invoice", "2 Get the invoice", "3 Book it", "4 File it"], [["Send a mail", "as-is"], ["Never", null]]]);
    assert.ok(!JSON.stringify(flow).includes("sealed-token"));
    await assert.rejects(call("get_flow", { flow: "Order" }), /No flow found for "Order"\. Did you mean: Order to cash/);
  });

  it("get_interface and get_application name the flows that go through, search finds them", async () => {
    assert.deepEqual((await call("get_interface", { interface: "Invoice API" })).flows, [{ id: id["Order to cash"], name: "Order to cash", steps: ["Ask for the invoice", "Get the invoice"] }]);
    const through = async (application: string) => (await call("get_application", { application })).flows.map((f: { name: string; steps: string[] }) => [f.name, ...f.steps]);
    assert.deepEqual(await through("Broker"), [["Order to cash", "Send a mail"]]);
    assert.deepEqual(await through("Archive"), [["Archiving", "Clean up"], ["Order to cash", "File it", "Never"]]);
    const hits = async (query: string) => (await call("search", { query })).items.map((h: { type: string; name: string }) => [h.type, h.name]);
    assert.deepEqual([await hits("every night"), await hits("send a mail")], [[["flow", "Archiving"]], [["flow", "Order to cash"]]]);
  });

  it("analyze_impact says which flows stop", async () => {
    const { flows, items, total } = await call("analyze_impact", { application: "Mailing", limit: 1 });
    assert.deepEqual([total, items.length, flows], [2, 1, [{ id: id["Order to cash"], name: "Order to cash", certain: true, step: { id: id["Send a mail"], number: "3a", name: "Send a mail" }, application: { id: id.Mailing, name: "Mailing" } }]]);
    assert.deepEqual(names((await call("analyze_impact", { application: "Archive" })).flows), ["Archiving", "Order to cash"], "in the target landscape, the only one it is in");
  });

  it("writes flows with steps, by name and in one import", async () => {
    const made = await call("create_flow", { name: "Returns", trigger: "Goods come back" }, editor);
    assert.deepEqual([made.created.name, made.created.trigger], ["Returns", "Goods come back"]);
    const { created } = await call("create_flow_step", { flow: "Returns", name: "Refund", position: 2, interface: "Invoice API", dataObject: "Invoice" }, editor);
    assert.deepEqual([created.flow, created.interface, created.dataObject, created.application], ["Returns", "Invoice API", "Invoice", null]);
    await assert.rejects(call("create_flow_step", { flow: "Returns", name: "X", interface: "Invoice API", application: "Shop" }, editor), /application: A step goes over an interface or happens in one application, not both/);
    await assert.rejects(call("create_flow_step", { flow: "Returns", name: "X" }, editor), /interface: Choose the interface/);
    // Without a position a step goes to the end. Nobody has to know which one that is.
    const { created: last } = await call("create_flow_step", { flow: "Returns", name: "Thank the customer", application: "Shop" }, editor);
    assert.equal(last.position, 3);
    await call("delete_record", { collection: "flow-steps", record: last.id, confirm: true }, editor);
    const { updated } = await call("update_flow_step", { record: created.id, direction: "Both ways", dataObject: null }, editor);
    assert.deepEqual([updated.direction, updated.dataObject, updated.position], ["Both ways", null, 2]);

    const data = { "flow-steps": [{ flow: "Returns", name: "Check the goods", application: "Shop", position: 1 }, { flow: "Exchange", name: "Swap", interface: "Invoice API", position: 1 }], flows: [{ name: "Exchange" }] };
    assert.equal((await call("import_records", { data }, editor)).applied, false, "a dry run first");
    assert.equal((await call("import_records", { data, dryRun: false }, editor)).applied, true);
    const again = await call("import_records", { data, dryRun: false }, editor);
    assert.deepEqual(again.summary, { flow: { created: 0, updated: 0, unchanged: 1 }, flowStep: { created: 0, updated: 0, unchanged: 2 } });
    assert.deepEqual((await call("get_flow", { flow: "Returns" })).steps.map((s: { number: string; name: string }) => `${s.number} ${s.name}`), ["1 Check the goods", "2 Refund"]);

    const preview = await call("delete_record", { collection: "interfaces", record: "Invoice API" }, editor);
    assert.deepEqual(preview.alsoDeleted["flow-steps"].records.sort(), ["Exchange: Swap", "Order to cash: Ask for the invoice", "Order to cash: Get the invoice", "Returns: Refund"], "a step says little without its flow");
    assert.deepEqual((await call("delete_record", { collection: "data-objects", record: "Customer" }, editor)).unlinked, { "flow-steps": { count: 1, records: ["Order to cash: Send a mail"] } });
    for (const name of ["Returns", "Exchange"]) await call("delete_record", { collection: "flows", record: name, confirm: true }, editor);
    assert.equal((await listRecords(await getDb(), "flowStep")).length, 7);
  });

  it("reports a changed step for its flow, its interface and every application it goes through", async () => {
    const db = await getDb();
    const uris = new Map(Object.entries(id).flatMap(([name, value]) => ["applications", "interfaces", "flows"].map((slug) => [`horizon://${slug}/${value}`, `${slug} ${name}`])));
    let reported = new Set<string>();
    onDataChange("test", (change) => notifyClients(change, { listChanged: () => {}, updated: (uri) => void reported.add(uris.get(uri) ?? uri) }));
    const after = async (work: Promise<unknown>) => {
      reported = new Set();
      const row = (await work) as { id: string };
      return [String(row.id), [...reported].filter((uri) => !uri.startsWith("horizon://")).sort(), reported.has("horizon://export/flow-steps")] as const;
    };
    const flow = "flows Order to cash";
    const [mail, onCreate, exported] = await after(createRecord(db, "flowStep", { flowId: id["Order to cash"], name: "Remind", position: 9, interfaceId: id.Mails }, SYSTEM));
    assert.deepEqual([onCreate, exported], [["applications Billing", "applications Broker", "applications Mailing", flow, "interfaces Mails"], true]);
    assert.deepEqual((await after(updateRecord(db, "flowStep", mail, { interfaceId: id["Invoice API"] }, SYSTEM)))[1], ["applications Billing", "applications Broker", "applications Mailing", "applications Shop", flow, "interfaces Invoice API", "interfaces Mails"], "before and after");
    assert.deepEqual((await after(updateRecord(db, "flowStep", mail, { interfaceId: null, applicationId: id.Shop }, SYSTEM)))[1], ["applications Billing", "applications Shop", flow, "interfaces Invoice API"]);
    assert.deepEqual((await after(deleteRecord(db, "flowStep", mail, SYSTEM)))[1], ["applications Shop", flow]);
    // A flow takes its steps along, and an interface those that go over it.
    assert.deepEqual((await after(deleteRecord(db, "flow", id.Archiving, SYSTEM)))[1], ["applications Archive", "flows Archiving"]);
    assert.deepEqual((await after(deleteRecord(db, "interface", id.Mails, SYSTEM)))[1], ["applications Billing", "applications Broker", "applications Mailing", flow, "interfaces Mails"]);
  });
});
