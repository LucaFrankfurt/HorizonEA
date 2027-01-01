import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { INTEGRATION_PATTERNS, type ArchitectureState, type IntegrationPattern } from "../src/lib/domain";
import { analyzeImpact, flowsInView, impactByLandscape, impactInView, withFoundEnvironments, type ImpactModel, type ImpactStart, type Landscape } from "../src/lib/impact";
import type { Deployment } from "../src/lib/runtime";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

type Link = [source: string, target: string, pattern?: IntegrationPattern, options?: { both?: boolean; state?: ArchitectureState; via?: string }];

/** Applications are named by a letter and exist in both states unless `overrides` says otherwise. */
function landscape(links: Link[], overrides: Record<string, Partial<ImpactModel["applications"][number]>> = {}): ImpactModel {
  const names = [...new Set([...links.flatMap(([a, b]) => [a, b]), ...Object.keys(overrides)])];
  return {
    applications: names.map((name) => ({ id: name, name, businessDomain: "X", criticality: "Tier 2", lifecycleStatus: "Active", architectureState: "Both", ...overrides[name] })),
    interfaces: links.map(([source, target, integrationPattern = "Synchronous API", { both, state, via } = {}], i) => ({
      id: `i${i}`,
      name: `${source}-${target}`,
      sourceApplicationId: source,
      targetApplicationId: target,
      viaApplicationId: via ?? null,
      integrationPattern,
      direction: both ? "Bidirectional" : "Unidirectional",
      architectureState: state ?? "Both",
    })),
  };
}
/** A flow whose steps are written as "A-B" for the interface between the two, "B>A" for the same one the other way round, or "A" for inside an application; `at` changes their place in the order. */
function flow(model: ImpactModel, id: string, steps: string[], at = steps.map((_, i) => i + 1)): ImpactModel {
  const added = steps.map((text, i) => {
    const interfaceId = model.interfaces.find(({ name }) => name === (text.includes(">") ? text.split(">").reverse().join("-") : text))?.id ?? null;
    return { id: `${id}${i}`, flowId: id, name: text, position: at[i], interfaceId, applicationId: interfaceId ? null : text, dataObjectId: null, direction: text.includes(">") ? ("Target to source" as const) : ("Source to target" as const), notes: null, revision: 1, createdAt: new Date(i), updatedAt: new Date(i) };
  });
  return { ...model, flows: [...(model.flows ?? []), { id, name: id }], flowSteps: [...(model.flowSteps ?? []), ...added] };
}
type Hosting = NonNullable<ImpactModel["applicationAssets"]>[number];
const runs = (applicationId: string, assetId: string, more: Partial<Hosting> = {}): Hosting => ({ id: `${applicationId}@${assetId}`, applicationId, assetId, role: null, environment: null, entryApplicationId: null, architectureState: "Both", ...more });
const PROD_AND_DEV: ImpactModel["assets"] = [{ id: "prod", name: "prod", environment: "Prod", operatingSystemId: "linux" }, { id: "dev", name: "dev", environment: "Dev", operatingSystemId: "linux" }];
const app = (id: string): ImpactStart => ({ type: "application", id });
/** "B1" = B at distance 1; a question mark for what is not certain. */
const affected = (model: ImpactModel, start: ImpactStart, state: Landscape = "As-Is") => analyzeImpact(model, start, state).map((a) => `${a.name}${a.distance}${a.certain ? "" : "?"}`);

describe("impact analysis", () => {
  it("decides by the integration pattern who depends on whom", () => {
    const expected: Record<IntegrationPattern, [sourceFails: string[], targetFails: string[]]> = {
      "Synchronous API": [[], ["S1"]],
      "Asynchronous Messaging": [["T1"], []],
      "Event Streaming": [["T1"], []],
      "File Transfer": [["T1"], []],
      "ETL / Batch": [["T1"], []],
      "Database Integration": [["T1"], ["S1?"]],
    };
    for (const pattern of INTEGRATION_PATTERNS) {
      const one = landscape([["S", "T", pattern]]);
      assert.deepEqual([affected(one, app("S")), affected(one, app("T"))], expected[pattern], pattern);
      const both = landscape([["S", "T", pattern, { both: true }]]);
      assert.deepEqual([affected(both, app("S")), affected(both, app("T"))], [["T1"], ["S1"]], `${pattern}, bidirectional`);
    }
  });

  it("follows several steps and reports distance and path", () => {
    // B calls A, C receives events from B, D reads a file of C; E calls D.
    const model = landscape([["B", "A"], ["B", "C", "Event Streaming"], ["C", "D", "File Transfer"], ["E", "D"], ["A", "X"]]);
    const result = analyzeImpact(model, app("A"), "As-Is");
    assert.deepEqual(result.map((r) => [r.name, r.distance]), [["B", 1], ["C", 2], ["D", 3], ["E", 4]]);
    assert.deepEqual(result[3].path.map((step) => [step.via, step.name, step.integrationPattern, step.to.name]), [
      ["interface", "B-A", "Synchronous API", "B"],
      ["interface", "B-C", "Event Streaming", "C"],
      ["interface", "C-D", "File Transfer", "D"],
      ["interface", "E-D", "Synchronous API", "E"],
    ]);
    for (const row of result) assert.equal(row.path.length, row.distance);
  });

  it("ends in cycles and never lists the start", () => {
    const model = landscape([["A", "B"], ["B", "C"], ["C", "A"], ["A", "C", "ETL / Batch", { both: true }]]);
    assert.deepEqual(affected(model, app("A")), ["C1", "B2"]);
  });

  it("takes the shortest path, but a certain one before a shorter possible one", () => {
    assert.deepEqual(affected(landscape([["B", "A"], ["C", "B"], ["C", "A"]]), app("A")), ["B1", "C1"]);
    const model = landscape([["C", "A", "Database Integration"], ["B", "A"], ["C", "B"], ["C", "D", "Event Streaming"]]);
    assert.deepEqual(affected(model, app("A")), ["B1", "C2", "D3"]);
    // Without the detour through B, everything behind the database is only possible.
    assert.deepEqual(affected(landscape([["C", "A", "Database Integration"], ["C", "D", "Event Streaming"]]), app("A")), ["C1?", "D2?"]);
  });

  it("orders by distance, then criticality", () => {
    const model = landscape([["B", "A"], ["C", "A"], ["D", "A", "Database Integration"], ["E", "A"], ["F", "E"]], {
      C: { criticality: "Tier 1" },
      D: { criticality: "Tier 1" },
      E: { criticality: "Tier 3" },
      F: { criticality: "Tier 1" },
    });
    assert.deepEqual(affected(model, app("A")), ["C1", "D1?", "B1", "E1", "F2"]);
  });

  it("keeps the current and the target landscape apart", () => {
    const model = landscape([["B", "A", "Synchronous API", { state: "As-Is" }], ["C", "B", "Synchronous API", { state: "To-Be" }], ["D", "A"], ["N", "A"], ["O", "A"]], {
      N: { architectureState: "To-Be" },
      O: { architectureState: "As-Is" },
    });
    assert.deepEqual(affected(model, app("A"), "As-Is"), ["B1", "D1", "O1"]);
    assert.deepEqual(affected(model, app("A"), "To-Be"), ["D1", "N1"]);
    assert.deepEqual(affected(model, app("O"), "To-Be"), [], "does not exist there");

    const both = impactByLandscape(model, app("A"));
    const view = (mode: "as-is" | "to-be" | "delta") => impactInView(mode, (state) => both[state].affected).map((row) => `${row.name} ${row.state}`);
    assert.deepEqual(view("as-is"), ["B As-Is", "D As-Is", "O As-Is"]);
    assert.deepEqual(view("to-be"), ["D To-Be", "N To-Be"]);
    assert.deepEqual(view("delta"), ["B As-Is", "D Both", "N To-Be", "O As-Is"]);
  });

  it("leaves out retired applications and what lies behind them", () => {
    const model = landscape([["B", "A"], ["C", "B"], ["D", "A"]], { B: { lifecycleStatus: "Retired" } });
    assert.deepEqual(affected(model, app("A")), ["D1"]);
    assert.deepEqual(affected(model, app("B")), ["C1"], "as a start it shows who still points to it");
  });

  it("starts from assets, technologies and platforms", () => {
    const model: ImpactModel = {
      ...landscape([["C", "A"], ["D", "B"]]),
      assets: PROD_AND_DEV,
      applicationAssets: [runs("A", "prod", { id: "h1", role: "Database" }), runs("B", "dev", { id: "h2" })],
      applicationTechnologies: [{ id: "u1", applicationId: "D", technologyId: "linux", usage: "Runtime" }],
    };
    assert.deepEqual(affected(model, { type: "asset", id: "prod" }), ["A1", "C2"]);
    assert.deepEqual(affected(model, { type: "asset", id: "dev" }), ["B1?", "D2?"], "outside production the effect is not certain");
    const linux = analyzeImpact(model, { type: "technology", id: "linux" }, "As-Is");
    assert.deepEqual(linux.map((a) => `${a.name}${a.distance}${a.certain ? "" : "?"}`), ["D1", "A2", "B2?", "C3"]);
    assert.deepEqual(linux[3].path.map((step) => [step.via, step.id, step.name, step.to.type, step.to.name]), [
      ["platform", "prod", null, "asset", "prod"],
      ["hosting", "h1", "Database", "application", "A"],
      ["interface", "i0", "C-A", "application", "C"],
    ]);
    assert.deepEqual(affected(model, { type: "technology", id: "unused" }), []);
  });

  it("breaks an interface for whoever depends on it when what passes it on goes away", () => {
    const via = { via: "V" };
    const model = landscape([["B", "A", "Synchronous API", via], ["P", "Q", "Event Streaming", via], ["O", "R", "Database Integration", via], ["X", "Y", "File Transfer", { ...via, both: true }], ["C", "B"], ["M", "N"]], { V: {} });
    assert.deepEqual(affected(model, app("V")), ["B1", "Q1", "R1", "X1", "Y1", "O1?", "C2"], "the called application and the sender go on");
    const [direct] = analyzeImpact(model, app("V"), "As-Is");
    assert.deepEqual([direct.path[0].via, direct.path[0].id, direct.path[0].name], ["interface", "i0", "B-A"]);
    assert.deepEqual(affected(model, app("A")), ["B1", "C2"], "the ends depend on each other as before");
    // A broker on a server: the server takes the interfaces with it.
    assert.deepEqual(affected({ ...model, assets: PROD_AND_DEV, applicationAssets: [runs("V", "prod")] }, { type: "asset", id: "prod" }).slice(0, 2), ["V1", "B2"]);
    const planned = landscape([["B", "A", "Synchronous API", via]], { V: { architectureState: "To-Be" } });
    assert.deepEqual([affected(planned, app("V"), "As-Is"), affected(planned, app("V"), "To-Be")], [[], ["B1"]]);
  });

  it("takes the environment of the link before that of the asset", () => {
    const model = (...applicationAssets: Hosting[]): ImpactModel => ({ ...landscape([], { A: {}, B: {} }), assets: PROD_AND_DEV, applicationAssets });
    const lost = (id: string, ...links: Hosting[]) => affected(model(...links), { type: "asset", id });
    assert.deepEqual(lost("prod", runs("A", "prod", { environment: "Staging" })), ["A1?"], "a staging copy on a production server");
    assert.deepEqual(lost("dev", runs("A", "dev", { environment: "Prod" })), ["A1"]);
    assert.deepEqual(lost("prod", runs("A", "prod", { environment: "Staging" }), runs("A", "prod", { id: "p", environment: "Prod" })), ["A1"], "it is there in production as well");
  });

  it("takes the environment in which a connection has found the application, not that of the asset", () => {
    const place = (applicationId: string, assetId: string, environment: Deployment["environment"]): Deployment => ({ applicationId, assetId, environment, state: "Both", role: null, addresses: [], entryApplicationId: null, proxy: null, found: true });
    const lost = (assetId: string, link: Hosting, ...found: Deployment[]) => affected(withFoundEnvironments({ ...landscape([], { A: {} }), assets: PROD_AND_DEV, applicationAssets: [link] }, found), { type: "asset", id: assetId });
    const added = { role: "Runs here (staging)" };
    assert.deepEqual(lost("prod", runs("A", "prod", added), place("A", "prod", "Staging")), ["A1?"], "only the staging copy runs on this production server");
    assert.deepEqual(lost("prod", runs("A", "prod", added), place("A", "prod", "Staging"), place("A", "prod", "Prod")), ["A1"], "production came later, and the link stays as it is");
    assert.deepEqual(lost("dev", runs("A", "dev", added), place("A", "dev", "Prod"), place("B", "dev", "Dev")), ["A1"]);
    assert.deepEqual(lost("prod", runs("A", "prod"), place("A", "prod", "Staging")), ["A1"], "what people enter stands for the asset");
    assert.deepEqual(lost("prod", runs("A", "prod", { ...added, environment: "Dev" }), place("A", "prod", "Prod")), ["A1?"], "or for what they say");
    assert.deepEqual(lost("prod", runs("A", "prod", added), place("A", "prod", "Staging"), { ...place("A", "prod", "Prod"), found: false, state: "To-Be" }), ["A1?"], "what somebody plans there was not found");
  });

  it("counts a planned or outgoing place only in its landscape", () => {
    const model: ImpactModel = { ...landscape([], { A: {}, B: {} }), assets: PROD_AND_DEV, applicationAssets: [runs("A", "prod", { architectureState: "As-Is" }), runs("B", "prod", { architectureState: "To-Be" })] };
    assert.deepEqual([affected(model, { type: "asset", id: "prod" }, "As-Is"), affected(model, { type: "asset", id: "prod" }, "To-Be")], [["A1"], ["B1"]]);
  });

  describe("an application in front of another one", () => {
    const behind = (...applicationAssets: Hosting[]) => affected({ ...landscape([["C", "A"]], { E: {}, F: {} }), assets: [...PROD_AND_DEV!, { id: "prod2", name: "prod2", environment: "Prod", operatingSystemId: null }], applicationAssets }, app("E"));
    const E = { entryApplicationId: "E" };

    it("takes it along when every place in production is reached through it", () => {
      assert.deepEqual(behind(runs("A", "prod", E)), ["A1", "C2"]);
      assert.deepEqual(behind(runs("A", "prod", E), runs("A", "prod2", E), runs("A", "dev")), ["A1", "C2"], "what is not production does not matter");
      assert.deepEqual(behind(runs("A", "prod", E), runs("A", "prod2", { role: "Database server" })), ["A1", "C2"], "nobody calls the database from outside");
      assert.deepEqual(behind(runs("A", "prod", { ...E, role: "Application & database server" })), ["A1", "C2"], "the application is there as well");
      const devices: ImpactModel["assets"] = [{ id: "nas", name: "nas", environment: "Prod", assetType: "Storage" }, { id: "fw", name: "fw", environment: "Prod", assetType: "Network Device" }];
      const model: ImpactModel = { ...landscape([], { A: {}, E: {} }), assets: [...PROD_AND_DEV!, ...devices], applicationAssets: [runs("A", "prod", E), runs("A", "nas", { role: "File share" }), runs("A", "fw", { role: "Load balancer" })] };
      assert.deepEqual(affected(model, app("E")), ["A1"], "nor is it reached on a storage or network device");
      for (const device of ["nas", "fw"]) assert.deepEqual(affected({ ...model, applicationAssets: [runs("A", device, E)] }, app("E")), ["A1"], `${device} is the only place, so it is where calls lead`);
    });

    it("only may take it along when it is reached another way, or not in production", () => {
      assert.deepEqual(behind(runs("A", "prod", E), runs("A", "prod2")), ["A1?", "C2?"]);
      assert.deepEqual(behind(runs("A", "prod", E), runs("A", "prod2", { entryApplicationId: "F" })), ["A1?", "C2?"]);
      assert.deepEqual(behind(runs("A", "prod"), runs("A", "dev", E)), ["A1?", "C2?"]);
      assert.deepEqual(behind(runs("A", "prod", { ...E, environment: "Staging" })), ["A1?", "C2?"]);
      assert.deepEqual(behind(runs("A", "prod")), []);
    });

    it("is decided in each landscape", () => {
      const model: ImpactModel = { ...landscape([], { A: {}, E: {} }), assets: PROD_AND_DEV, applicationAssets: [runs("A", "prod", { ...E, architectureState: "As-Is" }), runs("A", "dev", { environment: "Prod", architectureState: "To-Be" })] };
      const [step] = analyzeImpact(model, app("E"), "As-Is")[0].path;
      assert.deepEqual([step.via, step.id, step.certain], ["entry", "A@prod", true]);
      assert.deepEqual(affected(model, app("E"), "To-Be"), []);
    });
  });

  describe("flows", () => {
    /** "order 2 A-B: B" = the flow "order" stops at step 2, which is called A-B and needs B; a question mark when it only may be affected. */
    const stopped = (model: ImpactModel, start: ImpactStart, state: Landscape = "As-Is") => impactByLandscape(model, start)[state].flows.map((f) => `${f.name}${f.certain ? "" : "?"} ${f.step.number} ${f.step.name}: ${f.application.name}`);

    it("stop when a step needs what goes away", () => {
      // Shop calls Pay, Pay sends to Books through a broker, Books is read by Report.
      let model = landscape([["Shop", "Pay"], ["Pay", "Books", "File Transfer", { via: "Hub" }], ["Books", "Report", "Database Integration"], ["Crm", "Mail"]], { Hub: {} });
      model = flow(model, "order", ["Shop", "Shop-Pay", "Pay>Shop", "Pay-Books"], [1, 2, 2, 5]);
      model = flow(model, "contact", ["Crm", "Crm-Mail"]);
      assert.deepEqual(stopped(model, app("Pay")), ["order 2a Shop-Pay: Pay"], "the shop is affected as well, but this step says why");
      assert.deepEqual(stopped(model, app("Hub")), ["order 3 Pay-Books: Hub"], "what passes it on is needed as well");
      assert.deepEqual(stopped(model, app("Books")), ["order 3 Pay-Books: Books"], "without the receiver the step is pointless, although the sender goes on");
      assert.deepEqual(stopped(model, app("Mail")), ["contact 2 Crm-Mail: Mail"]);
      assert.deepEqual(stopped(model, app("Report")), ["order? 3 Pay-Books: Books"], "the owner of the database only may be affected");
      assert.deepEqual(stopped(flow(landscape([["A", "B", "Event Streaming"]], { X: {} }), "f", ["A-B"]), app("X")), []);
      const [hit] = impactByLandscape(model, app("Hub"))["As-Is"].flows;
      assert.deepEqual(hit, { id: "order", name: "order", certain: true, step: { id: "order3", number: "3", name: "Pay-Books" }, application: { id: "Hub", name: "Hub" } });
    });

    it("only may be affected when they need an application that loses a part of what it does", () => {
      // Everything goes through the shop, which calls three services.
      let model = landscape([["Shop", "Mail"], ["Shop", "Pay"], ["Shop", "Domains"]], { Cdn: {} });
      model = flow(model, "order", ["Shop-Pay", "Shop", "Shop-Mail"]);
      model = flow(model, "remind", ["Shop-Mail"]);
      model = flow(model, "new domain", ["Shop-Domains"]);
      assert.deepEqual(stopped(model, app("Mail")), ["order 3 Shop-Mail: Mail", "remind 1 Shop-Mail: Mail", "new domain? 1 Shop-Domains: Shop"]);
      assert.deepEqual(stopped(model, app("Domains")), ["new domain 1 Shop-Domains: Domains", "order? 1 Shop-Pay: Shop", "remind? 1 Shop-Mail: Shop"]);
      assert.deepEqual(stopped(model, app("Shop")), ["new domain 1 Shop-Domains: Shop", "order 1 Shop-Pay: Shop", "remind 1 Shop-Mail: Shop"]);
      const behind = { ...model, assets: PROD_AND_DEV, applicationAssets: [runs("Shop", "prod", { entryApplicationId: "Cdn" })] };
      assert.deepEqual(affected(behind, app("Cdn")), ["Shop1"], "certain, as nobody reaches it from outside");
      assert.deepEqual(stopped(behind, app("Cdn")), ["new domain? 1 Shop-Domains: Shop", "order? 1 Shop-Pay: Shop", "remind? 1 Shop-Mail: Shop"], "but what it does by itself goes on");
      const hosted = { ...behind, applicationAssets: [runs("Cdn", "prod"), runs("Shop", "dev", { environment: "Prod", entryApplicationId: "Cdn" })] };
      assert.deepEqual(stopped(hosted, { type: "asset", id: "prod" }), ["new domain? 1 Shop-Domains: Shop", "order? 1 Shop-Pay: Shop", "remind? 1 Shop-Mail: Shop"], "the same when the one in front goes down with its server");
    });

    it("name the step that is nearest to what goes away when none needs that itself", () => {
      const model = flow(landscape([["B", "A"], ["C", "B"], ["D", "C"], ["C", "X"], ["B", "Y"]]), "f", ["D", "C-X", "B-Y", "B"]);
      assert.deepEqual(stopped(model, app("A")), ["f? 3 B-Y: B"]);
    });

    it("name a step that stops first, then one that surely is affected, and come in that order as well", () => {
      let model = landscape([["Owner", "Reader", "Database Integration"], ["Reader", "Next", "Event Streaming"], ["Next", "Last", "Event Streaming"], ["Owner", "Other", "Event Streaming"]]);
      model = flow(model, "a-perhaps", ["Owner-Other"]);
      model = flow(model, "b-both", ["Owner-Other", "Reader-Next"]);
      model = flow(model, "c-further", ["Owner", "Last"]);
      assert.deepEqual(stopped(model, app("Reader")), ["b-both 2 Reader-Next: Reader", "a-perhaps? 1 Owner-Other: Owner", "c-further? 2 Last: Last"], "the last one surely gets nothing any more, which counts for more than that the owner is nearer");
    });

    it("stop with an asset or a technology, through the applications there", () => {
      const model = flow({ ...landscape([["C", "A"]], { B: {} }), assets: PROD_AND_DEV, applicationAssets: [runs("A", "prod"), runs("B", "dev")], applicationTechnologies: [{ id: "u", applicationId: "B", technologyId: "java", usage: null }] }, "f", ["B", "C-A"]);
      assert.deepEqual(stopped(model, { type: "asset", id: "prod" }), ["f 2 C-A: A"]);
      assert.deepEqual(stopped(model, { type: "asset", id: "dev" }), ["f? 1 B: B"]);
      assert.deepEqual(stopped(model, { type: "technology", id: "java" }), ["f 1 B: B"]);
      assert.deepEqual(stopped(model, { type: "technology", id: "unused" }), []);
    });

    it("stop with everything that goes down there, but not with who only calls it", () => {
      let model: ImpactModel = { ...landscape([["Shop", "Stock"]], { Books: {} }), assets: [{ id: "prod", name: "prod", environment: "Prod", operatingSystemId: "linux" }], applicationAssets: [runs("Stock", "prod"), runs("Books", "prod")], applicationTechnologies: [{ id: "u", applicationId: "Stock", technologyId: "linux", usage: null }] };
      model = flow(model, "pay", ["Shop"]);
      model = flow(model, "order", ["Shop", "Shop-Stock"]);
      model = flow(model, "close the month", ["Books"]);
      const all = ["close the month 1 Books: Books", "order 2 Shop-Stock: Stock", "pay? 1 Shop: Shop"];
      assert.deepEqual(stopped(model, { type: "asset", id: "prod" }), all);
      assert.deepEqual(stopped(model, { type: "technology", id: "linux" }), all, "also through the platform of the asset");
      const order = flow({ ...model, applications: [...model.applications, ...landscape([], { Early: {} }).applications], interfaces: [...model.interfaces, { ...model.interfaces[0], id: "early", name: "Early-Stock", sourceApplicationId: "Early" }] }, "two steps", ["Early", "Books"]);
      assert.deepEqual(stopped(order, { type: "technology", id: "linux" }).at(-2), "two steps 2 Books: Books", "both are two steps away, but only the books go down");
      // As far away over the interface as through the platform: it runs there as well, so it goes down.
      const both = { ...model, applicationAssets: [...model.applicationAssets!, runs("Shop", "prod")] };
      assert.deepEqual(stopped(both, { type: "technology", id: "linux" }), ["close the month 1 Books: Books", "order 2 Shop-Stock: Stock", "pay 1 Shop: Shop"]);
    });

    it("are looked at in each landscape on its own", () => {
      const model = flow(landscape([["Shop", "Old", "Event Streaming", { state: "As-Is" }], ["Shop", "New", "Event Streaming", { state: "To-Be" }], ["Shop", "Old2", "Event Streaming", { via: "Hub" }]], { New: { architectureState: "To-Be" }, Hub: { architectureState: "As-Is" } }), "f", ["Shop-Old", "Shop-New", "Shop-Old2"]);
      assert.deepEqual([stopped(model, app("Old")), stopped(model, app("Old"), "To-Be")], [["f 1 Shop-Old: Old"], []]);
      assert.deepEqual([stopped(model, app("New")), stopped(model, app("New"), "To-Be")], [[], ["f 1 Shop-New: New"]]);
      assert.deepEqual([stopped(model, app("Hub")), stopped(model, app("Hub"), "To-Be")], [["f 2 Shop-Old2: Hub"], []], "an application that is not there any more cannot go away");
      const view = (start: string, mode: "as-is" | "to-be" | "delta") => flowsInView(mode, (state) => impactByLandscape(model, app(start))[state].flows).map((f) => `${f.name} ${f.state}`);
      assert.deepEqual([view("Shop", "delta"), view("Old", "delta"), view("New", "delta"), view("New", "as-is")], [["f Both"], ["f As-Is"], ["f To-Be"], []]);
      const moved = flow(landscape([["Shop", "Old", "Synchronous API", { state: "As-Is" }], ["Shop", "New", "Synchronous API", { state: "To-Be" }], ["Shop", "Old"]]), "g", ["Shop-Old", "Shop-New"]);
      assert.deepEqual(flowsInView("delta", (state) => impactByLandscape(moved, app("Old"))[state].flows).map((f) => [f.certain, f.state]), [[true, "As-Is"], [false, "To-Be"]], "it stops today, and only may be affected later");
    });
  });

  it("stays fast in a large landscape", () => {
    const links = Array.from({ length: 3000 }, (_, i): Link => [`n${i + 1}`, `n${i % 7 ? i : Math.floor(i / 7)}`]);
    const started = performance.now();
    assert.equal(affected(landscape(links), app("n0")).length, 3000);
    assert.ok(performance.now() - started < 2000);
  });

  describe("REST endpoint with the demo data", () => {
    let get: (query: string) => Promise<{ status: number; body: { [key: string]: unknown; affected: { name: string; distance: number }[] } }>;
    let ids: (collection: "applications" | "assets" | "technologies", name: string) => Promise<string>;
    before(async () => {
      const { GET } = await import("../src/app/api/impact/route");
      const { getDb } = await import("../src/lib/db/client");
      const { loadModelFrom } = await import("../src/lib/data/portfolio");
      const model = await loadModelFrom(await getDb());
      ids = async (collection, name) => model[collection].find((row) => row.name === name)!.id;
      get = async (query) => {
        const res = await GET(new NextRequest(`http://localhost/api/impact?${query}`));
        return { status: res.status, body: await res.json() };
      };
    });
    after(async () => {
      await (await globalThis.__horizonDb)?.close();
    });

    it("answers what breaks when an application goes away", async () => {
      const { status, body } = await get(`applicationId=${await ids("applications", "Identity Provider")}`);
      assert.equal(status, 200);
      assert.deepEqual([body.start, body.state, body.inState, body.total], [{ type: "application", id: await ids("applications", "Identity Provider"), name: "Identity Provider" }, "As-Is", true, 2]);
      assert.deepEqual(body.affected.map((a) => a.name), ["Customer Portal", "ServiceNow ITSM"], "whoever signs in through it");
    });

    it("names the flows that stop, and those that may be affected", async () => {
      const { body } = await get(`applicationId=${await ids("applications", "Integration Hub (BizTalk)")}`);
      const flows = body.flows as { name: string; certain: boolean; step: { number: string; name: string }; application: { name: string } }[];
      assert.deepEqual(flows.map((f) => [f.name, f.certain, f.step.number, f.application.name]), [["Goods to the customer", true, "2", "Integration Hub (BizTalk)"], ["Invoice to payment", false, "2", "SAP ECC 6.0"], ["New employee starts", false, "3", "SAP ECC 6.0"]]);
      const provider = await get(`applicationId=${await ids("applications", "Identity Provider")}&state=To-Be`);
      assert.deepEqual((provider.body.flows as typeof flows).map((f) => [f.name, f.step.number, f.step.name, f.application.name]), [["Invoice to payment", "3", "Ask for the open invoices", "Customer Portal"]]);
    });

    it("analyses the landscape that is asked for", async () => {
      const kafka = await ids("applications", "Event Streaming Platform");
      const target = await get(`applicationId=${kafka}`);
      assert.deepEqual([target.body.state, target.body.inState], ["To-Be", true], "it exists only there");
      const now = await get(`applicationId=${kafka.toUpperCase()}&state=as%20is`);
      assert.deepEqual([now.status, now.body.state, now.body.inState, now.body.total], [200, "As-Is", false, 0]);
      const server = await get(`assetId=${await ids("assets", "FRA1-WIN-SQL02")}&state=As-Is`);
      assert.equal(server.body.affected.filter((a) => a.distance === 1).length, 4);
      const platform = await get(`technologyId=${await ids("technologies", "Windows Server")}`);
      assert.equal(platform.status, 200);
    });

    it("refuses anything but one known start", async () => {
      const id = await ids("applications", "Power BI");
      for (const query of ["", `applicationId=${id}&assetId=${id}`, "applicationId=Power%20BI", `application=${id}`, `applicationId=${id}&state=Future`, `applicationId=${id}&applicationId=${id}`]) {
        assert.equal((await get(query)).status, 400, query);
      }
      assert.equal((await get(`assetId=${id}`)).status, 404, "an application is not an asset");
    });
  });
});
