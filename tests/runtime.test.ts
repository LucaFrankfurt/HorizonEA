import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ItemKind } from "../src/lib/connections/types";
import type { ApplicationAsset } from "../src/lib/db/schema";
import type { ArchitectureState, Environment, HostingModel, IntegrationPattern } from "../src/lib/domain";
import type { PortfolioModel } from "../src/lib/risk";
import { addressText, bareAddress, isPublic, shortAddress } from "../src/lib/place-addresses";
import { calledAt, deploymentsOf, environmentOf, keepsData, pathsOf, type Deployment, type RuntimeItem } from "../src/lib/runtime";
import { placesOn, runtimeOf } from "../src/lib/runtime-view";

type Row<K extends keyof PortfolioModel> = PortfolioModel[K][number];
/** Only what the functions read. */
const row = <T>(data: Partial<T>) => data as T;

const item = (externalId: string, kind: ItemKind, recordId: string | null, more: { facts?: Record<string, string>; on?: string[]; name?: string } & Partial<RuntimeItem> = {}): RuntimeItem => {
  const { facts = {}, on = [], ...rest } = more;
  return { connectionId: "c", kind, externalId, name: externalId, decision: recordId ? "linked" : "new", recordId, missingSince: null, snapshot: { facts, technologies: [], unresolved: [], runsOn: on }, ...rest };
};
const server = (externalId: string, assetId: string | null, proxy?: string) => item(externalId, "server", assetId, { facts: proxy ? { Proxy: proxy } : {} });
const inEnvironment = (name: string, domains?: string) => ({ Project: `Shop / ${name}`, ...(domains ? { Domains: domains } : {}) });

let count = 0;
const link = (applicationId: string, assetId: string, more: Partial<ApplicationAsset> = {}) =>
  row<ApplicationAsset>({ id: `link-${++count}`, applicationId, assetId, role: null, environment: null, address: null, entryApplicationId: null, architectureState: "Both", ...more });
const asset = (id: string, environment: Environment = "Prod") => row<Row<"assets">>({ id, name: id, environment, assetType: "Server", location: null });
const app = (id: string, hostingModel: HostingModel = "Cloud") => row<Row<"applications">>({ id, name: id, hostingModel });
const ASSETS = [asset("web"), asset("data"), asset("new"), asset("lab", "Dev"), { ...asset("nas"), assetType: "Storage" as const }, { ...asset("fw"), assetType: "Network Device" as const }];
const deployments = (applicationAssets: ApplicationAsset[], items: RuntimeItem[] = []) => deploymentsOf({ assets: ASSETS, applicationAssets }, items);
/** "shop@web Prod" with what differs from the ordinary behind it. */
const text = (d: Deployment | null) => (d ? `${d.applicationId}@${d.assetId} ${d.environment}${d.state === "Both" ? "" : ` ${d.state}`}` : "outside");

const iface = (id: string, sourceApplicationId: string, targetApplicationId: string, more: Partial<Row<"interfaces">> = {}) =>
  row<Row<"interfaces">>({ id, name: id, sourceApplicationId, targetApplicationId, viaApplicationId: null, integrationPattern: "Synchronous API", direction: "Unidirectional", architectureState: "Both", ...more });
const paths = (interfaces: Row<"interfaces">[], places: Deployment[]) =>
  pathsOf({ interfaces }, places).map((p) => `${p.environment}: ${text(p.from)} → ${text(p.to)}${p.state === "Both" ? "" : ` [${p.state}]`}${p.certain ? "" : "?"}`);

describe("addresses", () => {
  it("are shortened the same way everywhere, and only what is not encrypted keeps its scheme", () => {
    assert.deepEqual(["https://shop.example.com/", "http://shop.example.com", "shop.example.com/admin", "db.internal:5432", "ftp://files.example.com"].map(shortAddress), ["shop.example.com", "http://shop.example.com", "shop.example.com/admin", "db.internal:5432", "ftp://files.example.com"]);
    assert.equal(bareAddress("HTTPS://Shop.example.com/"), bareAddress("shop.example.com"));
    assert.deepEqual([addressText([]), addressText(["https://a.example", "b.example"]), addressText(["a", "b", "c", "d", "e"]), addressText(["a", "b"], 1)], ["", "a.example, b.example", "a, b, c and 2 more", "a and 1 more"]);
  });

  it("knows public ones", () => {
    for (const address of ["shop.example.com", "https://shop.example.com:8443/path", "app.10.1.2.3.sslip.io", "8.8.8.8", "8.8.8.8:80"]) assert.ok(isPublic(address), address);
    for (const address of ["db.internal:5432", "postgres", "localhost:3000", "10.0.0.5", "http://192.168.1.10:8080", "172.20.0.3", "printer.local", "100.64.0.1", ""]) assert.ok(!isPublic(address), address);
    for (const address of ["http://billing.prod.svc:8080", "postgres.default.svc", "redis.cluster", "nas.dmz", "db.acme.loc", "erp.priv"]) assert.ok(!isPublic(address), `${address} is a name inside a cluster or network`);
    assert.ok(isPublic("shop.prod"), "a real top-level domain");
  });

  it("belong to an interface only where its calls arrive", () => {
    const at = (integrationPattern: IntegrationPattern, viaApplicationId: string | null, from: string[], to: string[], role: string | null = null) => calledAt({ integrationPattern, viaApplicationId }, { from: { addresses: from, role }, to: { addresses: to } }).join();
    assert.equal(at("Synchronous API", null, ["shop.example.com"], ["erp.example.com"]), "erp.example.com");
    assert.equal(at("Synchronous API", "gateway", [], ["erp.example.com"]), "erp.example.com", "a gateway calls the target");
    assert.equal(at("Event Streaming", "broker", [], ["erp.example.com"]), "", "the target fetches it from the broker");
    assert.equal(at("Event Streaming", null, [], ["erp.example.com"]), "erp.example.com");
    // The reader calls the owner of the database, and not under its website.
    const found = ["shop.example.com", "https://shop.example.com", "shop.example.com:5432", "postgres://db.example.com"];
    assert.equal(at("Database Integration", null, found, ["erp.example.com"]), "shop.example.com:5432,postgres://db.example.com");
    assert.equal(at("Database Integration", null, ["db.example.com", "https://db.example.com"], [], "Database"), "db.example.com", "of a database itself it is no website");
    assert.deepEqual(calledAt({ integrationPattern: "Database Integration", viaApplicationId: null }, { from: null, to: null }), []);
  });
});

describe("the environment of what a connection finds", () => {
  const of = (name: string, project?: string) => environmentOf({ name, snapshot: { facts: project ? { Project: project } : {}, technologies: [], unresolved: [], runsOn: [] } });

  it("is the one the source names, or what the name says", () => {
    assert.deepEqual([of("shop", "Shop / staging"), of("shop", "Shop / development"), of("shop", "Shop / production"), of("db-dev-1"), of("shop")], ["Staging", "Dev", "Prod", "Dev", "Prod"]);
    // The first environment of a Coolify project is called "production" until somebody renames it.
    assert.equal(of("shop-staging", "Shop / production"), "Staging");
    assert.equal(of("shop-dev", "Shop / staging"), "Staging", "the source knows better than the name");
  });

  it("does not follow from words that only contain it, or from the name of the project", () => {
    assert.deepEqual([of("device-manager"), of("contest"), of("wiki", "Dev tools / production")], ["Prod", "Prod", "Prod"]);
  });
});

describe("deployments", () => {
  it("come from the connections: server, addresses, proxy and environment", () => {
    const found = deployments([], [
      server("s1", "web", "Traefik 3.5.3"),
      item("a", "application", "shop", { on: ["s1"], facts: inEnvironment("production", "shop.example.com, www.example.com") }),
      item("b", "application", "shop", { on: ["s1"], facts: inEnvironment("staging", "staging.example.com") }),
    ]);
    assert.deepEqual(found.map(text), ["shop@web Prod", "shop@web Staging"]);
    assert.deepEqual(found[0], { applicationId: "shop", assetId: "web", environment: "Prod", state: "Both", role: null, addresses: ["shop.example.com", "www.example.com"], entryApplicationId: null, proxy: "Traefik 3.5.3", found: true });
  });

  it("leave out what nobody has decided about, what is gone, and what does not run", () => {
    const missing = { missingSince: new Date() };
    assert.deepEqual(deployments([], [
      server("s1", "web"),
      item("a", "application", null, { on: ["s1"] }),
      item("b", "application", "shop", { on: ["s1"], ...missing }),
      item("c", "repository", "shop"),
      item("d", "telemetry", "shop"),
      item("e", "host", "shop"),
      item("f", "application", "shop", { on: ["s1"], decision: "ignored" }),
    ]), []);
  });

  it("put several items of an application on one server together", () => {
    const [place, ...more] = deployments([], [
      server("s1", "web"),
      item("a", "database", "shop", { on: ["s1"] }),
      item("b", "application", "shop", { on: ["s1"], facts: { Domains: "shop.example.com" } }),
      item("c", "service", "shop", { on: ["s1"], facts: { Domains: "shop.example.com, api.example.com" } }),
    ]);
    assert.deepEqual([place.addresses, place.role, more.length], [["shop.example.com", "api.example.com"], null, 0]);
  });

  it("know a server on which only the database runs", () => {
    assert.deepEqual(deployments([], [server("s1", "data"), item("a", "database", "shop", { on: ["s1"] })]).map((d) => d.role), ["Database"]);
  });

  it("do not mix up servers of two connections with the same id", () => {
    const found = deployments([], [server("s", "web"), { ...server("s", "data"), connectionId: "d" }, { ...item("a", "application", "shop", { on: ["s"] }), connectionId: "d" }]);
    assert.deepEqual(found.map(text), ["shop@data Prod"]);
  });

  it("come from people where no connection looks, in the environment of the asset or their own", () => {
    const entered = [link("shop", "web", { address: "https://shop.example.com", role: "Application server", entryApplicationId: "cdn" }), link("shop", "web", { environment: "Staging" }), link("shop", "lab"), link("shop", "new", { architectureState: "To-Be" })];
    const places = deployments(entered);
    assert.deepEqual(places.map(text).sort(), ["shop@lab Dev", "shop@new Prod To-Be", "shop@web Prod", "shop@web Staging"]);
    assert.deepEqual(places.find((d) => d.linkId === entered[0].id), { applicationId: "shop", assetId: "web", environment: "Prod", state: "Both", role: "Application server", addresses: ["https://shop.example.com"], entryApplicationId: "cdn", proxy: null, found: false, linkId: entered[0].id });
  });

  describe("found by a connection and entered as well", () => {
    const items = [
      server("s1", "web", "Traefik"),
      item("a", "application", "shop", { on: ["s1"], facts: inEnvironment("production", "shop.example.com") }),
      item("b", "application", "shop", { on: ["s1"], facts: inEnvironment("staging", "staging.example.com") }),
    ];

    it("are one place, to which the entry adds what the connection cannot know", () => {
      const entry = link("shop", "web", { address: "https://shop.example.com/", role: "Application server", entryApplicationId: "cdn", architectureState: "As-Is" });
      const [prod, staging, ...more] = deployments([entry], items);
      assert.equal(more.length, 0);
      assert.deepEqual([prod.addresses, prod.role, prod.entryApplicationId, prod.state, prod.linkId, prod.proxy, prod.found], [["https://shop.example.com/"], "Application server", "cdn", "As-Is", entry.id, "Traefik", true], "the same address is not listed twice");
      assert.deepEqual([staging.addresses, staging.entryApplicationId, staging.state, staging.linkId], [["staging.example.com"], null, "Both", undefined], "the entry stands for the environment of the asset");
    });

    it("belong to the environment the entry names", () => {
      const [own, general] = [link("shop", "web", { environment: "Staging", entryApplicationId: "gateway" }), link("shop", "web", { entryApplicationId: "cdn" })];
      for (const order of [[own, general], [general, own]]) assert.deepEqual(deployments(order, items).map((d) => [d.environment, d.entryApplicationId, d.linkId]), [["Prod", "cdn", general.id], ["Staging", "gateway", own.id]]);
    });

    it("are not doubled by the link a connection has added for another environment than that of the asset", () => {
      const added = link("shop", "web", { role: "Runs here (staging)" });
      const [place, ...more] = deployments([added], [items[0], items[2]]);
      assert.deepEqual([text(place), place.role, place.linkId, more.length], ["shop@web Staging", null, added.id, 0]);
      const own = link("shop", "web", { environment: "Staging", address: "intern.example.com" });
      const both = deployments([added, own], [items[0], items[2]]);
      assert.deepEqual(both.map((d) => [text(d), d.linkId, d.furtherLinkIds]), [["shop@web Staging", own.id, [added.id]]], "and none of the entries is hidden");
    });

    it("keep the link a connection has added, also next to a planned production", () => {
      const [added, planned] = [link("shop", "web", { role: "Runs here (staging)" }), link("shop", "web", { environment: "Prod", architectureState: "To-Be", role: "Server" })];
      for (const order of [[added, planned], [planned, added]]) {
        const places = deployments(order, [items[0], items[2]]);
        assert.deepEqual(places.map((d) => [text(d), d.role, d.linkId, d.furtherLinkIds]), [["shop@web Staging", null, added.id, undefined], ["shop@web Prod To-Be", "Server", planned.id, undefined]]);
      }
      const several = deployments([added], [items[0], items[2], item("c", "application", "shop", { on: ["s1"], facts: inEnvironment("development") })]);
      assert.deepEqual(several.map((d) => [d.environment, d.linkId]), [["Staging", added.id], ["Dev", undefined]], "one entry is about one place");
    });

    it("stay apart from a staging copy on the same server, also when the entry leaves the environment to the asset", () => {
      const onlyStaging = [items[0], items[2]];
      const moving = [link("shop", "data", { architectureState: "As-Is" }), link("shop", "web", { architectureState: "To-Be", address: "https://shop.example.com" })];
      const places = deployments(moving, onlyStaging);
      assert.deepEqual(places.map(text).sort(), ["shop@data Prod As-Is", "shop@web Prod To-Be", "shop@web Staging"], "the planned production is still there");
      assert.deepEqual(places.filter((d) => d.assetId === "web").map((d) => [d.environment, d.addresses, d.found]).sort(), [["Prod", ["https://shop.example.com"], false], ["Staging", ["staging.example.com"], true]]);
      const [staging, prod] = deployments([link("shop", "web", { entryApplicationId: "cdn", role: "Web shop" })], onlyStaging);
      assert.deepEqual([text(staging), staging.entryApplicationId, staging.role, text(prod), prod.entryApplicationId, prod.role], ["shop@web Staging", null, null, "shop@web Prod", "cdn", "Web shop"]);
    });

    it("run there already, also when the entry still calls it planned", () => {
      assert.deepEqual(deployments([link("shop", "web", { architectureState: "To-Be" })], items.slice(0, 2)).map(text), ["shop@web Prod"]);
    });

    it("stay a database, whatever the entry calls it", () => {
      const database = [server("s1", "data"), item("a", "database", "shop", { on: ["s1"] })];
      const role = (text: string) => deployments([link("shop", "data", { role: text })], database)[0].role;
      assert.deepEqual([role("Primary database"), role("Runs here (production)"), role("Orders")], ["Primary database", "Database", "Database, Orders"]);
    });

    it("are the same place when the connection does not know the server yet", () => {
      const unplaced = [item("a", "application", "shop", { on: ["s9"], facts: { Domains: "shop.example.com" } })];
      assert.deepEqual(deployments([], unplaced).map(text), ["shop@null Prod"]);
      const entry = link("shop", "web");
      const [place, ...more] = deployments([entry, link("shop", "data", { role: "Database" }), link("shop", "new", { architectureState: "To-Be" })], unplaced);
      assert.deepEqual([text(place), place.addresses, place.linkId], ["shop@web Prod", ["shop.example.com"], entry.id]);
      assert.deepEqual(more.map(text).sort(), ["shop@data Prod", "shop@new Prod To-Be"]);
      assert.equal(deployments([entry, link("shop", "data")], unplaced).length, 3, "nothing is guessed between two servers");
    });
  });

  it("name every entry about the same place, and none of them hides that it is in use", () => {
    // The API refuses this, but a changed environment of the asset can bring two entries together.
    const [general, own] = [link("shop", "web", { architectureState: "As-Is", address: "old.example.com", role: "Old" }), link("shop", "web", { environment: "Prod", architectureState: "To-Be", address: "new.example.com", role: "New" })];
    for (const order of [[general, own], [own, general]]) {
      const [place, ...more] = deployments(order);
      assert.deepEqual([text(place), place.linkId, place.furtherLinkIds, place.role, more.length], ["shop@web Prod", own.id, [general.id], "New", 0]);
      assert.deepEqual([...place.addresses].sort(), ["new.example.com", "old.example.com"]);
    }
    const [leaving] = deployments([link("shop", "web", { environment: "Prod", architectureState: "As-Is" }), link("shop", "web", { role: "Runs here (production)" })], [server("s1", "web"), item("a", "application", "shop", { on: ["s1"] })]);
    assert.equal(text(leaving), "shop@web Prod As-Is", "the link of a connection says nothing about the state");
  });

  it("stay fast with thousands of links", () => {
    const many = Array.from({ length: 6000 }, (_, i) => link(`app-${i % 3000}`, i < 3000 ? "web" : "data"));
    const items = [server("s1", "web"), ...Array.from({ length: 3000 }, (_, i) => item(`i${i}`, "application", `app-${i}`, { on: ["s1"] }))];
    const started = performance.now();
    const places = deployments(many, items);
    assert.equal(places.length, 6000);
    assert.equal(pathsOf({ interfaces: many.slice(0, 2999).map((_, i) => iface(`f${i}`, `app-${i}`, `app-${i + 1}`)) }, places).length, 2999 * 4);
    assert.ok(performance.now() - started < 3000);
  });
});

describe("the way of an interface", () => {
  const at = (applicationId: string, assetId: string, more: Partial<ApplicationAsset> = {}) => deployments([link(applicationId, assetId, more)]);

  it("exists once for each environment in which one of its ends runs", () => {
    const places = [...at("shop", "web"), ...at("shop", "web", { environment: "Staging" }), ...at("erp", "data")];
    assert.deepEqual(paths([iface("i", "shop", "erp")], places), ["Prod: shop@web Prod → erp@data Prod", "Staging: shop@web Staging → outside?"], "nobody knows which ERP the staging copy calls");
    assert.deepEqual(paths([iface("i", "shop", "payments")], places), ["Prod: shop@web Prod → outside", "Staging: shop@web Staging → outside"], "a service outside is certain");
    assert.deepEqual(paths([iface("i", "crm", "payments")], places), []);
  });

  it("names what passes it on", () => {
    assert.deepEqual(pathsOf({ interfaces: [iface("i", "shop", "erp", { viaApplicationId: "broker" })] }, at("shop", "web")).map((p) => p.viaApplicationId), ["broker"]);
  });

  it("is only possible when several places could answer", () => {
    const erp = [...at("erp", "data"), ...at("erp", "web")];
    assert.deepEqual(paths([iface("i", "shop", "erp")], [...at("shop", "web"), ...erp]), ["Prod: shop@web Prod → erp@data Prod?", "Prod: shop@web Prod → erp@web Prod?"]);
    assert.deepEqual(paths([iface("i", "erp", "shop")], [...at("shop", "web"), ...erp]), ["Prod: erp@data Prod → shop@web Prod", "Prod: erp@web Prod → shop@web Prod"], "both callers call the same place");
  });

  it("leads to the application and not to its database, except for those who read that", () => {
    const places = [...at("shop", "web"), ...at("shop", "data", { role: "Database server" }), ...at("reports", "new")];
    assert.deepEqual(paths([iface("i", "reports", "shop")], places), ["Prod: reports@new Prod → shop@web Prod"]);
    const reads: Partial<Row<"interfaces">> = { integrationPattern: "Database Integration" };
    assert.deepEqual(paths([iface("i", "shop", "reports", reads)], places), ["Prod: shop@data Prod → reports@new Prod"]);
    // The database answers, so its place is what can be uncertain, not that of the readers.
    const readers = [...places, ...at("reports", "web")];
    assert.deepEqual(paths([iface("i", "shop", "reports", reads)], readers).filter((p) => p.endsWith("?")), []);
    assert.equal(paths([iface("i", "shop", "reports", reads)], [...readers, ...at("shop", "new", { role: "DB replica" })]).filter((p) => p.endsWith("?")).length, 4);
  });

  it("takes a server for data and application for a place of the application", () => {
    for (const role of ["Database", "Database server", "Application database", "Database, Orders", "Database and backups", "Datenbank", "Storage appliance", "DB"]) assert.ok(keepsData({ role }), role);
    // Whose data it is does not say that the application runs there.
    for (const role of ["Database for web and mobile app", "Database, web backups", "Storage for documents and web assets", "Primary database (web/app)", "Database + application logs", "Datenbank für Web und App", "Storage of the app"]) assert.ok(keepsData({ role }), role);
    for (const role of [null, "Web server", "Application & database server", "Application server + DB", "Web and database", "Anwendung und Datenbank", "Database, Application server"]) assert.ok(!keepsData({ role }), String(role));
    for (const role of ["Webserver & DB", "Application servers, database", "Anwendungsserver und Datenbank", "Mobile app + database", "Database for orders, web server", "Application (with its database)", "Web- und Datenbankserver", "Anwendungs- und Datenbankserver", "App-/DB-Server", "Server for application and database", "Server (web and database)", "Web frontend and database"]) assert.ok(!keepsData({ role }), role);
    assert.deepEqual(paths([iface("i", "shop", "erp")], [...at("shop", "web"), ...at("erp", "data", { role: "Application & database server" }), ...at("erp", "new")]), ["Prod: shop@web Prod → erp@data Prod?", "Prod: shop@web Prod → erp@new Prod?"]);
  });

  it("leads neither to storage nor to network devices, whatever their role says", () => {
    const shop = [...at("shop", "nas", { role: "Redis cache" }), ...at("shop", "fw", { role: "Load balancer" }), ...at("shop", "web")];
    assert.deepEqual(paths([iface("i", "erp", "shop")], [...at("erp", "data"), ...shop]), ["Prod: erp@data Prod → shop@web Prod"]);
    assert.deepEqual(paths([iface("i", "shop", "erp", { integrationPattern: "Database Integration" })], [...at("erp", "data"), ...shop]), ["Prod: shop@nas Prod → erp@data Prod"], "whoever reads the data goes to the storage");
    assert.deepEqual(paths([iface("i", "erp", "shop")], shop.slice(0, 2)), ["Prod: outside → shop@nas Prod"], "as long as nothing better is known");
    assert.deepEqual(paths([iface("i", "erp", "shop")], shop.slice(1, 2)), ["Prod: outside → shop@fw Prod"]);
    // What a connection has seen running there does run there.
    const [found] = deployments([], [server("s1", "nas"), item("a", "application", "shop", { on: ["s1"] })]);
    assert.ok(!keepsData(found));
  });

  it("does not take the storage or the firewall for the server a connection could not name", () => {
    const unplaced = [item("a", "application", "shop", { on: ["s9"], facts: { Domains: "shop.example.com" } })];
    for (const device of ["nas", "fw"]) assert.deepEqual(deployments([link("shop", "web"), link("shop", device)], unplaced).filter((d) => d.found).map(text), ["shop@web Prod"], device);
    assert.deepEqual(deployments([link("shop", "fw")], unplaced).map(text).sort(), ["shop@fw Prod", "shop@null Prod"]);
  });

  it("keeps the current and the target landscape apart", () => {
    const moving = [...at("erp", "data", { architectureState: "As-Is" }), ...at("erp", "new", { architectureState: "To-Be" })];
    assert.deepEqual(paths([iface("i", "shop", "erp")], [...at("shop", "web"), ...moving]), ["Prod: shop@web Prod → erp@data Prod As-Is [As-Is]", "Prod: shop@web Prod → erp@new Prod To-Be [To-Be]"], "a planned move makes nothing uncertain");
    const state = (architectureState: ArchitectureState) => paths([iface("i", "shop", "erp", { architectureState })], [...at("shop", "web"), ...moving]);
    assert.deepEqual([state("As-Is").length, state("To-Be").length], [1, 1]);
    assert.deepEqual(paths([iface("i", "shop", "erp")], [...at("shop", "web"), ...moving.slice(1)]), ["Prod: shop@web Prod → outside [As-Is]?", "Prod: shop@web Prod → erp@new Prod To-Be [To-Be]"], "until then its place is not known");
    const second = [...at("shop", "web"), ...at("erp", "data"), ...moving.slice(1)];
    assert.deepEqual(paths([iface("i", "shop", "erp")], second), ["Prod: shop@web Prod → erp@data Prod [As-Is]", "Prod: shop@web Prod → erp@data Prod [To-Be]?", "Prod: shop@web Prod → erp@new Prod To-Be [To-Be]?"], "a second place that is only planned makes the way of today no less certain");
  });
});

describe("how an application runs", () => {
  const model = (interfaces: Row<"interfaces">[]) => ({ applications: [app("shop"), app("erp"), app("cdn", "SaaS"), app("payments", "SaaS"), app("broker"), app("crm")], assets: ASSETS, interfaces });
  const end = (interfaces: Row<"interfaces">[], links: ApplicationAsset[], environment: Environment = "Prod") =>
    runtimeOf(model(interfaces), deployments(links), "shop")
      .find((r) => r.environment === environment)!
      .otherEnds.map((e) => [e.flow, e.partner.name, e.places.map((p) => p.asset!.name).join("+"), e.state, e.elsewhere.join()].join(" "));

  it("starts with production, and with what answers calls", () => {
    const links = [link("shop", "lab"), link("shop", "data", { role: "Database" }), link("shop", "new", { architectureState: "To-Be" }), link("shop", "web", { entryApplicationId: "cdn" }), link("shop", "web", { environment: "Staging" })];
    const runtime = runtimeOf(model([]), deployments(links), "shop");
    assert.deepEqual(runtime.map((r) => [r.environment, r.places.map((p) => p.asset!.name)]), [["Prod", ["web", "new", "data"]], ["Staging", ["web"]], ["Dev", ["lab"]]]);
    assert.deepEqual([runtime[0].places[0].entry, runtime[0].places[0].linkId], [{ id: "cdn", name: "cdn" }, links[3].id]);
    assert.deepEqual(runtimeOf(model([]), deployments(links), "erp"), [], "nothing is known");
  });

  it("says for each interface where the other end is", () => {
    const interfaces = [iface("a", "shop", "erp"), iface("b", "crm", "shop"), iface("c", "shop", "payments", { viaApplicationId: "broker" }), iface("d", "erp", "shop", { direction: "Bidirectional" }), iface("e", "erp", "crm")];
    const links = [link("shop", "web"), link("shop", "lab"), link("erp", "data")];
    assert.deepEqual(end(interfaces, links), ["outbound erp data Both ", "inbound crm  Both ", "outbound payments  Both ", "both erp data Both "]);
    assert.deepEqual(end(interfaces, links, "Dev")[0], "outbound erp  Both Prod", "it only runs elsewhere");
    assert.equal(runtimeOf(model(interfaces), deployments(links), "shop")[0].otherEnds[2].via!.name, "broker");
  });

  it("does not say that the other end is only known here", () => {
    const planned = [link("shop", "web"), link("erp", "new", { architectureState: "To-Be" })];
    assert.deepEqual(end([iface("a", "shop", "erp", { architectureState: "As-Is" })], planned), ["outbound erp  As-Is "], "its place belongs to the other landscape");
    const elsewhere = [...planned, link("erp", "lab", { architectureState: "As-Is" }), link("erp", "web", { environment: "Staging", architectureState: "To-Be" })];
    assert.deepEqual(end([iface("a", "shop", "erp", { architectureState: "As-Is" })], elsewhere), ["outbound erp  As-Is Dev"]);
    assert.deepEqual(end([iface("a", "shop", "erp")], elsewhere.slice(0, 1).concat(elsewhere.slice(2))), ["outbound erp  Both Staging,Dev"], "an interface of both landscapes");
  });

  it("lists every place of the other end once, however many places the application has itself", () => {
    const links = [link("shop", "web"), link("shop", "new"), link("erp", "data", { architectureState: "As-Is" }), link("erp", "web")];
    assert.deepEqual(end([iface("a", "shop", "erp")], links), ["outbound erp data+web Both "]);
    const [runsIn] = runtimeOf(model([iface("a", "shop", "erp")]), deployments(links), "shop");
    assert.deepEqual(runsIn.otherEnds[0].places.map((p) => p.state), ["As-Is", "Both"]);
  });

  it("knows whether one of several places answers, or all of them call", () => {
    const answers = (source: string, target: string, integrationPattern: IntegrationPattern) => runtimeOf(model([iface("a", source, target, { integrationPattern })]), deployments([link("shop", "web")]), "shop")[0].otherEnds[0].answers;
    assert.deepEqual([answers("shop", "erp", "Synchronous API"), answers("erp", "shop", "Synchronous API"), answers("shop", "erp", "Database Integration"), answers("erp", "shop", "Database Integration")], [true, false, false, true]);
  });

  it("names the address the interface uses at the other end, not where a caller is reached itself", () => {
    const addresses = (iface_: Row<"interfaces">) => runtimeOf(model([iface_]), deployments([link("shop", "web"), link("erp", "data", { address: "https://erp.example.com" })]), "shop")[0].otherEnds[0].places[0].calledAt;
    assert.deepEqual([addresses(iface("a", "shop", "erp")), addresses(iface("b", "erp", "shop"))], [["https://erp.example.com"], []]);
  });

  it("is shown on the asset as well", () => {
    const places = deployments([link("shop", "web"), link("crm", "web"), link("shop", "web", { environment: "Staging" }), link("erp", "data")]);
    assert.deepEqual(placesOn(model([]), places, "web").map((p) => `${p.application.name} ${p.environment}`), ["crm Prod", "shop Prod", "shop Staging"]);
  });
});
