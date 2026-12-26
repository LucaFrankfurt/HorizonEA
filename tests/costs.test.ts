import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
delete process.env.DATABASE_URL;
delete process.env.SEED_DEMO_DATA;
for (const name of ["BASIC_AUTH_USER", "BASIC_AUTH_PASSWORD", "MCP_TOKEN", "MCP_READ_TOKEN", "MCP_ALLOWED_ORIGINS", "MCP_ENABLED"]) delete process.env[name];

const { annualCost, costOverview, costStatus, formatPayback, initiativeCosts, nextCostChange } = await import("../src/lib/costs");
const { getDb } = await import("../src/lib/db/client");
const { seedCosts } = await import("../src/lib/db/seed-costs");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const { buildDashboard } = await import("../src/lib/data/dashboard");
const { collectionHandlers, itemHandlers } = await import("../src/lib/api/crud");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { exportRows, importData, readCsv, toCsv } = await import("../src/lib/import-export");
const { handleMcpRequest } = await import("../src/lib/mcp/http");
import type { CostLine, CostModel } from "../src/lib/costs";
import type { Application, Initiative, InitiativeItem } from "../src/lib/db/schema";

const TODAY = "2027-01-15";
const line = (applicationId: string, annualAmount: number, validFrom: string | null = null, validTo: string | null = null, category: CostLine["category"] = "Operations"): CostLine => ({
  applicationId,
  category,
  annualAmount,
  validFrom,
  validTo,
});
const app = (id: string, extra: Partial<Application> = {}) =>
  ({ id, name: id.toUpperCase(), businessDomain: "Sales", lifecycleStatus: "Active", architectureState: "As-Is", goLiveDate: null, ...extra }) as Application;
const planned = (id: string, extra: Partial<Application> = {}) => app(id, { lifecycleStatus: "Planned", architectureState: "To-Be", ...extra });

describe("cost lines", () => {
  it("count on every day of their validity period, first and last day included", () => {
    const year = line("a", 100, "2027-01-01", "2027-12-31");
    assert.deepEqual(
      ["2026-12-31", "2027-01-01", "2027-12-31", "2028-01-01"].map((date) => costStatus(year, date)),
      ["future", "current", "current", "ended"],
    );
    assert.equal(costStatus(line("a", 1), TODAY), "current", "no dates = always");
  });

  it("add up when valid, and tell an unknown cost from a cost of zero", () => {
    assert.equal(annualCost([line("a", 100), line("a", 50, null, null, "Licence"), line("a", 7, "2028-01-01"), line("a", 9, null, "2026-12-31")], TODAY), 150);
    assert.equal(annualCost([line("a", 0)], TODAY), 0);
    assert.equal(annualCost([line("a", 100, "2028-01-01")], TODAY), null);
    assert.equal(annualCost([], TODAY), null);
  });

  it("announce the next day the total changes", () => {
    assert.deepEqual(nextCostChange([line("a", 100, null, "2027-03-31"), line("a", 80, "2027-04-01")], TODAY), { date: "2027-04-01", amount: 80 });
    assert.deepEqual(nextCostChange([line("a", 100, null, "2027-03-31")], TODAY), { date: "2027-04-01", amount: null });
    assert.deepEqual(nextCostChange([line("a", 100, "2027-06-01")], TODAY), { date: "2027-06-01", amount: 100 });
    assert.equal(nextCostChange([line("a", 100, null, "2027-03-31"), line("a", 100, "2027-04-01")], TODAY), null, "renewed at the same price");
    assert.equal(nextCostChange([line("a", 100, "2020-01-01", "9999-12-31")], TODAY), null, "9999-12-31 means no end");
  });
});

describe("portfolio costs", () => {
  it("sum up per domain and category and report applications without costs", () => {
    const overview = costOverview({
      applications: [app("a"), app("b", { businessDomain: "Finance" }), app("c", { lifecycleStatus: "Phase-Out" }), planned("d"), app("e", { lifecycleStatus: "Retired" }), app("f")],
      applicationCosts: [
        line("a", 100),
        line("a", 40, null, null, "Licence"),
        line("b", 500),
        line("d", 999, "2028-01-01"),
        line("e", 10),
        line("f", 0),
      ],
      today: TODAY,
    });
    assert.equal(overview.annualTotal, 650);
    assert.deepEqual(Object.entries(overview.byDomain), [["Finance", 500], ["Sales", 150]]);
    assert.deepEqual(overview.byCategory, { Licence: 40, Subscription: 0, Infrastructure: 0, Operations: 610, Support: 0 });
    assert.deepEqual([overview.applicationsWithoutCosts, overview.operationalApplications], [1, 4], "only C is unknown; F costs nothing, planned and retired ones do not count");
  });
});

describe("run costs before and after an initiative", () => {
  const compare = (
    applications: Application[],
    pairs: [string | null, string | null][],
    applicationCosts: CostLine[],
    initiative: Partial<Initiative> = {},
    items: InitiativeItem[] = pairs.map(([source, target]) => ({ initiativeId: "i", kind: "Application", sourceApplicationId: source, targetApplicationId: target }) as InitiativeItem),
  ) =>
    initiativeCosts({ applications, applicationCosts, initiativeItems: items, today: TODAY } satisfies CostModel, {
      id: "i",
      status: "In Progress",
      startDate: "2026-06-01",
      targetDate: "2027-09-30",
      budget: 1000,
      ...initiative,
    } as Initiative);

  it("compares the source at the start with the target after completion, when its costs have started", () => {
    const costs = compare([app("old"), planned("new")], [["old", "new"]], [line("old", 600, null, "2027-09-30"), line("new", 200, "2027-10-01")], { startDate: null })!;
    assert.deepEqual(costs.before, { date: TODAY, amount: 600, missing: [] });
    assert.deepEqual(costs.after, { date: "2027-10-01", amount: 200, missing: [] });
    assert.equal(costs.annualSavings, 400);
    assert.deepEqual([costs.payback.status, costs.payback.years], ["pays back", 2.5]);
    assert.match(costs.notes[0], /valid today\. After counts those valid on 01 Oct 2027/);
  });

  it("does not look better once the new application is live and costs money already", () => {
    const costs = [line("old", 100), line("new", 90, "2026-12-01")];
    const before = compare([app("old"), planned("new")], [["old", "new"]], costs)!;
    const live = compare([app("old"), app("new", { architectureState: "Both", goLiveDate: "2026-12-15" })], [["old", "new"]], costs)!;
    assert.deepEqual([before.annualSavings, live.annualSavings, live.payback.years], [10, 10, 100]);
    assert.deepEqual(live.before, { date: "2026-06-01", amount: 100, missing: [] });
  });

  it("counts a running application without a go-live date on both sides, and says so", () => {
    const both = [app("a"), app("b", { architectureState: "Both" })];
    const costs = compare(both, [["a", "b"]], [line("a", 50), line("b", 200)])!;
    assert.deepEqual([costs.before.amount, costs.after.amount, costs.annualSavings], [250, 200, 50]);
    assert.ok(costs.notes.some((note) => note === "B has no go-live date but costs money since before the initiative, so it counts on both sides. Enter the date if it is new."), costs.notes.join("\n"));
  });

  it("takes a live application without a go-live date as new when its costs started with the initiative", () => {
    const costs = compare([app("old"), app("new", { architectureState: "Both" })], [["old", "new"]], [line("old", 100), line("new", 90, "2026-12-01")])!;
    assert.deepEqual([costs.before.amount, costs.after.amount, costs.payback.years], [100, 90, 100]);
  });

  it("counts what a Retain initiative lists on both sides", () => {
    const costs = compare([app("a")], [["a", null]], [line("a", 100)], { strategy: "Retain" })!;
    assert.deepEqual([costs.applications[0].change, costs.annualSavings, costs.payback.status], ["kept", 0, "costs unchanged"]);
  });

  it("uses the first recorded costs when none are known for the start of the initiative", () => {
    const costs = compare([app("old"), planned("new")], [["old", "new"]], [line("old", 300, "2027-01-01"), line("new", 100, "2027-09-01")])!;
    assert.deepEqual([costs.before.amount, costs.before.missing, costs.annualSavings], [300, [], 200]);
    assert.ok(costs.notes.some((note) => note.startsWith("For OLD, before uses the first costs recorded after that day")), costs.notes.join("\n"));
  });

  it("counts an application once, however many mappings name it", () => {
    const costs = compare([app("a"), app("b"), planned("new")], [["a", "new"], ["b", "new"]], [line("a", 300), line("b", 300), line("new", 100, "2027-09-01")])!;
    assert.deepEqual([costs.before.amount, costs.after.amount], [600, 100]);
  });

  it("compares an application that is changed in place with itself", () => {
    const erp = app("erp", { architectureState: "Both" });
    const changed = compare([erp], [["erp", "erp"]], [line("erp", 500), line("erp", 300, null, "2027-09-30", "Licence"), line("erp", 50, "2027-10-01", null, "Subscription")])!;
    assert.deepEqual(changed.applications, [{ id: "erp", name: "ERP", change: "kept", before: 800, after: 550 }]);
    assert.equal(changed.annualSavings, 250);
    const unchanged = compare([erp], [["erp", "erp"]], [line("erp", 500)])!;
    assert.deepEqual([unchanged.payback.status, unchanged.payback.years], ["costs unchanged", null]);
    assert.ok(unchanged.notes.some((note) => /same costs are recorded .* ERP/.test(note)));
  });

  it("does not hold the full cost of an application that already runs against a consolidation", () => {
    const portal = app("portal", { architectureState: "Both", goLiveDate: "2020-01-01" });
    const costs = compare([app("old"), portal], [["old", "portal"]], [line("old", 100), line("portal", 900, null, "2027-09-30"), line("portal", 920, "2027-10-01")])!;
    assert.deepEqual([costs.before.amount, costs.after.amount, costs.annualSavings], [1000, 920, 80]);
    assert.equal(costs.applications.find((a) => a.id === "portal")!.change, "kept");
  });

  it("treats a retirement as saved and a new build as added costs", () => {
    const retired = compare([app("old")], [["old", null]], [line("old", 500)])!;
    assert.deepEqual([retired.after.amount, retired.after.missing, retired.payback.years], [0, [], 2]);
    const built = compare([planned("new")], [[null, "new"]], [line("new", 500, "2027-09-01")])!;
    assert.deepEqual([built.before.amount, built.annualSavings, built.payback.status], [0, -500, "costs rise"]);
  });

  it("says so when a cost is missing instead of looking better than it is", () => {
    const apps = [app("a"), app("b"), planned("x"), planned("y")];
    const pairs: [string, string][] = [["a", "x"], ["b", "y"]];
    const noTarget = compare(apps, pairs, [line("a", 600), line("b", 300), line("x", 100, "2027-09-01")])!;
    assert.deepEqual([noTarget.after.amount, noTarget.after.missing, noTarget.annualSavings, noTarget.payback.years], [100, ["Y"], null, null]);
    assert.equal(noTarget.payback.status, "costs missing");
    assert.match(noTarget.payback.explanation, /no run costs are recorded for Y on 01 Oct 2027/);

    const nothing = compare(apps, pairs, [])!;
    assert.deepEqual([nothing.before.amount, nothing.after.amount], [null, null]);
    assert.match(nothing.payback.explanation, /for A and B on 01 Jun 2026, nor for X and Y on 01 Oct 2027/);
  });

  it("points out costs that start after the comparison and sources that stay in the target landscape", () => {
    const costs = compare(
      [app("old", { architectureState: "Both" }), planned("new")],
      [["old", "new"]],
      [line("old", 600), line("new", 200, "2027-10-01"), line("new", 300, "2028-01-01", null, "Support")],
    )!;
    assert.ok(costs.notes.some((note) => /Not included are costs of NEW that start later/.test(note)));
    assert.ok(costs.notes.some((note) => /After assumes that OLD no longer costs anything/.test(note)));
  });

  it("never claims a payback for rising costs or without a budget", () => {
    const apps = [app("old"), planned("new")];
    const rising = compare(apps, [["old", "new"]], [line("old", 200), line("new", 600, "2027-09-01")])!;
    assert.deepEqual([rising.annualSavings, rising.payback.status, rising.payback.years], [-400, "costs rise", null]);
    assert.match(rising.payback.explanation, /rise by €400 per year/);
    const falling = [line("old", 600), line("new", 200, "2027-09-01")];
    assert.equal(compare(apps, [["old", "new"]], falling, { budget: null })!.payback.status, "budget missing");
    assert.equal(compare(apps, [["old", "new"]], falling, { budget: 0 })!.payback.years, 0);
  });

  it("looks back once the initiative is over", () => {
    const apps = [app("site", { architectureState: "Both", goLiveDate: "2019-01-01" })];
    const lines = [line("site", 60, null, "2026-08-31"), line("site", 20, "2026-09-01")];
    for (const over of [{ status: "Completed" as const, targetDate: "2026-08-31" }, { status: "In Progress" as const, targetDate: "2027-01-14" }]) {
      const costs = compare(apps, [["site", "site"]], lines, over)!;
      assert.deepEqual([costs.before.date, costs.before.amount, costs.after.date, costs.after.amount], ["2026-06-01", 60, TODAY, 20], over.status);
    }
    const replaced = compare([app("old", { lifecycleStatus: "Retired" }), app("new", { architectureState: "Both", goLiveDate: "2026-08-01" })], [["old", "new"]], [line("old", 90, null, "2026-08-31"), line("new", 40, "2026-08-01")], {
      status: "Completed",
      targetDate: "2026-08-31",
    })!;
    assert.deepEqual([replaced.before.amount, replaced.after.amount, replaced.annualSavings], [90, 40, 50]);
  });

  it("works without dates and on the last day before the target", () => {
    const apps = [app("old"), planned("new")];
    const undated = compare(apps, [["old", "new"]], [line("old", 600), line("new", 200, "2027-09-01")], { startDate: null, targetDate: null })!;
    assert.deepEqual([undated.before.date, undated.after.date, undated.payback.status], [TODAY, TODAY, "costs missing"]);
    assert.ok(undated.notes.some((note) => /costs of NEW that start later/.test(note)));
    const lastDay = compare(apps, [["old", "new"]], [line("old", 600, null, TODAY), line("new", 200, "2027-01-16")], { targetDate: TODAY })!;
    assert.deepEqual([lastDay.before.amount, lastDay.after.amount], [600, 200]);
  });

  it("has nothing to compare when only technologies are replaced", () => {
    const item = { initiativeId: "i", kind: "Technology", sourceApplicationId: null, targetApplicationId: null, sourceTechnologyId: "t1", targetTechnologyId: "t2" } as InitiativeItem;
    assert.equal(compare([app("a")], [], [line("a", 1)], {}, [item]), null);
    assert.equal(compare([app("a")], [], []), null);
  });

  it("writes the payback time without rounding it to nothing", () => {
    assert.deepEqual([0, 0.01, 0.5, 0.99, 1, 4.138, 8, 5000].map(formatPayback), ["Immediately", "1 month", "6 months", "1 year", "1 year", "4.1 years", "8 years", "More than 100 years"]);
  });
});

describe("run costs in the database", () => {
  type Json = Record<string, unknown>;
  let db: Awaited<ReturnType<typeof getDb>>;
  before(async () => {
    db = await getDb();
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });
  const model = () => loadModelFrom(db);
  const byName = async (name: string) => (await model()).applications.find((a) => a.name === name)!;

  it("ship with demo data that shows a payback, rising costs and a gap", async () => {
    const m = await model();
    const costs = (name: string) => initiativeCosts(m, m.initiatives.find((i) => i.name === name)!);
    assert.equal(costs("TMS Mainframe Exit")!.payback.status, "pays back");
    assert.equal(costs("S/4HANA Transformation")!.payback.status, "costs rise");
    assert.equal(costs("Integration Modernization")!.payback.status, "costs missing");
    assert.equal(costs("Kubernetes 1.35 Upgrade"), null);
    const { runCosts } = buildDashboard(m);
    const sum = (amounts: Record<string, number>) => Object.values(amounts).reduce((a, b) => a + b, 0);
    assert.ok(runCosts.annualTotal > 0 && runCosts.applicationsWithoutCosts > 0);
    assert.deepEqual([sum(runCosts.byDomain), sum(runCosts.byCategory)], [runCosts.annualTotal, runCosts.annualTotal]);
    for (const [name, lines] of Object.entries(seedCosts)) {
      assert.equal(new Set(lines.map(([category, , from]) => `${category} ${from ?? ""}`)).size, lines.length, `${name}: an import could not tell the lines apart`);
    }
  });

  it("are recorded, changed and deleted through the REST API", async () => {
    const { GET, POST } = collectionHandlers("applicationCost");
    const item = itemHandlers("applicationCost");
    const request = (method: string, body?: Json, query = "") =>
      new NextRequest(`http://localhost/api/application-costs${query}`, { method, headers: body && { "content-type": "application/json" }, body: body && JSON.stringify(body) });
    const { id: applicationId } = await byName("Mobile Driver App");
    const at = (id: string) => ({ params: Promise.resolve({ id }) });

    const created = await POST(request("POST", { applicationId, category: "Subscription", annualAmount: "48000", validFrom: "2026-01-01", validTo: "" }));
    assert.equal(created.status, 201);
    const row = await created.json();
    assert.deepEqual([row.annualAmount, row.validFrom, row.validTo], [48000, "2026-01-01", null]);
    assert.equal((await item.PATCH(request("PATCH", { annualAmount: 50000 }), at(row.id))).status, 200);
    assert.deepEqual((await (await GET(request("GET", undefined, `?applicationId=${applicationId}`))).json()).map((r: Json) => r.annualAmount), [50000]);

    for (const [field, body] of [
      ["annualAmount", { annualAmount: -1 }],
      ["annualAmount", { annualAmount: 10.5 }],
      ["annualAmount", { annualAmount: null }],
      ["validTo", { validTo: "2025-12-31" }],
      ["category", { category: "Coffee" }],
    ] as const) {
      const res = await item.PATCH(request("PATCH", body), at(row.id));
      assert.equal(res.status, 422, JSON.stringify(body));
      assert.ok((await res.json()).issues[field], JSON.stringify(body));
    }
    assert.equal((await item.DELETE(request("DELETE"), at(row.id))).status, 204);
  });

  it("are not duplicated by importing the same CSV file again", async () => {
    const count = async () => (await exportRows(db, "applicationCost")).rows.length;
    const before = await count();
    const { columns, rows } = await exportRows(db, "applicationCost");
    const withoutIds = columns.filter((c) => c !== "id" && c !== "applicationId");
    const unchanged = await importData(db, readCsv("applicationCost", toCsv(withoutIds, rows)), { mode: "merge" }, SYSTEM);
    assert.deepEqual([unchanged.errors, unchanged.summary.applicationCost], [[], { created: 0, updated: 0, unchanged: before }]);

    const file = "application,category,annualAmount,validFrom\nMobile Driver App,licence,1 200,05.01.2027\nMobile Driver App,Support,300,2027-1-5\n";
    for (const expected of [{ created: 2, updated: 0, unchanged: 0 }, { created: 0, updated: 0, unchanged: 2 }]) {
      const report = await importData(db, readCsv("applicationCost", file), { mode: "merge" }, SYSTEM);
      assert.deepEqual([report.errors, report.summary.applicationCost], [[], expected]);
    }
    assert.equal(await count(), before + 2);
  });

  it("are available to MCP clients with ids and totals", async () => {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost:3000/api/mcp"), { fetch: (url, init) => handleMcpRequest(new Request(url, init)) }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const call = async (name: string, args: Json = {}) => (await client.callTool({ name, arguments: args })).structuredContent as any;

    const { created } = await call("create_application_cost", { application: "Identity Provider", category: "Subscription", annualAmount: 200000 });
    const idp = (await call("get_application", { application: "Identity Provider" })).runCosts;
    assert.equal(idp.annualTotal, 200000);
    assert.deepEqual(idp.lines.map((l: Json) => [l.id, l.status]), [[created.id, "current"]]);
    await call("update_application_cost", { record: created.id, annualAmount: 210000 });
    assert.equal((await call("get_application", { application: "Identity Provider" })).runCosts.annualTotal, 210000);

    const summary = (await call("get_portfolio_summary")).runCosts;
    assert.equal(summary.annualTotal, costOverview(await model()).annualTotal);
    assert.equal(summary.currency, "EUR");
    const { items } = await call("list_applications", { sortBy: "cost", limit: 200 });
    const amounts = items.map((a: { annualCost: number | null }) => a.annualCost ?? -1);
    assert.deepEqual(amounts, [...amounts].sort((a: number, b: number) => b - a));

    const exit = (await call("get_initiative", { initiative: "TMS Mainframe Exit" })).runCosts;
    assert.deepEqual([exit.before.amount, exit.after.amount, exit.payback.years], [2900000, 1250000, 3.15]);
    assert.match((await call("get_initiative", { initiative: "Integration Modernization" })).runCosts.payback.explanation, /Event Streaming Platform/);
    assert.equal((await call("get_initiative", { initiative: "Kubernetes 1.35 Upgrade" })).runCosts, null);
    await client.close();
  });
});
