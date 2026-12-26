import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { INTEGRATION_PATTERNS, type ArchitectureState, type IntegrationPattern } from "../src/lib/domain";
import { analyzeImpact, impactByLandscape, impactInView, type ImpactModel, type ImpactStart, type Landscape } from "../src/lib/impact";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

type Link = [source: string, target: string, pattern?: IntegrationPattern, options?: { both?: boolean; state?: ArchitectureState }];

/** Applications are named by a letter and exist in both states unless `overrides` says otherwise. */
function landscape(links: Link[], overrides: Record<string, Partial<ImpactModel["applications"][number]>> = {}): ImpactModel {
  const names = [...new Set([...links.flatMap(([a, b]) => [a, b]), ...Object.keys(overrides)])];
  return {
    applications: names.map((name) => ({ id: name, name, businessDomain: "X", criticality: "Tier 2", lifecycleStatus: "Active", architectureState: "Both", ...overrides[name] })),
    interfaces: links.map(([source, target, integrationPattern = "Synchronous API", { both, state } = {}], i) => ({
      id: `i${i}`,
      name: `${source}-${target}`,
      sourceApplicationId: source,
      targetApplicationId: target,
      integrationPattern,
      direction: both ? "Bidirectional" : "Unidirectional",
      architectureState: state ?? "Both",
    })),
  };
}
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
    const view = (mode: "as-is" | "to-be" | "delta") => impactInView(mode, (state) => both[state]).map((row) => `${row.name} ${row.state}`);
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
      assets: [
        { id: "prod", name: "prod", environment: "Prod", operatingSystemId: "linux" },
        { id: "dev", name: "dev", environment: "Dev", operatingSystemId: "linux" },
      ],
      applicationAssets: [
        { id: "h1", applicationId: "A", assetId: "prod", role: "Database" },
        { id: "h2", applicationId: "B", assetId: "dev", role: null },
      ],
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
