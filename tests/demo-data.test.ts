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
const { factsOf, modelIn, stagesOf } = await import("../src/lib/flows");
const { pathsOf } = await import("../src/lib/runtime");
type Model = Awaited<ReturnType<typeof loadModelFrom>>;

/** The demo landscape has something to show in every part of the data flows, and in flows. */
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

  describe("flows", () => {
    /** The steps of a flow in one landscape as "2a", "2b" …, and what it touches. */
    const read = (name: string, mode: "as-is" | "to-be") => {
      const { stages, missing } = stagesOf(modelIn(model, mode), model.flows.find((flow) => flow.name === name)!.id);
      return { numbers: stages.flat().map((step) => step.number), via: stages.flat().map((step) => nameOf(step.via)).filter(Boolean), missing: missing.length, facts: factsOf(stages, model) };
    };

    it("are three: one through a broker, one with steps at the same time, one that is partly planned", () => {
      assert.deepEqual(model.flows.map((flow) => flow.name), ["Goods to the customer", "Invoice to payment", "New employee starts"]);
      assert.ok(model.flows.every((flow) => flow.description && flow.trigger && flow.owner));
      const goods = read("Goods to the customer", "as-is");
      assert.deepEqual([goods.numbers, goods.via, goods.missing], [["1", "2", "3", "4", "5"], ["Integration Hub (BizTalk)"], 0]);
      const employee = read("New employee starts", "as-is");
      assert.deepEqual([employee.numbers, employee.facts.classification, employee.facts.personalData, employee.facts.externalIds.map(nameOf)], [["1", "2a", "2b", "3"], "Restricted", true, ["Identity Provider"]]);
      const [today, target] = [read("Invoice to payment", "as-is"), read("Invoice to payment", "to-be")];
      assert.deepEqual([today.numbers, today.missing, target.numbers, target.missing], [["1", "2", "3", "4", "5", "6"], 3, ["1", "2", "3", "4", "5", "6", "7"], 2], "each landscape has a whole flow without steps that seem to happen at the same time");
      assert.ok(today.facts.applicationIds.some((id) => nameOf(id) === "SAP ECC 6.0") && target.facts.applicationIds.some((id) => nameOf(id) === "SAP S/4HANA Cloud"));
    });

    it("say of every step what the interface says", () => {
      const said = new Map(model.interfaceDataObjects.map((link) => [`${link.interfaceId} ${link.dataObjectId}`, link.direction]));
      for (const step of model.flowSteps.filter(({ interfaceId, dataObjectId }) => interfaceId && dataObjectId)) {
        assert.ok(["Both ways", step.direction].includes(said.get(`${step.interfaceId} ${step.dataObjectId}`)!), `${step.name}: ${said.get(`${step.interfaceId} ${step.dataObjectId}`)}`);
      }
      assert.ok(model.flowSteps.some((step) => step.applicationId) && model.flowSteps.some((step) => step.direction === "Target to source"));
    });
  });
});
