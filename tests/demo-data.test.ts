import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { carriedObjects, checksOf, suggestDataObjects } = await import("../src/lib/data-flows");
const { loadDeployments } = await import("../src/lib/data/flows");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const { DATA_CLASSIFICATIONS } = await import("../src/lib/domain");
const { pathsOf } = await import("../src/lib/runtime");
type Model = Awaited<ReturnType<typeof loadModelFrom>>;

/** The demo landscape has something to show in every part of the data flows. */
describe("data flows of the demo landscape", () => {
  let model: Model;
  before(async () => {
    model = await loadModelFrom(await getDb());
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });
  const nameOf = (id: string | null) => model.applications.find((a) => a.id === id)?.name;

  it("says of most interfaces what they carry, and leaves something to do", () => {
    assert.deepEqual(new Set(model.dataObjects.map((o) => o.classification)), new Set(DATA_CLASSIFICATIONS));
    assert.ok(model.dataObjects.every((o) => o.description && o.owner && o.leadingApplicationId));
    const described = carriedObjects(model).size;
    assert.ok(described > model.interfaces.length * 0.8 && described < model.interfaces.length, `${described} of ${model.interfaces.length}`);
    assert.ok(new Set(model.interfaceDataObjects.map((link) => link.direction)).size === 3, "every direction appears");
    // A suggestion for data that is linked already under another name would only confuse.
    assert.deepEqual(suggestDataObjects(model).filter((s) => s.dataObjectId), []);
    const employee = model.dataObjects.find((o) => o.name === "Employee")!;
    assert.deepEqual(checksOf(model, employee.id).map((check) => [check.kind, nameOf(check.applicationId)]), [["external", "Identity Provider"]]);
  });

  it("shows environments, a planned move, what stands in front and what passes on", async () => {
    const deployments = await loadDeployments(model);
    const inStaging = deployments.filter((d) => d.environment === "Staging").map((d) => nameOf(d.applicationId)).sort();
    assert.deepEqual(inStaging, ["API Gateway", "Billing & Invoicing", "Customer Portal"]);
    assert.deepEqual(deployments.filter((d) => d.state !== "Both").map((d) => [nameOf(d.applicationId), d.state]), [["Warehouse Management System", "As-Is"], ["Warehouse Management System", "To-Be"]]);
    assert.deepEqual(new Set(deployments.map((d) => nameOf(d.entryApplicationId)).filter(Boolean)), new Set(["Content Delivery Network"]));
    assert.deepEqual(model.interfaces.filter((i) => i.viaApplicationId).map((i) => [i.name, nameOf(i.viaApplicationId)]), [["Fleet positions batch", "Integration Hub (BizTalk)"]]);
    assert.deepEqual(pathsOf(model, deployments).filter((path) => path.environment === "Prod" && !path.certain), [], "a database next to an application is no second place");
  });
});
