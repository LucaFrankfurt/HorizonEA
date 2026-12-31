import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDashboard, eolInUse, listEolEntries, listEolGaps, usersOf } from "../src/lib/data/dashboard";
import type { LoadedModel } from "../src/lib/data/portfolio";
import { applicationDelta, modifiedApplicationIds } from "../src/lib/delta";
import { assessPortfolio } from "../src/lib/risk";

const TODAY = "2026-06-15";
const row = <T>(over: Partial<T>) => ({ createdAt: new Date(0), updatedAt: new Date(0), revision: 1, ...over }) as T;
type M = LoadedModel;
const app = (id: string, over: Partial<M["applications"][number]> = {}) =>
  row<M["applications"][number]>({ id, name: id, businessDomain: "Sales", criticality: "Tier 2", lifecycleStatus: "Active", architectureState: "Both", hostingModel: "Cloud", plannedEolDate: null, ...over });
const tech = (id: string, eolDate: string | null, over: Partial<M["technologies"][number]> = {}) =>
  row<M["technologies"][number]>({ id, name: id, version: "", category: "Database", eolDate, extendedSupportEndDate: null, standardizationStatus: "Approved", ...over });
const uses = (applicationId: string, technologyId: string) => row<M["applicationTechnologies"][number]>({ id: `${applicationId}-${technologyId}`, applicationId, technologyId });

/** Five applications whose figures can be counted by hand. */
function fixture(): LoadedModel {
  const base = {
    applications: [
      app("crm", { criticality: "Tier 1" }),
      app("erp", { businessDomain: "Finance", lifecycleStatus: "Phase-Out", plannedEolDate: "2026-09-01", architectureState: "As-Is" }),
      app("shop"),
      app("new-crm", { lifecycleStatus: "Planned", architectureState: "To-Be" }),
      app("old", { lifecycleStatus: "Retired" }),
    ],
    technologies: [
      tech("expired", "2025-01-01"),
      tech("soon", "2026-11-01"),
      tech("later", "2027-05-01"),
      tech("fine", "2030-01-01"),
      tech("unused-expired", "2024-01-01"),
      tech("only-planned", "2026-08-01"),
      tech("os", "2026-10-01", { category: "Operating System" }),
    ],
    assets: [row<M["assets"][number]>({ id: "srv", name: "srv", assetType: "Server", environment: "Prod", operatingSystemId: "os", eolDate: "2026-07-01" })],
    interfaces: [row<M["interfaces"][number]>({ id: "i1", name: "Orders", sourceApplicationId: "shop", targetApplicationId: "old", architectureState: "Both", integrationPattern: "Synchronous API" })],
    applicationTechnologies: [uses("crm", "expired"), uses("crm", "soon"), uses("shop", "later"), uses("shop", "fine"), uses("new-crm", "only-planned"), uses("old", "expired")],
    applicationAssets: [row<M["applicationAssets"][number]>({ id: "l1", applicationId: "erp", assetId: "srv" })],
    initiatives: [
      row<M["initiatives"][number]>({ id: "n1", name: "Renewal", strategy: "Replace", status: "In Progress", budget: 100 }),
      row<M["initiatives"][number]>({ id: "n2", name: "Stuck", strategy: "Rehost", status: "Blocked", budget: 50 }),
      row<M["initiatives"][number]>({ id: "n3", name: "Finished", strategy: "Retire", status: "Completed", budget: 999 }),
    ],
    initiativeItems: [row<M["initiativeItems"][number]>({ id: "x1", initiativeId: "n1", kind: "Application", sourceApplicationId: "crm", targetApplicationId: "new-crm" })],
  };
  const modified = modifiedApplicationIds(base);
  return {
    ...base,
    initiativePhases: [],
    capabilities: [],
    applicationCapabilities: [],
    applicationCosts: [],
    dataObjects: [],
    interfaceDataObjects: [],
    flows: [],
    flowSteps: [],
    today: TODAY,
    risks: assessPortfolio(base, TODAY),
    deltas: new Map(base.applications.map((a) => [a.id, applicationDelta(a, modified)])),
  };
}

describe("dashboard figures", () => {
  const model = fixture();
  const dashboard = buildDashboard(model);

  it("counts the KPIs", () => {
    const { applicationsAtRisk, criticalDependencies, highRiskDependencies, ...kpis } = dashboard.kpis;
    assert.deepEqual(kpis, {
      activeApplications: 2,
      phaseOutApplications: 1,
      plannedApplications: 1,
      totalApplications: 5,
      eolWithin6: 4, // srv, erp, os, soon
      eolWithin12: 5, // plus later
      pastEolInUse: 1, // expired; the unused one does not count
      eolWithoutPlan: 6, // expired, srv, erp, os, soon, later: the only open plan has no target date
      activeInitiatives: 1,
      blockedInitiatives: 1,
      inFlightBudget: 150,
    });
    // crm: expired (critical) and soon (high); erp: srv and its operating system (high); shop: interface to a retired application (high)
    assert.deepEqual([applicationsAtRisk, criticalDependencies, highRiskDependencies], [3, 1, 4]);
  });

  it("lists every end of life once, earliest first, with the affected applications", () => {
    assert.deepEqual(
      listEolEntries(model).map((e) => [e.name, e.kind, e.impactedApplications, eolInUse(e)]),
      [
        ["unused-expired", "technology", 0, false],
        ["expired", "technology", 1, true],
        ["srv", "asset", 1, true],
        ["only-planned", "technology", 0, false],
        ["erp", "application", 1, true],
        ["os", "technology", 1, true],
        ["soon", "technology", 1, true],
        ["later", "technology", 1, true],
        ["fine", "technology", 1, true],
      ],
    );
  });

  it("counts a planned move neither as a risk nor as an application on something that runs out", () => {
    const planned = { ...model, applicationAssets: [...model.applicationAssets, row<M["applicationAssets"][number]>({ id: "l2", applicationId: "shop", assetId: "srv", architectureState: "To-Be" }), row<M["applicationAssets"][number]>({ id: "l3", applicationId: "crm", assetId: "srv", architectureState: "As-Is" })] };
    const users = usersOf(planned);
    assert.deepEqual([users({ kind: "asset", id: "srv" }), users({ kind: "technology", id: "os" })], [["erp", "crm"], ["erp", "crm"]]);
    assert.deepEqual(listEolGaps(planned).find((gap) => gap.id === "srv")!.uncovered.map((a) => a.id), ["erp", "crm"]);
    assert.ok(!assessPortfolio(planned, TODAY).get("shop")!.findings.some((f) => f.kind === "asset"), "as the risk says");
    const target = { ...planned, applications: planned.applications.map((a) => (a.id === "shop" ? { ...a, architectureState: "To-Be" as const } : a)) };
    assert.deepEqual(usersOf(target)({ kind: "asset", id: "srv" }), ["erp", "shop", "crm"], "an application of the target landscape has no other place");
  });

  it("ranks applications by risk and leaves out planned and retired ones", () => {
    assert.deepEqual(dashboard.radar.map((r) => [r.name, r.level, r.score]), [
      ["crm", "critical", 45], // (10 + 5) × 3
      ["erp", "high", 24], // (5 + 5 + 2) × 2: host, its system, phase-out without initiative
      ["shop", "high", 14], // (5 + 2) × 2
    ]);
    assert.deepEqual(dashboard.distributions.riskLevels, { critical: 1, high: 2 });
    assert.deepEqual(dashboard.distributions.lifecycle, { Active: 2, "Phase-Out": 1, Planned: 1, Retired: 1 });
  });
});
