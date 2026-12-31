import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

process.env.PGLITE_DATA_DIR = "memory://";
delete process.env.DATABASE_URL;
delete process.env.SEED_DEMO_DATA;
for (const name of ["BASIC_AUTH_USER", "BASIC_AUTH_PASSWORD", "MCP_TOKEN", "MCP_READ_TOKEN", "MCP_ALLOWED_ORIGINS", "MCP_ENABLED", "ADMIN_EMAIL", "ADMIN_PASSWORD", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_ALLOWED_DOMAINS", "OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"]) delete process.env[name];

const { getDb } = await import("../src/lib/db/client");
const { handleMcpRequest, recheck } = await import("../src/lib/mcp/http");
const { handleMetadataRequest } = await import("../src/lib/mcp/oauth");
const { createToken, revokeToken } = await import("../src/lib/auth/tokens");
const { seedDatabase } = await import("../src/lib/db/seed");
const { createRecord, listRecords, updateRecord } = await import("../src/lib/api/records");
const { REFERENCES, RESOURCES } = await import("../src/lib/api/resources");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { FIELD_DESCRIPTIONS } = await import("../src/lib/mcp/schemas");
const { createConnection, deleteConnection } = await import("../src/lib/connections/store");
const { readConnection } = await import("../src/lib/connections/sync");
import type { FoundTechnology } from "../src/lib/connections/types";

type Json = Record<string, unknown>;
const URL_ = "http://localhost:3000/api/mcp";

async function connect(options: { mode?: "auto" | "legacy"; headers?: Record<string, string> } = {}) {
  const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: options.mode ?? "auto" } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(URL_), {
      fetch: (url, init) => handleMcpRequest(new Request(url, init)),
      requestInit: { headers: options.headers },
    }),
  );
  return client;
}

/** Calls a tool, checks that text and structured content agree, and returns the data. */
async function call(client: Client, name: string, args: Json = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text: string }[])[0].text;
  if (res.isError && !res.structuredContent) throw new Error(text);
  assert.deepEqual(JSON.parse(text), res.structuredContent);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return res.structuredContent as any;
}

const post = (headers: Record<string, string> = {}) =>
  handleMcpRequest(
    new Request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
const toolNames = async (res: Response) => {
  const body = await res.text();
  const message = JSON.parse(body.startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
  return (message.result.tools as { name: string }[]).map((tool) => tool.name);
};

describe("MCP server", () => {
  let client: Client;
  before(async () => {
    client = await connect();
  });
  after(async () => {
    await client.close();
    await (await globalThis.__horizonDb)?.close();
  });

  describe("protocol", () => {
    for (const mode of ["auto", "legacy"] as const) {
      it(`serves tools, resources and prompts to ${mode === "auto" ? "2026-07-28" : "2025-era"} clients`, async () => {
        const c = await connect({ mode });
        assert.equal(c.getNegotiatedProtocolVersion(), mode === "auto" ? "2026-07-28" : "2025-11-25");
        assert.match(c.getInstructions() ?? "", /get_portfolio_summary/);
        assert.equal(c.getServerCapabilities()?.resources?.listChanged, mode === "auto", "2025-era HTTP has no channel for it");
        assert.equal((await c.listTools()).tools.length, 58);
        assert.equal((await c.listPrompts()).prompts.length, 4);
        assert.equal((await c.listResourceTemplates()).resourceTemplates.length, 5);
        assert.equal((await call(c, "get_portfolio_summary")).kpis.totalApplications, 31);
        await c.close();
      });
    }

    it("describes every tool, argument and field", async () => {
      const { tools } = await client.listTools();
      for (const tool of tools) {
        assert.ok(tool.description && tool.annotations, tool.name);
        if (!/^(create|update)_/.test(tool.name)) continue;
        for (const [field, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
          assert.ok((schema as Json).description && !String((schema as Json).description).includes("undefined"), `${tool.name}.${field}`);
        }
      }
      for (const [key, resource] of Object.entries(RESOURCES)) {
        const references = REFERENCES[resource.key] ?? [];
        const fields = Object.keys(resource.schema.shape).map((f) => references.find((r) => r.field === f)?.label ?? f);
        assert.deepEqual(Object.keys(FIELD_DESCRIPTIONS[resource.key]).sort(), fields.sort(), key);
      }
    });

    it("marks reads as read-only and deletes as destructive", async () => {
      const { tools } = await client.listTools();
      for (const { name, annotations } of tools) {
        if (name === "read_connection") {
          // It stores what it has found, but changes no record.
          assert.deepEqual(annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
          continue;
        }
        const reads = /^(get|list|search|compare|analyze)/.test(name);
        assert.equal(annotations?.readOnlyHint, reads, name);
        if (!reads) assert.equal(annotations?.destructiveHint, !name.startsWith("create_"), name);
        if (!reads) assert.equal(annotations?.idempotentHint, /^(update|delete|import|apply)_/.test(name), name);
      }
    });
  });

  describe("read tools", () => {
    it("filters and pages lists", async () => {
      const first = await call(client, "list_applications", { limit: 10 });
      assert.deepEqual([first.total, first.returned, first.nextOffset], [31, 10, 10]);
      const last = await call(client, "list_applications", { limit: 10, offset: 30 });
      assert.deepEqual([last.returned, last.nextOffset], [1, null]);
      const risky = await call(client, "list_applications", { minRiskLevel: "critical", sortBy: "risk", limit: 200 });
      assert.ok(risky.total > 0 && risky.items.every((a: Json) => a.riskLevel === "critical"));
      assert.deepEqual(risky.items.map((a: { riskScore: number }) => a.riskScore), risky.items.map((a: { riskScore: number }) => a.riskScore).sort((a: number, b: number) => b - a));
    });

    it("returns one record by name or id with everything linked to it", async () => {
      const app = await call(client, "get_application", { application: "sap ecc 6.0" });
      assert.equal(app.name, "SAP ECC 6.0");
      assert.ok(app.technologies.length && app.interfaces.length && app.risk.findings.length);
      assert.deepEqual(await call(client, "get_application", { application: app.id }), app);
      const tech = await call(client, "get_technology", { technology: app.technologies[0].name });
      assert.ok(tech.applications.some((a: Json) => a.id === app.id && a.linkId === app.technologies[0].linkId));
    });

    it("says where an application runs and where the other end of its interfaces is", async () => {
      const db = await getDb();
      const make = async (key: "application" | "asset" | "interface" | "applicationAsset", data: Json) => String((await createRecord(db, key, data, SYSTEM)).id);
      const [shop, billing, cdn, broker] = await Promise.all(["Place Shop", "Place Billing", "Place CDN", "Place Broker"].map((name) => make("application", { name, businessDomain: "Test" })));
      const [web, data] = [await make("asset", { name: "place-web", assetType: "Server", location: "Falkenstein" }), await make("asset", { name: "place-data", assetType: "Server" })];
      const linkId = await make("applicationAsset", { applicationId: shop, assetId: web, address: "https://shop.example.com", entryApplicationId: cdn, role: "Application server" });
      await make("applicationAsset", { applicationId: shop, assetId: web, environment: "Staging" });
      await make("applicationAsset", { applicationId: billing, assetId: data, architectureState: "As-Is", address: "billing.internal:8080" });
      await make("interface", { name: "Place flow", sourceApplicationId: shop, targetApplicationId: billing, viaApplicationId: broker });
      const app = await call(client, "get_application", { application: "Place Shop" });
      assert.deepEqual(app.assets, [
        { linkId, id: web, name: "place-web", assetType: "Server", location: "Falkenstein", eolDate: null, environment: "Prod", role: "Application server", addresses: ["https://shop.example.com"], proxy: null, entryApplication: "Place CDN", architectureState: "Both", source: "entered" },
        { ...app.assets[1], environment: "Staging", role: null, addresses: [], entryApplication: null },
      ]);
      assert.equal(app.interfaces[0].viaApplication, "Place Broker");
      assert.deepEqual(app.interfaces[0].partnerRunsOn, [{ environment: "Prod", asset: "place-data", addresses: ["billing.internal:8080"], architectureState: "As-Is" }]);
      const host = await call(client, "get_asset", { asset: "place-web" });
      assert.deepEqual([host.applicationCount, host.applications.map((a: Json) => [a.name, a.environment, a.addresses])], [1, [["Place Shop", "Prod", ["https://shop.example.com"]], ["Place Shop", "Staging", []]]], "one application in two environments");
      assert.equal((await call(client, "list_assets", { query: "place-web" })).items[0].applicationCount, 1);
      // A platform is one reason, in however many environments the application runs on it.
      await call(client, "create_technology", { name: "Place OS", category: "Operating System" });
      await call(client, "update_asset", { record: "place-web", operatingSystem: "Place OS" });
      assert.deepEqual((await call(client, "get_technology", { technology: "Place OS" })).applications.map((a: Json) => [a.name, a.usage]), [["Place Shop", ["platform of place-web"]]]);
      await call(client, "delete_record", { collection: "technologies", record: "Place OS", confirm: true });
      // The same place once more is refused; a changed asset can still make two of them, and then both are named.
      await assert.rejects(call(client, "create_application_asset", { application: "Place Shop", asset: "place-web", environment: "Prod" }), /already linked to this IT asset in this environment/);
      await call(client, "update_asset", { record: "place-web", environment: "Staging" });
      const [both, ...others] = (await call(client, "get_application", { application: "Place Shop" })).assets;
      assert.deepEqual([both.environment, both.linkId, both.furtherLinkIds, others.length], ["Staging", app.assets[1].linkId, [linkId], 0]);
      await call(client, "update_asset", { record: "place-web", environment: "Prod" });
      const { items } = await call(client, "analyze_impact", { application: "Place CDN" });
      assert.deepEqual(items.map((a: Json) => [a.name, a.certain, (a.path as Json[])[0].via]), [["Place Shop", true, "entry"]]);
      for (const id of [shop, billing, cdn, broker]) await call(client, "delete_record", { collection: "applications", record: id, confirm: true });
      for (const id of [web, data]) await call(client, "delete_record", { collection: "assets", record: id, confirm: true });
    });

    it("analyses the impact of an application, asset or technology by name", async () => {
      const sap = await call(client, "analyze_impact", { application: "SAP ECC 6.0", limit: 5 });
      assert.deepEqual([sap.start.name, sap.state, sap.total, sap.returned, sap.nextOffset], ["SAP ECC 6.0", "As-Is", 12, 5, 5]);
      assert.ok(sap.items.every((a: Json) => a.distance === 1 && a.certain && (a.path as Json[]).length === 1));
      const kafka = await call(client, "analyze_impact", { technology: "Apache Kafka", architectureState: "To-Be" });
      assert.ok(kafka.items.some((a: Json) => a.name === "Event Streaming Platform"));
      await assert.rejects(call(client, "analyze_impact", { application: "SAP ECC 6.0", asset: "EKS-PROD-01" }), /exactly one/);
      await assert.rejects(call(client, "analyze_impact"), /exactly one/);
      await assert.rejects(call(client, "analyze_impact", { asset: "Nope" }), /No asset found/);
    });

    it("explains lookups that fail", async () => {
      await assert.rejects(call(client, "get_application", { application: "SAP" }), /No application found for "SAP"\. Did you mean: .*SAP ECC 6\.0/);
      await assert.rejects(call(client, "list_applications", { businessDomain: "Nope" }), /Known domains: .*Finance/);
      await assert.rejects(call(client, "list_applications", { criticality: "Tier 9" }), /criticality/);
    });

    it("searches across collections and reports on EOL, risk and delta", async () => {
      const hits = await call(client, "search", { query: "postgresql" });
      assert.equal(hits.items[0].type, "technology");
      const eol = await call(client, "get_eol_report", { months: 24, includePast: false });
      assert.ok(eol.total > 0 && eol.items.every((e: { date: string }) => e.date >= eol.today && e.date <= eol.until));
      const risk = await call(client, "get_risk_report", { minLevel: "high" });
      assert.equal(risk.total, risk.levels.critical + risk.levels.high);
      const delta = await call(client, "compare_states");
      const { applications } = delta;
      assert.equal(applications.new.length + applications.removed.length + applications.modified.length + applications.unchangedCount, 30);
      assert.ok(!applications.removed.some((app: { name: string }) => app.name === "Legacy Intranet"), "retired applications are gone already");
    });
  });

  describe("regressions found in review", () => {
    const tech = (name: string, version = "") => call(client, "create_technology", { name, version, category: "Database" });
    const remove = (collection: string, record: string) => call(client, "delete_record", { collection, record, confirm: true });

    it("never writes to a similar record when the exact one is gone", async () => {
      await tech("Zeta");
      await tech("Zeta", "7");
      await remove("technologies", "Zeta");
      await assert.rejects(remove("technologies", "Zeta"), /No technology found for "Zeta"\. Did you mean: Zeta 7\?/);
      await assert.rejects(call(client, "update_technology", { record: "Zeta", vendor: "X" }), /No technology found/);
      assert.equal((await call(client, "get_technology", { technology: "Zeta" })).version, "7", "reads may use the name alone");
      await remove("technologies", "Zeta 7");
    });

    it("lets identical labels be told apart by id, and clears a version", async () => {
      const { created } = await tech("Zeta", "4");
      await tech("Zeta 4");
      await assert.rejects(call(client, "get_technology", { technology: "Zeta 4" }), new RegExp(`matches 2 technologies: .*id ${created.id}`));
      await call(client, "update_technology", { record: created.id, version: null });
      assert.equal((await call(client, "get_technology", { technology: created.id })).version, "");
      await remove("technologies", "Zeta");
      await remove("technologies", "Zeta 4");
    });

    it("rejects unknown and oversized arguments instead of ignoring them", async () => {
      await assert.rejects(call(client, "get_eol_report", { criticality: "Tier 1" }), /criticality/);
      await assert.rejects(call(client, "delete_record", { collection: "applications", record: "SAP ECC 6.0", confirm: true, dryRun: true }), /dryRun/);
      assert.equal((await call(client, "get_application", { application: "SAP ECC 6.0" })).name, "SAP ECC 6.0");
      await assert.rejects(call(client, "search", { query: "e ".repeat(5000) }), /200/);
      await assert.rejects(call(client, "create_initiative", { name: "X", strategy: "Retire", budget: "450000" }), /budget: .*expected number/);
    });

    it("finds impossible values in the dry run and names the row and the tool's field", async () => {
      const issues = async (data: Json) => {
        const res = await client.callTool({ name: "import_records", arguments: { data } });
        return (res.structuredContent as { errors: { row: number; issues: Json }[] }).errors;
      };
      assert.deepEqual(await issues({ initiatives: [{ name: "X", strategy: "Retire", targetDate: "2027-02-30" }] }), [
        { resource: "initiatives", row: 1, issues: { targetDate: "This date does not exist" } },
      ]);
      assert.deepEqual((await issues({ interfaces: [{ name: "X", sourceApplication: "SAP ECC 6.0" }] }))[0].issues, { targetApplication: "Required (name or id)" });
      await assert.rejects(call(client, "import_records", { data: {} }), /Nothing to import/);
      await assert.rejects(call(client, "update_application", { record: "SAP ECC 6.0", goLiveDate: "2027-02-30" }), /goLiveDate: This date does not exist/);
    });

    it("accepts ids and unversioned names as references in imports", async () => {
      const sap = await call(client, "get_application", { application: "SAP ECC 6.0" });
      await tech("Zeta");
      await tech("Zeta", "7");
      const link = { application: sap.id, technology: "Zeta" };
      assert.equal((await call(client, "import_records", { data: { "application-technologies": [link] }, dryRun: false })).applied, true);
      const linked = (await call(client, "get_technology", { technology: "Zeta" })).applications;
      assert.deepEqual(linked.map((a: Json) => a.name), ["SAP ECC 6.0"]);
      const preview = await call(client, "delete_record", { collection: "application-technologies", record: linked[0].linkId });
      assert.equal(preview.record.name, "SAP ECC 6.0 → Zeta");
      await remove("technologies", "Zeta");
      await remove("technologies", "Zeta 7");
    });

    it("says why an initiative covers an application, and hides no gap", async () => {
      const { created } = await call(client, "create_application", { name: "Old Portal", businessDomain: "Test", lifecycleStatus: "Phase-Out", architectureState: "As-Is" });
      await call(client, "create_application_technology", { application: "Old Portal", technology: ".NET Framework 4.6.1" });
      const { initiatives } = await call(client, "get_application", { application: "Old Portal" });
      assert.ok(initiatives.length && initiatives.every((i: { via: string }) => i.via === "technology .NET Framework 4.6.1"));
      const { applications } = await call(client, "compare_states", { businessDomain: "Test" });
      assert.deepEqual(applications.removed.map((a: Json) => a.initiatives), [[]], "nothing decommissions it");
      const all = await call(client, "compare_states");
      assert.ok(all.applications.modified.every((a: { initiatives: string[] }) => a.initiatives.length), "every modification is explained");
      await remove("applications", created.id);
    });

    it("hides internals and logs once when the database fails", async () => {
      const db = await getDb();
      const logged: unknown[] = [];
      const original = console.error;
      await db.execute("alter table applications rename column owner to owner_x");
      console.error = (...args: unknown[]) => void logged.push(args);
      try {
        for (const request of [
          () => client.listResources(),
          () => client.getPrompt({ name: "assess_application", arguments: { application: "SAP" } }),
          () => client.complete({ ref: { type: "ref/prompt", name: "assess_application" }, argument: { name: "application", value: "s" } }),
          () => call(client, "list_applications"),
        ]) {
          await assert.rejects(request(), (error: Error) => /Unexpected server error/.test(error.message) && !/select/i.test(error.message));
        }
      } finally {
        console.error = original;
        await db.execute("alter table applications rename column owner_x to owner");
      }
      assert.equal(logged.length, 4);
    });
  });

  describe("write tools", () => {
    it("creates, updates, links and deletes with references by name", async () => {
      const { created } = await call(client, "create_application", { name: "Pricing Engine", businessDomain: "Finance", architectureState: "To-Be" });
      assert.equal(created.criticality, "Tier 2", "defaults apply");
      const link = await call(client, "create_application_technology", { application: "Pricing Engine", technology: "PostgreSQL 17", usage: "Database" });
      assert.equal(link.created.technology, "PostgreSQL 17");
      await call(client, "create_interface", { name: "Prices", sourceApplication: "Pricing Engine", targetApplication: "SAP ECC 6.0" });

      const { updated } = await call(client, "update_application", { record: "pricing engine", owner: "Team Pricing", criticality: "Tier 1" });
      assert.deepEqual([updated.owner, updated.criticality, updated.architectureState], ["Team Pricing", "Tier 1", "To-Be"], "other fields are kept");
      assert.equal((await call(client, "update_application", { record: created.id, owner: null })).updated.owner, null);

      const preview = await call(client, "delete_record", { collection: "applications", record: "Pricing Engine" });
      assert.equal(preview.deleted, false);
      assert.deepEqual([preview.alsoDeleted.interfaces.count, preview.alsoDeleted["application-technologies"].count], [1, 1]);
      assert.equal((await call(client, "get_application", { application: "Pricing Engine" })).id, created.id, "a preview deletes nothing");
      assert.equal((await call(client, "delete_record", { collection: "applications", record: "Pricing Engine", confirm: true })).deleted, true);
      await assert.rejects(call(client, "get_application", { application: "Pricing Engine" }), /No application found/);
      assert.equal((await listRecords(await getDb(), "interface", [["q", "Prices"]])).length, 0, "the cascade ran as announced");
    });

    it("names everything a delete takes along, over all levels", async () => {
      const remove = (collection: string, record: string, confirm = true) => call(client, "delete_record", { collection, record, confirm });
      for (const name of ["Shop", "Billing", "Broker"]) await call(client, "create_application", { name, businessDomain: "Test" });
      const links = async () => (await listRecords(await getDb(), "interfaceDataObject")).length;
      const before = await links();
      await call(client, "create_data_object", { name: "Price list", leadingApplication: "Billing" });
      await call(client, "create_interface", { name: "Invoicing", sourceApplication: "Shop", targetApplication: "Billing", viaApplication: "Broker" });
      await call(client, "create_interface_data_object", { interface: "Invoicing", dataObject: "Price list", direction: "Target to source" });

      const preview = await remove("applications", "Billing", false);
      assert.deepEqual(preview.alsoDeleted, { interfaces: { count: 1, records: ["Invoicing"] }, "interface-data-objects": { count: 1, records: ["Invoicing → Price list"] } });
      assert.deepEqual(preview.unlinked, { "data-objects": { count: 1, records: ["Price list"] } });
      const broker = await remove("applications", "Broker", false);
      assert.deepEqual([broker.alsoDeleted, broker.unlinked], [{}, { interfaces: { count: 1, records: ["Invoicing"] } }]);

      const done = await remove("applications", "Billing");
      assert.deepEqual([done.alsoDeleted, done.unlinked], [preview.alsoDeleted, preview.unlinked], "what happens is what was announced");
      assert.equal(await links(), before);
      for (const name of ["Shop", "Broker"]) await remove("applications", name);
      await remove("data-objects", "Price list");

      // The same application twice on one asset: only the environment tells the two places apart.
      await call(client, "create_application", { name: "Shop", businessDomain: "Test" });
      await call(client, "create_asset", { name: "shared-host", assetType: "Server" });
      const [{ created: place }] = [await call(client, "create_application_asset", { application: "Shop", asset: "shared-host" }), await call(client, "create_application_asset", { application: "Shop", asset: "shared-host", environment: "Staging" })];
      const places = (await remove("assets", "shared-host", false)).alsoDeleted["application-assets"];
      assert.deepEqual([places.count, places.records.sort()], [2, ["Shop → shared-host", "Shop → shared-host (Staging)"]]);
      assert.equal((await remove("application-assets", place.id, false)).record.name, "Shop → shared-host");
      await remove("applications", "Shop");
      await remove("assets", "shared-host");
    });

    it("applies the same validation as the REST API", async () => {
      await assert.rejects(call(client, "create_application", { name: "SAP ECC 6.0", businessDomain: "Finance" }), /already exists/);
      await assert.rejects(call(client, "create_application", { name: "X" }), /businessDomain/);
      await assert.rejects(call(client, "create_application", { name: "X", businessDomain: "Finance", colour: "red" }), /colour/);
      await assert.rejects(call(client, "create_interface", { name: "Loop", sourceApplication: "SAP ECC 6.0", targetApplication: "SAP ECC 6.0" }), /targetApplication: Source and target must be different/);
      await assert.rejects(call(client, "update_application", { record: "SAP ECC 6.0", goLiveDate: "2030-01-01", plannedEolDate: "2020-01-01" }), /plannedEolDate/);
      await assert.rejects(call(client, "update_application", { record: "SAP ECC 6.0" }), /at least one field/);
    });

    it("clears an asset platform and announces it as unlinked when the technology goes", async () => {
      await call(client, "create_technology", { name: "TestOS", version: "1", category: "Operating System" });
      await call(client, "create_asset", { name: "test-host", assetType: "Server", operatingSystem: "TestOS 1" });
      const preview = await call(client, "delete_record", { collection: "technologies", record: "TestOS 1", confirm: true });
      assert.deepEqual(preview.unlinked.assets.records, ["test-host"]);
      assert.equal((await call(client, "get_asset", { asset: "test-host" })).operatingSystem, null);
      await call(client, "delete_record", { collection: "assets", record: "test-host", confirm: true });
    });

    it("imports in bulk, dry run first, all or nothing", async () => {
      const data = {
        applications: [{ name: "Bulk A", businessDomain: "Finance" }, { name: "Bulk B", businessDomain: "Finance" }],
        interfaces: [{ name: "Bulk flow", sourceApplication: "Bulk A", targetApplication: "Bulk B" }],
      };
      const dry = await call(client, "import_records", { data });
      assert.deepEqual([dry.dryRun, dry.applied, dry.summary.application.created], [true, false, 2]);
      await assert.rejects(call(client, "get_application", { application: "Bulk A" }), /No application found/);
      assert.equal((await call(client, "import_records", { data, dryRun: false })).applied, true);
      assert.equal((await call(client, "get_application", { application: "Bulk A" })).interfaces[0].partner, "Bulk B");

      const failed = await client.callTool({ name: "import_records", arguments: { data: { applications: [{ name: "Bulk C" }] }, dryRun: false } });
      assert.equal(failed.isError, true);
      assert.match(JSON.stringify(failed.structuredContent), /businessDomain/);
      await assert.rejects(call(client, "import_records", { data: { applications: [{ name: "Bulk C", domain: "Finance" }] } }), /Unknown fields.*domain/);
      for (const record of ["Bulk A", "Bulk B"]) await call(client, "delete_record", { collection: "applications", record, confirm: true });
    });
  });

  describe("connection tools", () => {
    const TOKEN = "7|secretTokenOfTheSource";
    const postgres: FoundTechnology = { product: "postgresql", name: "PostgreSQL", category: "Database", cycle: "17", version: "17.2", releaseDate: "2024-09-26", eolDate: "2029-11-08", extendedSupportEndDate: null, sources: ["Docker image"] };
    let id = "";
    before(async () => {
      process.env.ENCRYPTION_KEY = "a long random text for the tests";
      const db = await getDb();
      // An address in the local network is refused before anything is sent.
      ({ id } = await createConnection(db, { kind: "coolify", name: "Main Coolify", url: "http://127.0.0.1:9", token: TOKEN }));
      const base = { facts: {}, technologies: [], unresolved: [], runsOn: [] };
      await readConnection(db, id, async () => ({
        items: [
          { ...base, kind: "server", externalId: "s1", name: "hetzner-1" },
          { ...base, kind: "application", externalId: "a1", name: "price-engine-staging", facts: { Project: "Prices / staging" }, technologies: [postgres], runsOn: ["s1"] },
          { ...base, kind: "database", externalId: "d1", name: "cache", unresolved: [{ name: "redis", version: null, source: "Docker image", reason: "The version is not fixed (latest)" }] },
          { ...base, kind: "database", externalId: "d2", name: "cache" },
        ],
        problems: [],
      }));
      await createRecord(db, "application", { name: "Price Engine", businessDomain: "Finance" }, SYSTEM);
    });
    after(async () => {
      const db = await getDb();
      await deleteConnection(db, id);
      delete process.env.ENCRYPTION_KEY;
      await seedDatabase(db, { reset: true });
    });

    it("lists, decides and applies, dry run first", async () => {
      const { connections } = await call(client, "list_connections");
      assert.deepEqual([connections.length, connections[0].name, connections[0].items], [1, "Main Coolify", { new: 4, linked: 0, ignored: 0, missing: 0 }]);

      const first = await call(client, "read_connection", { connection: "main coolify", refresh: false, limit: 2 });
      assert.deepEqual([first.undecided.total, first.undecided.returned, first.undecided.nextOffset], [4, 2, 2]);
      const engine = first.undecided.items[1];
      assert.deepEqual([engine.name, engine.technologies, engine.suggestion.name], ["price-engine-staging", ["PostgreSQL 17 (supported until 2029-11-08)"], "Price Engine"]);
      assert.ok(!JSON.stringify([connections, first]).includes(TOKEN));

      const decided = await call(client, "decide_connection_items", {
        connection: id,
        decisions: [
          { item: "price-engine-staging", decision: "linked", record: "price engine" },
          { item: "hetzner-1", decision: "linked", create: { name: "hetzner-1" } },
          { item: "d1", decision: "ignored" },
        ],
      });
      assert.deepEqual([decided.decided, decided.undecided.items.map((i: Json) => i.id === undefined)], [3, [false]]);
      assert.deepEqual(decided.plan.changes, ["PostgreSQL 17 is linked to endoflife.date", "Price Engine uses PostgreSQL 17", "Price Engine runs on hetzner-1"], "the technology of the demo data is used");

      const dry = await call(client, "apply_connection", { connection: "Main Coolify" });
      assert.deepEqual([dry.dryRun, dry.applied, dry.changes], [true, false, decided.plan.changes]);
      assert.deepEqual((await call(client, "get_application", { application: "Price Engine" })).technologies, []);
      const done = await call(client, "apply_connection", { connection: "Main Coolify", dryRun: false });
      assert.deepEqual([done.applied, done.changes], [true, decided.plan.changes]);
      assert.equal((await call(client, "get_application", { application: "Price Engine" })).technologies[0].name, "PostgreSQL 17");
      assert.deepEqual([(await call(client, "apply_connection", { connection: "Main Coolify", dryRun: false })).applied], [false]);
    });

    it("compares calls with interfaces, and lets people decide", async () => {
      const db = await getDb();
      const { id: traces } = await createConnection(db, { kind: "grafana", name: "Traces", url: "http://127.0.0.1:9", token: TOKEN });
      const base = { facts: {}, technologies: [], unresolved: [], runsOn: [] };
      const hosts = ["crm.example.com", "db.example.org", "new.example.org"];
      await readConnection(db, traces, async () => ({
        items: [...["price-engine", "archive-job"].map((name) => ({ ...base, kind: "telemetry" as const, externalId: `service:${name}`, name })), ...hosts.map((name) => ({ ...base, kind: "host" as const, externalId: `host:${name}`, name }))],
        flows: [...hosts.map((name, i) => ["price-engine", name, 10 * (i + 1)] as const), ["archive-job", "db.example.org", 1] as const].map(([from, to, calls]) => ({ from: `service:${from}`, to: `host:${to}`, evidence: "traces" as const, calls })),
        problems: [],
      }));
      await createRecord(db, "application", { name: "Price Archive", businessDomain: "Finance" }, SYSTEM);
      await createRecord(db, "asset", { name: "Price Archive", assetType: "Cloud Account" }, SYSTEM);
      await createRecord(db, "asset", { name: "Archive database", assetType: "Cloud Account" }, SYSTEM);
      const decide = (decisions: Json[]) => call(client, "decide_connection_items", { connection: "Traces", decisions });
      await assert.rejects(decide([{ item: "crm.example.com", decision: "linked", record: "price archive" }]), /name of an application and of an IT asset\. Use the id/);
      await assert.rejects(decide([{ item: "crm.example.com", decision: "linked", record: "Nobody" }]), /No application found/);
      await decide([{ item: "price-engine", decision: "linked", record: "Price Engine" }, { item: "db.example.org", decision: "linked", record: "archive database" }, { item: "crm.example.com", decision: "linked", create: { name: "Price CRM", businessDomain: "Finance" } }]);

      const found = await call(client, "compare_data_flows", { limit: 1 });
      assert.deepEqual([found.undocumented.total, found.undocumented.returned, found.undocumented.nextOffset], [2, 1, 1]);
      const { undocumented, unknown, unknownCallers, interfaces } = await call(client, "compare_data_flows");
      assert.deepEqual(undocumented.items.map((c: Json) => [c.from, c.to, c.toIs, c.callsWithin24Hours, c.evidence]), [
        ["Price Engine", "Archive database", "IT asset", 20, ["traces: price-engine calls db.example.org"]],
        ["Price Engine", "Price CRM", "application", 10, ["traces: price-engine calls crm.example.com"]],
      ]);
      assert.deepEqual(unknown.items.map((u: Json) => [u.address, u.calledBy, u.connection]), [["new.example.org", ["Price Engine"], "Traces"]]);
      assert.deepEqual(unknownCallers.items.map((u: Json) => [u.name, u.connection]), [["archive-job", "Traces"]]);
      assert.equal(interfaces.seen, 0);
      const [toDatabase, toCrm] = undocumented.items.map((c: Json) => c.flowId);
      await assert.rejects(call(client, "decide_data_flows", { decisions: [{ flowId: toDatabase, decision: "ignore" }, { flowId: crypto.randomUUID(), decision: "add" }] }), /There is no such call/);
      const decided = await call(client, "decide_data_flows", { decisions: [{ flowId: toDatabase, decision: "ignore" }, { flowId: toCrm, decision: "add", protocol: "REST" }] });
      assert.deepEqual([decided.decided, decided.added.map((a: Json) => a.name), decided.undocumented, decided.ignored], [2, ["Price Engine to Price CRM"], 0, 1]);
      for (const { connection, itemId } of [...unknown.items, ...unknownCallers.items]) await call(client, "decide_connection_items", { connection, decisions: [{ item: itemId, decision: "ignored" }] });
      const now = await call(client, "compare_data_flows");
      assert.deepEqual([now.unknown.total, now.unknownCallers.total], [0, 0]);
      assert.deepEqual([now.interfaces.seen, now.ignored.items[0].flowId], [1, toDatabase]);
      await call(client, "create_interface", { name: "Prices", sourceApplication: "Price Engine", targetApplication: "Price Archive" });
      assert.deepEqual((await call(client, "compare_data_flows")).notSeen.items.map((i: Json) => [i.name, i.source, i.target]), [["Prices", "Price Engine", "Price Archive"]]);
      await deleteConnection(db, traces);
    });

    it("explains what cannot be found, and offers no way to a token", async () => {
      await assert.rejects(call(client, "read_connection", { connection: "Coolify" }), /No connection found for "Coolify"\. Did you mean: Main Coolify/);
      const decide = (decision: Json) => call(client, "decide_connection_items", { connection: id, decisions: [decision] });
      await assert.rejects(decide({ item: "cache", decision: "ignored" }), /matches 2 items: .*Use the id/);
      await assert.rejects(decide({ item: "nope", decision: "ignored" }), /No item found/);
      await assert.rejects(decide({ item: "hetzner-1", decision: "linked", record: "Price Engine" }), /No asset found/);
      await assert.rejects(decide({ item: "d2", decision: "linked", create: { name: "Cache" } }), /business domain/);
      await assert.rejects(call(client, "read_connection", { connection: id }), (error: Error) => !error.message.includes(TOKEN));
      const { connections } = await call(client, "list_connections");
      assert.equal(connections[0].problems.length, 1, "the failed read is noted");
      const { tools } = await client.listTools();
      for (const tool of tools.filter(({ name }) => name.includes("connection"))) assert.ok(!/"(token|url)"/.test(JSON.stringify(tool.inputSchema)), tool.name);
    });
  });

  describe("resources, prompts and completion", () => {
    it("reads records, the dashboard, the guide and CSV exports", async () => {
      const { resources } = await client.listResources();
      assert.equal(resources.length, 2 + 31 + 12, "guide, dashboard, applications, initiatives");
      const listed = resources.find((r) => r.name === "SAP ECC 6.0")!;
      const text = async (uri: string) => ((await client.readResource({ uri })).contents[0] as { text: string }).text;
      assert.equal(JSON.parse(await text(listed.uri)).name, "SAP ECC 6.0");
      assert.equal(await text("horizon://applications/SAP%20ECC%206.0"), await text(listed.uri), "names work in URIs");
      assert.ok(JSON.parse(await text("horizon://dashboard")).kpis);
      const guide = await text("horizon://data-model");
      for (const value of ["`businessDomain`", "Tier 1, Tier 2, Tier 3", "critical 10"]) assert.ok(guide.includes(value), value);
      assert.match(await text("horizon://export/interfaces"), /^id,name,sourceApplicationId,sourceApplication,/);
      await assert.rejects(client.readResource({ uri: "horizon://applications/nope" }), { code: -32602, message: /Resource not found/ });
      await assert.rejects(client.readResource({ uri: "horizon://export/nope" }), { code: -32602 });
    });

    it("completes names and fills prompts", async () => {
      const { completion } = await client.complete({ ref: { type: "ref/prompt", name: "assess_application" }, argument: { name: "application", value: "sap" } });
      assert.ok(completion.values.includes("SAP ECC 6.0"));
      const domains = await client.complete({ ref: { type: "ref/prompt", name: "target_state_gaps" }, argument: { name: "businessDomain", value: "fin" } });
      assert.deepEqual(domains.completion.values, ["Finance & Controlling"]);
      const byTemplate = await client.complete({ ref: { type: "ref/resource", uri: "horizon://technologies/{record}" }, argument: { name: "record", value: "postgresql" } });
      assert.ok(byTemplate.completion.values.includes("PostgreSQL 17"));

      const prompt = await client.getPrompt({ name: "assess_application", arguments: { application: "SAP ECC 6.0" } });
      assert.equal(prompt.messages[0].content.type, "resource");
      await assert.rejects(client.getPrompt({ name: "assess_application", arguments: { application: "nope" } }), { code: -32602 });
      assert.match(JSON.stringify(await client.getPrompt({ name: "eol_review" })), /next 12 months/);
      assert.match(JSON.stringify(await client.getPrompt({ name: "target_state_gaps", arguments: { businessDomain: "Finance" } })), /Finance/);
    });

    it("notifies subscribers about changes made outside MCP", async () => {
      const sap = await call(client, "get_application", { application: "SAP ECC 6.0" });
      const uri = `horizon://applications/${sap.id}`;
      const updated: string[] = [];
      let listChanged = 0;
      const c = await connect();
      c.setNotificationHandler("notifications/resources/updated", (n) => void updated.push(n.params.uri));
      c.setNotificationHandler("notifications/resources/list_changed", () => void listChanged++);
      const byName = "horizon://applications/SAP%20ECC%206.0";
      const subscription = await c.listen({ resourcesListChanged: true, resourceSubscriptions: [uri, byName, "horizon://export/interfaces", "horizon://dashboard"] });

      const db = await getDb();
      const app = await createRecord(db, "application", { name: "Event App", businessDomain: "Finance" }, SYSTEM);
      await createRecord(db, "interface", { name: "Event flow", sourceApplicationId: app.id, targetApplicationId: sap.id }, SYSTEM);
      const received = async (count: number) => {
        for (let i = 0; i < 100 && updated.length < count; i++) await new Promise((r) => setTimeout(r, 10));
        return updated.splice(0).sort();
      };
      const afterCreate = await received(4);
      assert.equal(listChanged, 1, "only the new application changes the list");
      assert.deepEqual(afterCreate, [uri, "horizon://dashboard", "horizon://dashboard", "horizon://export/interfaces"].sort());
      await updateRecord(db, "application", sap.id, { owner: "New owner" }, SYSTEM);
      assert.deepEqual(await received(3), [uri, byName, "horizon://dashboard"].sort());
      await subscription.close();
      await c.close();
      await seedDatabase(db, { reset: true });
    });
  });

  it("ends a subscription when its token is revoked", async () => {
    const db = await getDb();
    const { id, token } = await createToken(db, { name: "short-lived", role: "viewer" }, SYSTEM);
    const { intervalMs } = recheck;
    recheck.intervalMs = 30;
    try {
      const c = await connect({ headers: { authorization: `Bearer ${token}` } });
      const updated: string[] = [];
      c.setNotificationHandler("notifications/resources/updated", (n) => void updated.push(n.params.uri));
      await c.listen({ resourceSubscriptions: ["horizon://dashboard"] });
      const change = async () => {
        await createRecord(db, "application", { name: `App ${crypto.randomUUID()}`, businessDomain: "Finance" }, SYSTEM);
        await new Promise((r) => setTimeout(r, 100));
        return updated.splice(0).length;
      };
      assert.equal(await change(), 1);
      await revokeToken(db, id);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(await change(), 0);
      await c.close();
    } finally {
      recheck.intervalMs = intervalMs;
      await seedDatabase(db, { reset: true });
    }
  });

  describe("access control", () => {
    afterEach(() => {
      for (const name of ["BASIC_AUTH_USER", "BASIC_AUTH_PASSWORD", "MCP_TOKEN", "MCP_READ_TOKEN", "MCP_ALLOWED_ORIGINS", "MCP_ENABLED"]) delete process.env[name];
    });
    const basic = (user: string, password: string) => ({ authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}` });
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

    it("is open only while no credential is configured", async () => {
      assert.equal((await post()).status, 200);
      for (const [name, value] of [["BASIC_AUTH_PASSWORD", "pw"], ["MCP_TOKEN", "rw"], ["MCP_READ_TOKEN", "ro"]]) {
        process.env[name] = value;
        for (const headers of [{}, bearer("wrong"), bearer(""), basic("admin", "wrong")]) {
          const res = await post(headers);
          assert.equal(res.status, 401, `${name} with ${JSON.stringify(headers)}`);
          assert.match(res.headers.get("www-authenticate") ?? "", /^Bearer/);
        }
        delete process.env[name];
      }
    });

    it("gives the read token no tool that changes data", async () => {
      process.env.MCP_TOKEN = "rw";
      process.env.MCP_READ_TOKEN = "ro";
      process.env.BASIC_AUTH_PASSWORD = "pw";
      const read = await toolNames(await post(bearer("ro")));
      assert.equal(read.length, 18);
      assert.ok(read.every((name) => /^(get|list|search|compare|analyze)/.test(name)));
      assert.equal((await toolNames(await post(bearer("rw")))).length, 58);
      assert.equal((await toolNames(await post(basic("admin", "pw")))).length, 58);

      const reader = await connect({ headers: bearer("ro") });
      assert.match(reader.getInstructions() ?? "", /read-only/);
      await assert.rejects(reader.callTool({ name: "create_application", arguments: { name: "X", businessDomain: "Y" } }));
      assert.equal((await listRecords(await getDb(), "application", [["name", "X"]])).length, 0);
      await reader.close();
    });

    it("never accepts one credential in place of another", async () => {
      process.env.MCP_TOKEN = "rw";
      process.env.BASIC_AUTH_PASSWORD = "pw";
      for (const headers of [bearer("pw"), basic("admin", "rw"), { authorization: "rw" }]) assert.equal((await post(headers)).status, 401);
    });

    it("rejects foreign browser origins unless a token proves the caller", async () => {
      assert.equal((await post({ origin: "https://evil.example" })).status, 403);
      assert.equal((await post({ origin: "null" })).status, 403);
      assert.equal((await post({ origin: "http://localhost:6274" })).status, 200);
      process.env.MCP_ALLOWED_ORIGINS = "https://tools.example.com, other.example.com";
      assert.equal((await post({ origin: "https://tools.example.com" })).status, 200);
      assert.equal((await post({ origin: "https://other.example.com" })).status, 200);
      process.env.BASIC_AUTH_PASSWORD = "pw";
      process.env.MCP_TOKEN = "rw";
      assert.equal((await post({ origin: "https://evil.example", ...basic("admin", "pw") })).status, 403, "browsers attach Basic credentials by themselves");
      assert.equal((await post({ origin: "https://evil.example", ...bearer("rw") })).status, 200);
    });

    it("answers browser preflights without credentials, and nothing more", async () => {
      process.env.MCP_TOKEN = "rw";
      const res = await handleMcpRequest(new Request(URL_, { method: "OPTIONS", headers: { origin: "https://tools.example.com" } }));
      assert.deepEqual([res.status, res.headers.get("access-control-allow-origin"), res.headers.get("access-control-allow-credentials")], [204, "*", null]);
      for (const name of ["authorization", "mcp-protocol-version", "mcp-method", "mcp-name"]) assert.ok(res.headers.get("access-control-allow-headers")!.includes(name));
      assert.equal((await post({ origin: "https://tools.example.com" })).status, 401);
      assert.equal((await post(bearer("rw"))).headers.get("access-control-allow-origin"), "*");
    });

    it("works with Google as without single sign-on", async (t) => {
      t.mock.method(globalThis, "fetch", () => assert.fail("Google is not asked"));
      const { token } = await createToken(await getDb(), { name: "Google", role: "viewer" }, SYSTEM);
      const jwt = `${Buffer.from('{"alg":"RS256","kid":"k1"}').toString("base64url")}.${Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", sub: "ada", aud: URL_, exp: 9e9 })).toString("base64url")}.c2ln`;
      const answers = async (login: Record<string, string>) => {
        const variables = { ...login, ADMIN_EMAIL: "root@example.com", ADMIN_PASSWORD: "correct horse", MCP_TOKEN: "rw", BASIC_AUTH_PASSWORD: "pw", MCP_OAUTH_SCOPES: "openid" };
        Object.assign(process.env, variables);
        try {
          const refused = [];
          for (const headers of [{}, bearer("ya29.opaque"), bearer(jwt), bearer("hea_unknown")]) {
            const res = await post(headers);
            refused.push([res.status, res.headers.get("www-authenticate"), await res.text()]);
          }
          const document = await handleMetadataRequest(new Request("http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"));
          const accepted = [];
          for (const headers of [bearer("rw"), bearer(token), basic("admin", "pw")]) accepted.push((await toolNames(await post(headers))).length);
          return { refused, document: [document.status, await document.text()], accepted };
        } finally {
          for (const name of Object.keys(variables)) delete process.env[name];
        }
      };
      const without = await answers({});
      assert.deepEqual(without.refused.map(([status]) => status), [401, 401, 401, 401]);
      assert.deepEqual([without.refused[0][1], without.refused[1][1]], ['Bearer realm="HorizonEA MCP"', 'Bearer realm="HorizonEA MCP", error="invalid_token"']);
      assert.equal(without.document[0], 404);
      assert.ok(without.accepted.every((tools) => tools > 0));
      assert.deepEqual(await answers({ GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y", GOOGLE_ALLOWED_DOMAINS: "example.com" }), without);
      assert.deepEqual(await answers({ OIDC_ISSUER: "https://accounts.google.com", OIDC_CLIENT_ID: "x", OIDC_CLIENT_SECRET: "y" }), without);
    });

    it("can be switched off", async () => {
      process.env.MCP_ENABLED = "false";
      assert.equal((await post()).status, 404);
    });
  });
});
