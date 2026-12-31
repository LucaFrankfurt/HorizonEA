import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
process.env.ENCRYPTION_KEY = "a long random text for the tests";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { clearDatabase } = await import("../src/lib/db/collections");
const schema = await import("../src/lib/db/schema");
const { createRecord, deleteRecord, listRecords } = await import("../src/lib/api/records");
const { openApiDocument } = await import("../src/lib/api/openapi");
const { listHistory, parseHistoryQuery } = await import("../src/lib/audit");
const { createToken } = await import("../src/lib/auth/tokens");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const { loadComparison } = await import("../src/lib/data/flows");
const { createConnection, listConnections, updateConnection } = await import("../src/lib/connections/store");
const { applyConnection, connectionDetails, decide, readConnection } = await import("../src/lib/connections/sync");
const { decideCalls, undocumentedCalls } = await import("../src/lib/connections/call-decisions");
const { interfaceDefaults } = await import("../src/lib/connections/calls");
const flowsRoute = await import("../src/app/api/connections/[id]/flows/route");
import type { ApiError } from "../src/lib/api/errors";
import type { Principal } from "../src/lib/auth/principal";
import type { Call } from "../src/lib/connections/calls";
import type { ReadItem, ReadSnapshot } from "../src/lib/connections/read";
import type { ItemDecision, Reader } from "../src/lib/connections/sync";
import type { SourceFlow } from "../src/lib/connections/types";

type Json = Record<string, unknown>;
const ana: Principal = { id: null, name: "Ana", role: "editor", source: "ui" };

const item = (kind: ReadItem["kind"], externalId: string, facts: ReadItem["facts"] = {}, name = externalId.replace(/^(host|service):/, "")): ReadItem => ({ kind, externalId, name, facts, technologies: [], unresolved: [], runsOn: [] });
const service = (name: string) => item("telemetry", `service:${name}`);
const host = (name: string, facts = {}) => item("host", `host:${name}`, facts);
const traced = (from: string, to: string, calls = 10): SourceFlow => ({ from: `service:${from}`, to: `host:${to}`, evidence: "traces", calls });
const configured = (from: string, to: string, more: Partial<SourceFlow> = {}): SourceFlow => ({ from, to, evidence: "configuration", protocol: "https", detail: "API_URL", ...more });

describe("calls between items", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  before(async () => {
    db = await getDb();
  });
  beforeEach(async () => {
    await clearDatabase(db);
    await db.delete(schema.connections);
    await db.delete(schema.auditLog);
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  const grafana = async (name = "Traces") => (await createConnection(db, { kind: "grafana", name, url: "https://grafana.example.com", token: "x" })).id;
  const coolify = async (more: Json = {}) => (await createConnection(db, { kind: "coolify", name: "Servers", url: "https://coolify.example.com", token: "x", readAddresses: true, ...more })).id;
  const read = (id: string, items: ReadItem[], flows?: SourceFlow[], more: Partial<ReadSnapshot> = {}) => readConnection(db, id, async () => ({ items, flows, problems: [], ...more }));
  const app = async (name: string, more: Json = {}) => String((await createRecord(db, "application", { name, businessDomain: "Sales", ...more }, ana)).id);
  const asset = async (name: string) => String((await createRecord(db, "asset", { name, assetType: "Cloud Account" }, ana)).id);
  /** External id or name of the item → id of the record. */
  const link = async (id: string, targets: Record<string, string>) => {
    const { items } = await connectionDetails(db, id);
    return decide(db, id, Object.entries(targets).map(([ref, recordId]): ItemDecision => ({ itemId: items.find((i) => i.name === ref || i.externalId === ref)!.id, decision: "linked", recordId })), ana);
  };
  const itemOf = async (id: string, name: string) => (await connectionDetails(db, id)).items.find((i) => i.name === name)!;
  const flows = async () => {
    const names = new Map((await db.select().from(schema.connectionItems)).map((i) => [i.id, i.name]));
    return (await db.select().from(schema.connectionFlows)).map((f) => ({ ...f, call: `${names.get(f.fromItemId)} ${names.get(f.toItemId)}` })).sort((a, b) => a.call.localeCompare(b.call));
  };
  const agedBy = (days: number) => db.update(schema.connectionFlows).set({ firstSeenAt: sql`now() - ${`${days} days`}::interval`, lastSeenAt: sql`now() - ${`${days} days`}::interval` });
  const pairs = (calls: Call[]) => calls.map(({ from, to }) => `${from.name} → ${to.name}`);
  const undocumented = async (id?: string) => pairs((await undocumentedCalls(db, id)).undocumented);
  const refused = (status: number, message: RegExp, issue?: string) => (error: ApiError) => {
    assert.equal(error.status, status, error.message);
    assert.match(JSON.stringify([error.message, error.issues ?? {}]), message);
    if (issue) assert.deepEqual(Object.keys(error.issues ?? {}), [issue]);
    return true;
  };

  describe("reading", () => {
    it("refreshes numbers and dates, and keeps the first date and what was decided", async () => {
      const id = await grafana();
      await read(id, [service("shop"), host("a.example.org")], [traced("shop", "a.example.org")]);
      await agedBy(3);
      await db.update(schema.connectionFlows).set({ ignored: true });
      const [before] = await flows();
      await read(id, [service("shop"), host("a.example.org")], [traced("shop", "a.example.org", 25), traced("shop", "unknown.example.org")]);
      const [now, ...others] = await flows();
      assert.deepEqual([now.id, now.calls, now.ignored, now.firstSeenAt, others.length], [before.id, 25, true, before.firstSeenAt, 0]);
      assert.ok(now.lastSeenAt > before.lastSeenAt);
    });

    it("takes a host for gone only after 30 days without a call", async () => {
      const id = await grafana();
      await read(id, [service("shop"), host("rare.example.org")], [traced("shop", "rare.example.org")]);
      const quiet = () => read(id, [service("shop"), host("other.example.org")], [traced("shop", "other.example.org")]);
      for (const [days, isGone] of [[1, false], [29, false], [31, true]] as const) {
        await agedBy(days);
        const last = (await flows()).find((f) => f.call === "shop rare.example.org")!.lastSeenAt;
        await quiet();
        assert.equal(!!(await itemOf(id, "rare.example.org")).missingSince, isGone, `${days} days`);
        assert.deepEqual((await flows()).find((f) => f.call === "shop rare.example.org")!.lastSeenAt, last, "the date of the last call stays");
      }
      await read(id, [service("shop"), host("rare.example.org")], [traced("shop", "rare.example.org")]);
      assert.equal((await itemOf(id, "rare.example.org")).missingSince, null);
    });

    it("takes a service for gone only after 30 days without traces", async () => {
      const id = await grafana();
      await read(id, [service("shop"), service("monthly-report")], []);
      await read(id, [service("shop")], []);
      assert.equal((await itemOf(id, "monthly-report")).missingSince, null);
      await db.update(schema.connectionItems).set({ updatedAt: new Date(Date.now() - 31 * 86_400_000) });
      await read(id, [service("shop")], []);
      assert.ok((await itemOf(id, "monthly-report")).missingSince);
    });

    it("does not collect undecided hosts without end", async () => {
      const id = await grafana();
      const day = (name: string) => Array.from({ length: 150 }, (_, i) => `${name}-${i}.example.org`);
      const readDay = (names: string[]) => read(id, [service("hooks"), ...names.map((name) => host(name))], names.map((name) => traced("hooks", name)));
      await readDay(day("a"));
      await link(id, { "a-0.example.org": await app("Partner") });
      await agedBy(2);
      await readDay(day("b"));
      await readDay(day("c"));
      const { items } = await connectionDetails(db, id);
      const left = (name: string) => items.filter((i) => i.name.startsWith(`${name}-`)).length;
      assert.deepEqual([left("a"), left("b"), left("c")], [51, 150, 150], "the ones called longest ago go first, but not one that somebody has decided about");
    });

    it("forgets an address that is no longer configured", async () => {
      const id = await coolify();
      const shop = item("application", "shop");
      await read(id, [shop, host("old.example.org"), host("kept.example.org")], [configured("shop", "host:old.example.org"), configured("shop", "host:kept.example.org")]);
      await read(id, [shop, host("kept.example.org")], [configured("shop", "host:kept.example.org", { detail: "NEW_NAME" })]);
      assert.deepEqual((await flows()).map((f) => [f.call, f.detail]), [["shop kept.example.org", "NEW_NAME"]]);
      assert.deepEqual([!!(await itemOf(id, "old.example.org")).missingSince, (await itemOf(id, "kept.example.org")).missingSince], [true, null]);
    });

    it("keeps what is known about applications whose variables could not be read", async () => {
      const id = await coolify();
      const items = [item("application", "shop"), item("application", "blog")];
      await read(id, [...items, host("a.example.org"), host("b.example.org")], [configured("shop", "host:a.example.org"), configured("blog", "host:b.example.org")]);
      await read(id, items, [], { unread: ["shop"] });
      assert.deepEqual([(await flows()).map((f) => f.call), (await itemOf(id, "a.example.org")).missingSince, !!(await itemOf(id, "b.example.org")).missingSince], [["shop a.example.org"], null, true]);
    });

    it("keeps what was found in a variable before it was locked, but nothing else of that application", async () => {
      const id = await coolify();
      const shop = item("application", "shop");
      const addresses = ["db.example.org", "old.example.org", "both.example.org"].map((name) => host(name));
      await read(id, [shop, ...addresses], [configured("shop", "host:db.example.org", { detail: "DATABASE_URL" }), configured("shop", "host:old.example.org", { detail: "OLD_DATABASE_URL" }), configured("shop", "host:both.example.org", { detail: "A_URL, DATABASE_URL" })]);
      await read(id, [shop], [], { locked: { shop: ["DATABASE_URL", "OTHER"], gone: ["X"] } });
      assert.deepEqual((await flows()).map((f) => f.call), ["shop both.example.org", "shop db.example.org"]);
      assert.deepEqual([(await itemOf(id, "db.example.org")).missingSince, !!(await itemOf(id, "old.example.org")).missingSince], [null, true]);
      await read(id, [shop], [], { locked: {} });
      assert.deepEqual(await flows(), [], "the variable is gone");

      // Two variables hold the same address. One is locked, later the other one is removed.
      const db1 = host("db.example.org");
      const details = async () => (await flows()).map((f) => f.detail);
      await read(id, [shop, db1], [configured("shop", db1.externalId, { detail: "DATABASE_URL, DIRECT_URL" })]);
      await read(id, [shop, db1], [configured("shop", db1.externalId, { detail: "DIRECT_URL" })], { locked: { shop: ["DATABASE_URL"] } });
      assert.deepEqual(await details(), ["DATABASE_URL, DIRECT_URL"]);
      await read(id, [shop], [], { locked: { shop: ["DATABASE_URL"] } });
      assert.deepEqual([await details(), (await itemOf(id, "db.example.org")).missingSince], [["DATABASE_URL, DIRECT_URL"], null]);
      await read(id, [shop, db1], [configured("shop", db1.externalId, { detail: "DIRECT_URL" })]);
      assert.deepEqual(await details(), ["DIRECT_URL"], "the locked one is gone");
    });

    it("takes the services and calls of a very large source", async () => {
      const id = await grafana();
      const services = Array.from({ length: 13_500 }, (_, i) => `job-${i}`);
      const hosts = ["a", "b", "c", "d", "e"].map((name) => `${name}.example.org`);
      await read(id, [...services.map(service), ...hosts.map((name) => host(name))], services.flatMap((name) => hosts.map((to) => traced(name, to))));
      const [{ count }] = (await db.select({ count: sql<number>`count(*)::int` }).from(schema.connectionFlows));
      assert.equal(count, 67_500, "more than one statement can name");
    });

    it("removes addresses and calls when they are no longer to be read", async () => {
      const id = await coolify();
      const asked: unknown[] = [];
      const items = [item("application", "shop"), item("application", "billing")];
      const reader: Reader = async (_kind, settings) => {
        asked.push(settings.readAddresses);
        return settings.readAddresses ? { items: [...items, host("a.example.org")], flows: [configured("shop", "host:a.example.org"), configured("shop", "billing")], problems: [] } : { items, problems: [] };
      };
      assert.equal((await readConnection(db, id, reader)).items.length, 3);
      assert.equal((await updateConnection(db, id, { readAddresses: false })).readAddresses, false, "without asking for the token again");
      assert.equal((await readConnection(db, id, reader)).items.length, 2);
      assert.deepEqual([asked, await flows()], [[true, undefined], []]);
    });

    it("does not store what was read with the switch in the other position", async () => {
      const id = await coolify();
      let answer = () => {};
      const slow = readConnection(db, id, () => new Promise((resolve) => (answer = () => resolve({ items: [item("application", "shop"), host("a.example.org")], flows: [], problems: [] }))));
      while (!(await db.select().from(schema.connections))[0].lastStartedAt) await new Promise((r) => setTimeout(r, 5));
      await updateConnection(db, id, { readAddresses: false });
      answer();
      await assert.rejects(slow, refused(409, /changed while/));
      assert.deepEqual((await connectionDetails(db, id)).items, []);
    });

    it("offers the switch for Coolify only", async () => {
      await grafana();
      await createConnection(db, { kind: "github", name: "Code", token: "x", repositories: "acme/shop", readAddresses: true });
      assert.deepEqual((await listConnections(db)).map((c) => [c.name, c.readAddresses]), [["Code", false], ["Traces", false]]);
      await assert.rejects(createConnection(db, { kind: "grafana", name: "X", token: "x" }), refused(422, /Required/, "url"));
    });
  });

  describe("what an address is", () => {
    const suggestions = async (id: string) => Object.fromEntries((await connectionDetails(db, id)).items.map((i) => [i.name, i.suggestion && `${i.suggestion.collection} ${i.suggestion.name}`]));

    it("can be an application or an IT asset, or a new SaaS application", async () => {
      const id = await grafana();
      await read(id, [service("shop"), ...["a.example.org", "db.example.org", "api.pay.example", "new.example.org"].map((name) => host(name, { Calls: "10", "Called by": "shop", Port: "443" }))], []);
      const [shop, ledger] = [await app("Shop"), await asset("Ledger database")];
      const { items } = await link(id, { "a.example.org": shop, "db.example.org": ledger });
      const record = (name: string) => items.find((i) => i.name === name)!.record;
      assert.deepEqual([record("a.example.org"), record("db.example.org")], [{ collection: "application", id: shop, name: "Shop" }, { collection: "asset", id: ledger, name: "Ledger database" }]);
      assert.equal((await listConnections(db))[0].items.linked, 2);

      const [pay, unknown, sender] = [await itemOf(id, "api.pay.example"), await itemOf(id, "new.example.org"), await itemOf(id, "shop")];
      await decide(db, id, [{ itemId: pay.id, decision: "linked", create: { name: "Pay", businessDomain: "Finance" } }], ana);
      const created = (await listRecords(db, "application", [["name", "Pay"]]))[0];
      assert.deepEqual([created.hostingModel, created.description], ["SaaS", 'Added by the connection "Traces".\nAddress: api.pay.example; Port: 443'], "who calls it can change");
      await decide(db, id, [{ itemId: unknown.id, decision: "linked", create: { name: "Portal", businessDomain: "Sales" } }, { itemId: sender.id, decision: "linked", create: { name: "Portal", businessDomain: "Sales" } }], ana);
      assert.equal((await listRecords(db, "application", [["name", "Portal"]]))[0].hostingModel, "Cloud", "it sends traces itself, so it is no service of somebody else");
      await assert.rejects(decide(db, id, [{ itemId: pay.id, decision: "linked", recordId: crypto.randomUUID() }], ana), refused(422, /no application and no IT asset/, "0.recordId"));
      await assert.rejects(decide(db, id, [{ itemId: sender.id, decision: "linked", recordId: ledger }], ana), refused(422, /There is no application/, "0.recordId"));

      await deleteRecord(db, "asset", ledger, ana);
      assert.equal((await itemOf(id, "db.example.org")).decision, "new", "undecided again without its record");
      assert.deepEqual((await applyConnection(db, id, ana)).applied, [], "there is nothing to apply");
    });

    it("is suggested when it is known, from a domain, a link, an entered address or the id of a container", async () => {
      const uuid = "xk4sggw0gw8cs0ocoowwks0g";
      const servers = await coolify();
      await read(servers, [item("application", "a1", { Domains: "shop.example.com/store, www.example.com" }, "frontend"), item("database", uuid, {}, "shop-db"), item("application", "a2", { Domains: "shared.example.com/a" }), item("application", "a3", { Domains: "shared.example.com/b" }), item("application", "a4", { Domains: "blue.pay.example.com" }), item("application", "a5", { Domains: "green.pay.example.com" }), host("db.cloud.example")], []);
      const [shop, billing, ledger, hr] = [await app("Online store"), await app("Billing"), await asset("Ledger database"), await app("HR")];
      await app("Example"); // called like the domain of the own company
      await link(servers, { frontend: shop, "shop-db": shop, a2: shop, a3: billing, a4: billing, a5: billing, "db.cloud.example": ledger });
      await createRecord(db, "applicationAsset", { applicationId: hr, assetId: ledger, address: "https://hr.example.net:8443/login" }, ana);
      const traces = await grafana();
      await read(traces, [service("frontend"), ...["shop.example.com", "www.example.com", uuid, `postgresql-${uuid}`, "db.cloud.example", "hr.example.net", "shared.example.com", "pay.example.com", "billing.example.com"].map((name) => host(name))], []);
      const store = "application Online store";
      assert.deepEqual(await suggestions(traces), {
        frontend: store, "shop.example.com": store, "www.example.com": store, [uuid]: store, [`postgresql-${uuid}`]: store,
        "db.cloud.example": "asset Ledger database", "hr.example.net": "application HR",
        "pay.example.com": "application Billing", // blue and green take turns there
        "shared.example.com": null, // two applications answer there
        "billing.example.com": null, // everything of the own company is below this domain
      });
    });

    it("is suggested without the domains of what Coolify no longer has", async () => {
      const uuid = "xk4sggw0gw8cs0ocoowwks0g";
      const servers = await coolify();
      const [old, current] = [item("application", uuid, { Domains: "shop.example.com" }, "old"), item("application", "a2", { Domains: "shop.example.com" }, "new")];
      await read(servers, [old, item("application", "a3")], []);
      await link(servers, { old: await app("Old shop") });
      await read(servers, [current, item("application", "a3")], []);
      const traces = await grafana();
      await read(traces, [host("shop.example.com"), host(uuid)], []);
      assert.deepEqual(await suggestions(traces), { "shop.example.com": null, [uuid]: "application Old shop" }, "the id was never given to anything else");
      await link(servers, { new: await app("New shop") });
      assert.equal((await suggestions(traces))["shop.example.com"], "application New shop");
    });

    it("is suggested when the company that owns it is called like a record, and never in doubt", async () => {
      for (const name of ["OpenFreeMap", "seven.io", "Pay", "Mail", "Twice"]) await app(name, { hostingModel: "SaaS" });
      for (const name of ["Object store", "Twice"]) await asset(name);
      const id = await grafana();
      await read(id, ["tiles.openfreemap.org", "gateway.seven.io", "pay.co.uk", "mailer.example.org", "x.objectstore.example", "api.twice.example", "192.0.2.7", "mail"].map((name) => host(name)), []);
      assert.deepEqual(await suggestions(id), {
        "tiles.openfreemap.org": "application OpenFreeMap", "gateway.seven.io": "application seven.io", "pay.co.uk": "application Pay", "mailer.example.org": null,
        "x.objectstore.example": "asset Object store", "api.twice.example": null, "192.0.2.7": null, mail: "application Mail",
      });
    });

    it("knows a service by the application it is a part of", async () => {
      for (const name of ["Shop", "Shop API", "Search Service", "Portal North", "Portal South"]) await app(name);
      const id = await grafana();
      await read(id, ["shop-web", "shop-api", "shop-worker-staging", "search-backend", "portal", "api-server", "shopping-web"].map(service), []);
      assert.deepEqual(await suggestions(id), {
        "shop-web": "application Shop", "shop-api": "application Shop API", "shop-worker-staging": "application Shop", "search-backend": "application Search Service",
        portal: null, "api-server": null, "shopping-web": null,
      });
    });
  });

  describe("calls without an interface", () => {
    /** Shop calls Billing, a payment service and a database; Billing calls an address nobody knows. */
    async function landscape() {
      const id = await grafana();
      await read(
        id,
        [service("shop-web"), service("billing-api"), ...["billing.example.com", "api.pay.example", "db.example.org", "unknown.example.org"].map((name) => host(name))],
        [traced("shop-web", "billing.example.com", 300), traced("shop-web", "api.pay.example", 20), traced("shop-web", "db.example.org", 5), traced("billing-api", "unknown.example.org", 7)],
      );
      const [shop, billing, pay, ledger] = [await app("Shop"), await app("Billing"), await app("Pay"), await asset("Ledger database")];
      await link(id, { "shop-web": shop, "billing-api": billing, "billing.example.com": billing, "api.pay.example": pay, "db.example.org": ledger });
      return { id, shop, billing, pay, ledger, call: async (name: string) => { const { undocumented, ignored } = await undocumentedCalls(db, id); return [...undocumented, ...ignored].find((c) => c.to.name === name)!.id; } };
    }
    const interfaces = async () => (await listRecords(db, "interface")) as Json[];
    const historyLength = async () => (await db.select().from(schema.auditLog)).length;

    it("are listed for people to decide, and nothing is added by itself", async () => {
      const { id } = await landscape();
      const { undocumented, ignored, unknown } = await undocumentedCalls(db, id);
      assert.deepEqual(undocumented.map((c) => [c.from.name, c.to.collection, c.to.name, c.calls, c.found[0].from, c.found[0].to]), [
        ["Shop", "application", "Billing", 300, "shop-web", "billing.example.com"],
        ["Shop", "application", "Pay", 20, "shop-web", "api.pay.example"],
        ["Shop", "asset", "Ledger database", 5, "shop-web", "db.example.org"],
      ]);
      assert.deepEqual([ignored, unknown.map((u) => [u.name, u.callers, u.calls, u.connectionId])], [[], [["unknown.example.org", ["Billing"], 7, id]]]);
      await applyConnection(db, id, ana);
      assert.deepEqual([await interfaces(), await listRecords(db, "applicationAsset")], [[], []]);
    });

    it("say which callers nobody has decided about, because their calls are not compared", async () => {
      const { id } = await landscape();
      const waiting = async (of?: string) => (await undocumentedCalls(db, of)).unknownCallers.map((c) => [c.name, c.connectionId]);
      assert.deepEqual(await waiting(id), []);
      await read(id, [service("shop-web"), service("stock-api"), service("quiet"), host("api.pay.example")], [traced("shop-web", "api.pay.example"), traced("stock-api", "api.pay.example")]);
      const servers = await coolify();
      await read(servers, [item("application", "search"), item("application", "blog"), host("api.pay.example")], [configured("search", "host:api.pay.example")]);
      assert.deepEqual([await waiting(id), await waiting(servers), await waiting()], [[["stock-api", id]], [["search", servers]], [["search", servers], ["stock-api", id]]], "not those that call nobody");
      await decide(db, id, [{ itemId: (await itemOf(id, "stock-api")).id, decision: "ignored" }], ana);
      assert.deepEqual(await waiting(id), []);
    });

    it("become an interface or a link, under the name of the person", async () => {
      const { id, shop, billing, pay, ledger, call } = await landscape();
      const before = await historyLength();
      const { added, undocumented: left } = await decideCalls(
        db,
        [{ flowId: await call("Billing"), decision: "add" }, { flowId: await call("Pay"), decision: "add", name: "Card payments", integrationPattern: "asynchronous messaging", protocol: "REST" }, { flowId: await call("Ledger database"), decision: "add", role: "Reporting database" }],
        ana,
        id,
      );
      assert.deepEqual([left, added.map((a) => [a.collection, a.name])], [[], [["interface", "Shop to Billing"], ["interface", "Card payments"], ["applicationAsset", "Shop uses Ledger database"]]]);
      assert.deepEqual((await interfaces()).map((i) => [i.name, i.sourceApplicationId, i.targetApplicationId, i.integrationPattern, i.protocol, i.architectureState]), [
        ["Card payments", shop, pay, "Asynchronous Messaging", "REST", "Both"],
        ["Shop to Billing", shop, billing, "Synchronous API", null, "Both"],
      ]);
      assert.deepEqual((await listRecords(db, "applicationAsset")).map((l) => [l.applicationId, l.assetId, l.role]), [[shop, ledger, "Reporting database"]]);
      const { entries } = await listHistory(db, parseHistoryQuery([]));
      assert.deepEqual([(await historyLength()) - before, entries[0].by, entries[0].action], [3, "Ana", "create"]);
      const comparison = await loadComparison(await loadModelFrom(db), ana, db);
      assert.deepEqual([...comparison.interfaces.values()].map((i) => [i.status, i.calls]).sort(), [["seen", 20], ["seen", 300]]);
    });

    it("make the owner of a database the source, and take the protocol from the configuration", async () => {
      const id = await coolify();
      await read(id, [item("application", "report"), item("database", "crm-db"), host("api.pay.example"), host("db.example.org")], [
        configured("report", "crm-db", { protocol: "postgresql" }), configured("report", "host:api.pay.example"), configured("report", "host:db.example.org", { protocol: "https" }),
      ]);
      const [reports, crm, pay] = [await app("Reports"), await app("CRM"), await app("Pay")];
      await link(id, { report: reports, "crm-db": crm, "api.pay.example": pay, "db.example.org": await asset("Bucket") });
      const { undocumented: calls } = await undocumentedCalls(db, id);
      await decideCalls(db, calls.map((c) => ({ flowId: c.id, decision: "add" })), ana, id);
      assert.deepEqual((await interfaces()).map((i) => [i.name, i.sourceApplicationId, i.targetApplicationId, i.integrationPattern, i.protocol]), [
        ["CRM to Reports (database)", crm, reports, "Database Integration", "postgresql"],
        ["Reports to Pay", reports, pay, "Synchronous API", "https"],
      ]);
      assert.deepEqual((await listRecords(db, "applicationAsset")).map((l) => l.role), ["Database or storage"], "a word that says it does not run there");
      assert.deepEqual(await undocumented(id), [], "the interface documents the call it was made from");
    });

    it("are named after the source and the target, whichever pattern somebody chooses", async () => {
      const { id, call } = await landscape();
      const { added } = await decideCalls(db, [{ flowId: await call("Billing"), decision: "add", integrationPattern: "Database Integration" }, { flowId: await call("Pay"), decision: "add", integrationPattern: "Database Integration", name: "Card data" }], ana, id);
      assert.deepEqual(added.map((a) => a.name), ["Billing to Shop (database)", "Card data"]);
    });

    it("get different names when two applications call each other, one of them a database", async () => {
      const id = await coolify();
      await read(id, [item("application", "shop"), item("application", "ledger"), item("database", "ledger-db")], [configured("shop", "ledger-db", { protocol: "mysql" }), configured("ledger", "shop")]);
      const [shop, ledger] = [await app("Shop"), await app("Ledger")];
      await link(id, { shop, ledger, "ledger-db": ledger });
      const { undocumented: calls } = await undocumentedCalls(db, id);
      const { added } = await decideCalls(db, calls.map((c) => ({ flowId: c.id, decision: "add" })), ana, id);
      assert.deepEqual(added.map((a) => a.name).sort(), ["Ledger to Shop", "Ledger to Shop (database)"]);
      assert.ok((await interfaces()).every((i) => i.sourceApplicationId === ledger && i.targetApplicationId === shop), "only the name can tell them apart");

      // Also when the names of the two are longer together than that of an interface may be.
      const long = calls.map((c): Call => ({ ...c, from: { ...c.from, name: `${c.from.name} ${"x".repeat(150)}` }, to: { ...c.to, name: `${c.to.name} ${"x".repeat(150)}` } }));
      const names = long.map((c) => interfaceDefaults(c).name);
      assert.deepEqual([new Set(names).size, names.map((name) => name.length)], [2, [200, 200]]);
    });

    it("can be ignored and brought back, without an entry in the history", async () => {
      const { id, call } = await landscape();
      const before = await historyLength();
      const flowId = await call("Pay");
      const ignored = await decideCalls(db, [{ flowId, decision: "ignore" }], ana, id);
      assert.deepEqual([pairs(ignored.undocumented), pairs(ignored.ignored)], [["Shop → Billing", "Shop → Ledger database"], ["Shop → Pay"]]);
      await read(id, [service("shop-web"), service("shop-worker"), host("api.pay.example")], [traced("shop-web", "api.pay.example"), traced("shop-worker", "api.pay.example")]);
      await link(id, { "shop-worker": String((await listRecords(db, "application", [["name", "Shop"]]))[0].id) });
      assert.ok(!(await undocumented(id)).includes("Shop → Pay"), "it also counts for another service of the same application");
      await decideCalls(db, [{ flowId, decision: "restore" }], ana, id);
      assert.ok((await undocumented(id)).includes("Shop → Pay"));
      assert.equal(await historyLength(), before);
      await decideCalls(db, [{ flowId, decision: "ignore" }], ana, id);
      await decideCalls(db, [{ flowId, decision: "add" }], ana, id);
      assert.deepEqual(pairs((await undocumentedCalls(db, id)).ignored), [], "also one that was ignored can be added");
    });

    it("are open again when one of their ends turns out to be something else", async () => {
      const { id, billing, pay, call } = await landscape();
      await decideCalls(db, [{ flowId: await call("Billing"), decision: "ignore" }], ana, id);
      const ignored = async () => pairs((await undocumentedCalls(db, id)).ignored);
      await link(id, { "billing.example.com": billing });
      assert.deepEqual(await ignored(), ["Shop → Billing"], "saved again without a change");
      await link(id, { "billing.example.com": pay });
      assert.deepEqual([await ignored(), (await undocumented(id)).includes("Shop → Pay")], [[], true]);

      await decideCalls(db, [{ flowId: await call("Pay"), decision: "ignore" }], ana, id);
      const { id: itemId } = await itemOf(id, "shop-web");
      await decide(db, id, [{ itemId, decision: "new" }], ana);
      await link(id, { "shop-web": billing });
      assert.deepEqual([await ignored(), await undocumented(id)], [[], ["Billing → Pay", "Billing → Ledger database"]]);
    });

    it("come together when several connections have found the same", async () => {
      const { id: traces, shop, pay } = await landscape();
      const servers = await coolify();
      await read(servers, [item("application", "shop"), host("api.pay.example"), host("hooks.pay.example")], [configured("shop", "host:api.pay.example"), configured("shop", "host:hooks.pay.example", { protocol: "http", detail: "HOOK" })]);
      await link(servers, { shop, "api.pay.example": pay, "hooks.pay.example": pay });
      const [call] = (await undocumentedCalls(db, servers)).undocumented;
      assert.deepEqual([call.calls, call.protocol, call.found.map((f) => [f.evidence, f.to])], [20, "http, https", [["traces", "api.pay.example"], ["configuration", "api.pay.example"], ["configuration", "hooks.pay.example"]]]);
      assert.deepEqual([await undocumented(servers), (await undocumented()).length], [["Shop → Pay"], 3], "each connection lists its own, all of them each pair once");
      await decideCalls(db, [{ flowId: call.id, decision: "ignore" }], ana, servers);
      assert.ok(!(await undocumented(traces)).includes("Shop → Pay"), "one decision is enough");
      await agedBy(40);
      await decideCalls(db, [{ flowId: call.id, decision: "restore" }], ana, servers);
      assert.ok((await db.select().from(schema.connectionFlows)).every((f) => !f.ignored), "also what is too old to be listed");
    });

    it("are decided all together or not at all", async () => {
      const { id, shop, billing, call } = await landscape();
      const [toBilling, toPay, toLedger] = [await call("Billing"), await call("Pay"), await call("Ledger database")];
      const first = { flowId: toBilling, decision: "add" };
      const wrong: [Json, number, RegExp, string][] = [
        [{ flowId: crypto.randomUUID(), decision: "ignore" }, 422, /There is no such call/, "1.flowId"],
        [{ flowId: "x", decision: "ignore" }, 422, /Must be the id of a call/, "1.flowId"],
        [{ flowId: toPay, decision: "delete" }, 422, /Must be one of: add, ignore, restore/, "1.decision"],
        [{ flowId: toBilling, decision: "ignore" }, 422, /names this call twice/, "1.flowId"],
        [{ flowId: toPay, decision: "ignore", name: "X" }, 422, /Only a call that is added/, "1.decision"],
        [{ flowId: toPay, decision: "add", role: "X" }, 422, /Only a link to an IT asset/, "1.role"],
        [{ flowId: toLedger, decision: "add", name: "X" }, 422, /is an IT asset/, "1.decision"],
        [{ flowId: toPay, decision: "add", integrationPattern: "Pigeon" }, 422, /Must be one of: Synchronous API/, "1.integrationPattern"],
        [{ flowId: toPay, decision: "add", name: "x".repeat(201) }, 422, /200/, "1.name"],
      ];
      for (const [decision, status, message, field] of wrong) await assert.rejects(decideCalls(db, [first, decision], ana, id), refused(status, message, field), String(message));
      for (const input of [undefined, []]) await assert.rejects(decideCalls(db, input, ana, id), refused(422, /decision/));
      assert.deepEqual([await interfaces(), (await flows()).filter((f) => f.ignored)], [[], []]);

      const other = await grafana("Other");
      await assert.rejects(decideCalls(db, [first], ana, other), refused(422, /There is no such call/), "that of another connection");
      await assert.rejects(undocumentedCalls(db, crypto.randomUUID()), refused(404, /not found/));
      await createRecord(db, "interface", { name: "Orders", sourceApplicationId: shop, targetApplicationId: billing }, ana);
      await assert.rejects(decideCalls(db, [{ flowId: toPay, decision: "ignore" }, first], ana, id), refused(409, /documented by now/, "1.flowId"));
    });

    it("are added once when two people press the button at the same time", async () => {
      const { id, call } = await landscape();
      const flowId = await call("Billing");
      const results = await Promise.allSettled([1, 2].map(() => decideCalls(db, [{ flowId, decision: "add" }], ana, id)));
      assert.deepEqual([results.map((r) => r.status).sort(), (await interfaces()).length], [["fulfilled", "rejected"], 1]);
    });

    it("are available to editors over the REST API, as described there", async () => {
      const { id, call } = await landscape();
      const request = async (method: "GET" | "POST", role: "viewer" | "editor", body?: Json, connection = id) => {
        const { token } = await createToken(db, { name: role, role }, ana);
        const req = new Request(`http://localhost/api/connections/${connection}/flows`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
        const res = await flowsRoute[method](req, { params: Promise.resolve({ id: connection }) });
        return { status: res.status, body: await res.json() };
      };
      assert.deepEqual([(await request("GET", "viewer")).status, (await request("POST", "viewer", {})).status], [403, 403]);
      const listed = await request("GET", "editor");
      const decided = await request("POST", "editor", { decisions: [{ flowId: await call("Pay"), decision: "add" }] });
      assert.deepEqual([listed.status, decided.status, decided.body.added.length, decided.body.undocumented.length, decided.body.unknown.length], [200, 200, 1, 2, 1]);
      assert.deepEqual([(await request("POST", "editor", {})).status, (await request("GET", "editor", undefined, crypto.randomUUID())).status], [422, 404]);

      const document = JSON.parse(JSON.stringify(openApiDocument()));
      /** Without references, and with nothing allowed that is not described. */
      const closed = (node: unknown): unknown => {
        if (Array.isArray(node)) return node.map(closed);
        if (!node || typeof node !== "object") return node;
        if ("$ref" in node) return closed(document.components.schemas[String(node.$ref).split("/").at(-1)!]);
        return { ...Object.fromEntries(Object.entries(node).map(([key, value]) => [key, closed(value)])), ...("required" in node && "properties" in node && { additionalProperties: false }) };
      };
      for (const [method, { body }] of [["get", listed], ["post", decided]] as const) {
        const { schema: described } = document.paths["/api/connections/{id}/flows"][method].responses["200"].content["application/json"];
        const parsed = z.fromJSONSchema(closed(described) as never).safeParse(body);
        assert.ok(parsed.success, `${method}: ${parsed.error && z.prettifyError(parsed.error)}`);
      }
    });

    it("name environment variables to editors only", async () => {
      const id = await coolify();
      const [name, found] = ["SECRET_BILLING_URL", { "Found in": "SECRET_BILLING_URL" }];
      await read(id, [item("application", "shop"), host("api.pay.example", found)], [configured("shop", "host:api.pay.example", { detail: name })]);
      await link(id, { shop: await app("Shop") });
      await decide(db, id, [{ itemId: (await itemOf(id, "api.pay.example")).id, decision: "linked", create: { name: "Pay", businessDomain: "Finance" } }], ana);
      const [{ id: flowId }] = (await undocumentedCalls(db, id)).undocumented;
      const { added } = await decideCalls(db, [{ flowId, decision: "add" }], ana, id);

      const namesIn = async (viewer: Principal) => (await loadComparison(await loadModelFrom(db), viewer, db)).interfaces.get(added[0].id)!.flows.map(({ detail }) => detail);
      assert.deepEqual([await namesIn(ana), await namesIn({ ...ana, role: "viewer" })], [[name], [null]]);

      /** Every address under /api that can be read and names the variable in its answer. */
      const naming = async (role: "viewer" | "editor") => {
        const { token } = await createToken(db, { name: role, role }, ana);
        const routes = (readdirSync("src/app/api", { recursive: true }) as string[]).filter((file) => file.endsWith("route.ts") && !/^(auth|mcp)/.test(file)).map((file) => file.replace(/\/route\.ts$/, ""));
        const telling: string[] = [];
        for (const route of routes) {
          const { GET } = (await import(`../src/app/api/${route}/route.ts`)) as { GET?: (req: Request, ctx: unknown) => Promise<Response> };
          if (!GET) continue;
          for (const resource of route.includes("[resource]") ? ["interfaces", "applications", "application-assets"] : [""]) {
            const params = Promise.resolve({ id: route.startsWith("connections") ? id : added[0].id, resource });
            const res = await GET(new NextRequest(`http://localhost/api/${route}?q=pay`, { headers: { authorization: `Bearer ${token}` } }), { params });
            if ((await res.text()).includes(name)) telling.push(route);
          }
        }
        return telling.sort();
      };
      assert.deepEqual(await naming("viewer"), []);
      assert.deepEqual(await naming("editor"), ["connections/[id]/items"]);
    });

    it("go with the connection, while the interfaces stay", async () => {
      const { id, call } = await landscape();
      await decideCalls(db, [{ flowId: await call("Pay"), decision: "add" }], ana, id);
      await db.delete(schema.connections).where(eq(schema.connections.id, id));
      assert.deepEqual([await flows(), (await interfaces()).length], [[], 1]);
    });
  });
});
