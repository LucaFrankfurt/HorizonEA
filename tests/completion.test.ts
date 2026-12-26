import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const schema = await import("../src/lib/db/schema");
const { seedDatabase } = await import("../src/lib/db/seed");
const { createRecord, updateRecord } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { planCompletion } = await import("../src/lib/completion");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const { visibleInMode } = await import("../src/lib/delta");
const { GET, POST } = await import("../src/app/api/initiatives/[id]/complete/route");

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const complete = async (id: string, accept: string[], headers: Record<string, string> = {}) => {
  const res = await POST(new NextRequest("http://localhost/x", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ accept }) }), params(id));
  return { status: res.status, body: await res.json() };
};

describe("completing an initiative", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  before(async () => {
    db = await getDb();
  });
  beforeEach(async () => {
    await seedDatabase(db, { reset: true });
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });
  const load = async (name: string) => {
    const model = await loadModelFrom(db);
    const initiative = model.initiatives.find((i) => i.name === name)!;
    return { model, initiative, steps: planCompletion(model, initiative.id) };
  };
  const app = async (name: string) => (await loadModelFrom(db)).applications.find((a) => a.name === name)!;

  it("replaces the old application by the new ones", async () => {
    const { initiative, steps } = await load("Legacy CRM Replacement");
    const preview = await (await GET(new NextRequest("http://localhost/x"), params(initiative.id))).json();
    assert.deepEqual([preview.steps, preview.revision], [JSON.parse(JSON.stringify(steps)), 1]);
    assert.ok(steps.some((s) => s.group === "Interfaces" && s.set === null), "interfaces of the old application are dropped");

    const res = await complete(initiative.id, steps.map((s) => s.id), { "if-match": '"1"' });
    assert.deepEqual([res.status, res.body.applied, res.body.initiative.status], [200, steps.length, "Completed"], JSON.stringify(res.body));
    assert.equal((await app("Siebel CRM")).lifecycleStatus, "Retired");
    for (const name of ["Salesforce Sales Cloud", "Salesforce Service Cloud"]) {
      const { lifecycleStatus, architectureState } = await app(name);
      assert.deepEqual([lifecycleStatus, visibleInMode(architectureState, "as-is")], ["Active", true], name);
    }
    const { model, steps: left } = await load("Legacy CRM Replacement");
    assert.deepEqual(left, [], "nothing is left to do");
    const siebel = model.applications.find((a) => a.name === "Siebel CRM")!;
    assert.equal(model.risks.get(siebel.id)!.level, "none", "a retired application carries no risk");
    assert.ok(!model.interfaces.some((i) => i.sourceApplicationId === siebel.id || i.targetApplicationId === siebel.id));
    const costs = model.applicationCosts.filter((c) => c.applicationId === siebel.id);
    assert.ok(costs.length && costs.every((c) => c.validTo && c.validTo <= model.today), "its costs end");

    const entries = (await db.select().from(schema.auditLog)).filter((e) => e.collection);
    assert.equal(new Set(entries.map((e) => e.changeId)).size, 1, "one entry in the history");
  });

  it("applies only what was accepted", async () => {
    const { initiative, steps } = await load("Legacy CRM Replacement");
    const retire = steps.find((s) => s.id.startsWith("retire:"))!;
    assert.equal((await complete(initiative.id, [retire.id])).status, 200);
    assert.equal((await app("Siebel CRM")).lifecycleStatus, "Retired");
    assert.equal((await app("Salesforce Sales Cloud")).lifecycleStatus, "Planned");
    assert.equal((await load("Legacy CRM Replacement")).steps.length, steps.length - 1, "the rest can still be applied later");
  });

  it("moves technology links and platforms for initiatives without applications", async () => {
    const kubernetes = await load("Kubernetes 1.35 Upgrade");
    const texts = kubernetes.steps.map((s) => s.text);
    assert.ok(texts.some((t) => /uses Kubernetes 1\.35 instead of Kubernetes 1\.34|runs Kubernetes 1\.35 instead of Kubernetes 1\.34/.test(t)), texts.join("\n"));
    assert.equal((await complete(kubernetes.initiative.id, kubernetes.steps.map((s) => s.id))).status, 200);
    const { model } = await load("Kubernetes 1.35 Upgrade");
    const old = model.technologies.find((t) => t.name === "Kubernetes" && t.version === "1.34")!;
    const retired = new Set(model.applications.filter((a) => a.lifecycleStatus === "Retired").map((a) => a.id));
    assert.ok(!model.applicationTechnologies.some((l) => l.technologyId === old.id && !retired.has(l.applicationId)));
    assert.ok(!model.assets.some((a) => a.operatingSystemId === old.id));
  });

  it("keeps an upgraded application active and removes a link that would be a duplicate", async () => {
    const make = async (key: Parameters<typeof createRecord>[1], input: Record<string, unknown>) => String((await createRecord(db, key, input, SYSTEM)).id);
    const shop = await make("application", { name: "Shop", businessDomain: "Sales" });
    const other = await make("application", { name: "Other", businessDomain: "Sales" });
    const v1 = await make("technology", { name: "Lib", version: "1", category: "Framework" });
    const v2 = await make("technology", { name: "Lib", version: "2", category: "Framework" });
    for (const [applicationId, technologyId] of [[shop, v1], [shop, v2], [other, v1]]) await make("applicationTechnology", { applicationId, technologyId });
    const host = await make("asset", { name: "shared-host", assetType: "Server", operatingSystemId: v1 });
    for (const applicationId of [shop, other]) await make("applicationAsset", { applicationId, assetId: host });
    const id = await make("initiative", { name: "Shop upgrade", strategy: "Replatform" });
    await make("initiativeItem", { initiativeId: id, kind: "Application", sourceApplicationId: shop, targetApplicationId: shop });
    await make("initiativeItem", { initiativeId: id, kind: "Technology", sourceTechnologyId: v1, targetTechnologyId: v2 });

    const steps = planCompletion(await loadModelFrom(db), id);
    assert.deepEqual(steps.map((s) => [s.group, s.text, s.caution]), [
      ["Technologies", "Shop no longer uses Lib 1; Lib 2 is already recorded", undefined],
      ["Platforms", "shared-host runs Lib 2 instead of Lib 1", "Also hosts Other"],
    ], "the other application is not part of the initiative");
    assert.equal((await complete(id, steps.map((s) => s.id))).status, 200);
    assert.equal((await app("Shop")).lifecycleStatus, "Active");
  });

  it("warns when another open initiative also changes the old application", async () => {
    const { initiative, steps } = await load("Legacy CRM Replacement");
    const siebel = (await app("Siebel CRM")).id;
    const other = await createRecord(db, "initiative", { name: "CRM archive", strategy: "Retire" }, SYSTEM);
    await createRecord(db, "initiativeItem", { initiativeId: other.id, kind: "Application", sourceApplicationId: siebel }, SYSTEM);
    assert.equal(steps.find((s) => s.id === `retire:${siebel}`)!.caution, undefined);
    assert.equal(planCompletion(await loadModelFrom(db), initiative.id).find((s) => s.id === `retire:${siebel}`)!.caution, "Also being changed by CRM archive");
  });

  it("changes nothing when the landscape has moved on or a step fails", async () => {
    const { initiative, steps } = await load("Legacy CRM Replacement");
    const accept = steps.map((s) => s.id);
    await updateRecord(db, "application", (await app("Siebel CRM")).id, { lifecycleStatus: "Retired" }, SYSTEM);
    const stale = await complete(initiative.id, accept);
    assert.deepEqual([stale.status, stale.body.error], [409, "The landscape has changed since the preview. Please review the changes again"]);
    await updateRecord(db, "initiative", initiative.id, { owner: "Someone" }, SYSTEM);
    assert.equal((await complete(initiative.id, [], { "if-match": '"1"' })).status, 412);
    const now = await load("Legacy CRM Replacement");
    assert.equal(now.initiative.status, "In Progress");
    assert.equal((await app("Salesforce Sales Cloud")).lifecycleStatus, "Planned");
    assert.equal((await complete("11111111-2222-4333-8444-555555555555", [])).status, 404);
  });
});
