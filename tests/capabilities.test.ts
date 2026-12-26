import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { createRecord, deleteRecord, updateRecord } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { capabilityPath, capabilityTree, filterTree, flatten } = await import("../src/lib/capabilities");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const io = await import("../src/lib/import-export");
import type { CapabilityInput } from "../src/lib/capabilities";

describe("capability tree", () => {
  const capability = (id: string, parentId: string | null = null, sortOrder = 0) => ({ id, name: id, description: null, parentId, sortOrder, revision: 1 });
  const app = (id: string, over: object = {}) => ({ id, name: id, lifecycleStatus: "Active", architectureState: "Both", ...over });
  const link = (applicationId: string, capabilityId: string) => ({ id: `${applicationId}-${capabilityId}`, applicationId, capabilityId, supportLevel: "Full" });
  const model = {
    capabilities: [capability("Sales"), capability("Quotes", "Sales", 1), capability("Leads", "Sales"), capability("Pipeline", "Leads"), capability("Returns")],
    applications: [app("crm", { architectureState: "As-Is" }), app("new-crm", { architectureState: "To-Be", lifecycleStatus: "Planned" }), app("erp"), app("old", { lifecycleStatus: "Retired" })],
    applicationCapabilities: [link("crm", "Pipeline"), link("new-crm", "Pipeline"), link("erp", "Quotes"), link("crm", "Quotes"), link("old", "Returns")],
    risks: new Map([["crm", { level: "high" }], ["erp", { level: "low" }]]),
  } as unknown as CapabilityInput;
  const at = (mode: "as-is" | "to-be" | "delta") => Object.fromEntries(flatten(capabilityTree(model, mode)).map((n) => [n.name, n]));

  it("counts applications once per branch and passes the worst risk up", () => {
    const { Sales, Leads, Pipeline, Quotes, Returns } = at("as-is");
    assert.deepEqual([Sales.applicationCount, Leads.applicationCount, Pipeline.applicationCount], [2, 1, 1]);
    assert.deepEqual([Sales.worstRisk, Quotes.worstRisk, Returns.worstRisk], ["high", "high", "none"]);
    assert.deepEqual([Quotes.coverage, Pipeline.coverage, Returns.coverage], ["overlap", "single", "gap"], "a retired application supports nothing");
    assert.deepEqual(Sales.children.map((c) => c.name), ["Leads", "Quotes"], "ordered by position");
  });

  it("follows the architecture state", () => {
    assert.deepEqual(at("to-be").Pipeline.applications.map((a) => a.name), ["new-crm"]);
    assert.equal(at("to-be").Sales.worstRisk, "low");
    assert.equal(at("delta").Pipeline.coverage, "overlap");
  });

  it("filters capabilities and keeps the way to them", () => {
    const gaps = filterTree(capabilityTree(model, "as-is"), (n) => n.coverage === "gap");
    assert.deepEqual(flatten(gaps).map((n) => n.name), ["Returns"]);
    const pipeline = filterTree(capabilityTree(model, "as-is"), (n) => n.name === "Pipeline");
    assert.deepEqual(flatten(pipeline).map((n) => n.name), ["Sales", "Leads", "Pipeline"]);
  });

  it("survives a circle and an unknown parent in the data", () => {
    const broken = [capability("a", "b"), capability("b", "a"), capability("c", "gone")];
    assert.deepEqual(capabilityPath(broken, "a").map((c) => c.id), ["b", "a"]);
    assert.deepEqual(capabilityTree({ ...model, capabilities: broken } as never, "as-is").map((n) => n.name), ["c"]);
  });
});

describe("capabilities in the repository", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  before(async () => {
    db = await getDb();
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  it("ships a demo map with three levels, gaps and overlaps", async () => {
    const model = await loadModelFrom(db);
    const nodes = flatten(capabilityTree(model, "as-is"));
    assert.equal(Math.max(...nodes.map((n) => capabilityPath(model.capabilities, n.id).length)), 3);
    for (const coverage of ["gap", "overlap", "single"]) assert.ok(nodes.some((n) => n.coverage === coverage), coverage);
  });

  it("refuses to place a capability below itself, also when two moves happen at once", async () => {
    const make = async (name: string, parentId?: string) => String((await createRecord(db, "capability", { name, parentId }, SYSTEM)).id);
    const a = await make("A");
    const b = await make("B", a);
    const c = await make("C", b);
    for (const parentId of [a, b, c]) {
      await assert.rejects(updateRecord(db, "capability", a, { parentId }, SYSTEM), (e: { status: number; issues: object }) => e.status === 422 && "parentId" in e.issues);
    }
    // PostgreSQL accepts ids in capital letters, as SQL Server writes them.
    await assert.rejects(updateRecord(db, "capability", a, { parentId: c.toUpperCase() }, SYSTEM), { status: 422 });
    await assert.rejects(updateRecord(db, "capability", a.toUpperCase(), { parentId: c }, SYSTEM), { status: 422 });
    const { revision } = await updateRecord(db, "capability", b, { parentId: a.toUpperCase() }, SYSTEM);
    assert.equal(revision, 1, "the same parent in capitals is no change");
    const x = await make("X");
    const y = await make("Y");
    const moves = await Promise.allSettled([updateRecord(db, "capability", x, { parentId: y }, SYSTEM), updateRecord(db, "capability", y, { parentId: x }, SYSTEM)]);
    assert.deepEqual(moves.map((m) => m.status).sort(), ["fulfilled", "rejected"]);
    await deleteRecord(db, "capability", b, SYSTEM);
    assert.equal((await loadModelFrom(db)).capabilities.find((k) => k.id === c)!.parentId, null, "children move to the top level");
  });

  it("can be maintained by CSV with readable names", async () => {
    const csv = "name,parent,sortOrder\nCSV Parent,,1\nCSV Child,CSV Parent,1\n";
    const report = await io.importData(db, io.readCsv("capability", csv), { mode: "merge" }, SYSTEM);
    assert.deepEqual(report.errors, []);
    const { columns, rows } = await io.exportRows(db, "capability");
    assert.deepEqual(columns, ["id", "name", "description", "parentId", "parent", "sortOrder"]);
    assert.equal(rows.find((r) => r.name === "CSV Child")!.parent, "CSV Parent");
  });
});
