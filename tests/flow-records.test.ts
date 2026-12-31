import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { eq } from "drizzle-orm";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { clearDatabase } = await import("../src/lib/db/collections");
const schema = await import("../src/lib/db/schema");
const { createRecord, deleteRecord, updateRecord } = await import("../src/lib/api/records");
const { RESOURCES } = await import("../src/lib/api/resources");
const { listHistory, parseHistoryQuery, restoreRecord } = await import("../src/lib/audit");
const { orderSteps } = await import("../src/lib/flow-steps");
const { exportRows, exportSnapshot, importData, readCollections, readCsv, toCsv } = await import("../src/lib/import-export");
import type { ResourceKey } from "../src/lib/api/resources";
import type { ImportFile } from "../src/lib/import-plan";
type Row = Record<string, unknown>;

/** Flows and their steps are records like any other: in the history, in imports and exports, and when everything is cleared. */
describe("flows as records", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  let id: Record<string, string>;
  const ana = { id: null, name: "Ana", role: "admin" as const, source: "ui" as const };
  const add = async (key: ResourceKey, name: string, row: Row = {}) => (id[name] = String((await createRecord(db, key, { name, ...row }, ana)).id));
  /** Everything there is, without what counts up with every version. */
  const everything = async (): Promise<Record<string, Row[]>> => {
    const collections = await Promise.all(Object.entries(RESOURCES).map(async ([key, { table }]) => [key, await db.select().from(table).orderBy(table.id)] as const));
    return Object.fromEntries(collections.map(([key, rows]) => [key, rows.map((row) => ({ ...row, revision: 0, updatedAt: 0 }))]));
  };
  const history = async (filter: Record<string, string>) => (await listHistory(db, parseHistoryQuery(Object.entries(filter)))).entries;
  const deletion = async (recordId: string) => (await history({ record: recordId, action: "delete" })).find((entry) => entry.recordId === recordId)!;
  const replace = async (file: ImportFile) => {
    const { deletes } = await importData(db, file, { mode: "replace", dryRun: true }, ana);
    return importData(db, file, { mode: "replace", confirmDelete: deletes }, ana);
  };
  const snapshot = async () => JSON.parse(JSON.stringify(await exportSnapshot(db))) as { data: Record<string, Row[]> };

  before(async () => {
    db = await getDb();
  });
  /** "Order to cash": inside Shop, over Orders (Shop → Billing), over Mails (Billing → Mailing). "Archiving": inside Billing and over Orders. */
  beforeEach(async () => {
    await clearDatabase(db);
    await db.delete(schema.auditLog);
    id = {};
    for (const name of ["Shop", "Billing", "Mailing"]) await add("application", name, { businessDomain: "Sales" });
    await add("interface", "Orders", { sourceApplicationId: id.Shop, targetApplicationId: id.Billing });
    await add("interface", "Mails", { sourceApplicationId: id.Billing, targetApplicationId: id.Mailing });
    await add("dataObject", "Order");
    for (const name of ["Order to cash", "Archiving"]) await add("flow", name, { trigger: "A customer orders" });
    const step = (flow: string, name: string, position: number, row: Row) => add("flowStep", name, { flowId: id[flow], position, ...row });
    await step("Order to cash", "Check", 1, { applicationId: id.Shop, dataObjectId: id.Order });
    await step("Order to cash", "Send", 2, { interfaceId: id.Orders, dataObjectId: id.Order, direction: "Both ways", notes: "every hour" });
    await step("Order to cash", "Confirm", 2, { interfaceId: id.Mails });
    await step("Archiving", "File", 1, { applicationId: id.Billing });
    await step("Archiving", "Fetch", 2, { interfaceId: id.Orders, dataObjectId: id.Order });
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  it("records and restores the steps an application takes along, inside it and over its interfaces", async () => {
    const stored = await everything();
    await deleteRecord(db, "application", id.Shop, ana);
    const entry = await deletion(id.Shop);
    const consequences = await history({ change: entry.changeId, cascaded: "true" });
    assert.deepEqual(consequences.map((e) => `${e.action} ${e.collection} ${e.name}`).sort(), ["delete flow-steps Check", "delete flow-steps Fetch", "delete flow-steps Send", "delete interfaces Orders"], "every record once");
    const send = consequences.find((e) => e.name === "Send")!;
    assert.deepEqual([send.restorable, send.needs, send.partOf?.name], [false, 'interface "Orders"', "Shop"]);
    assert.deepEqual((await everything()).flow.length, 2, "the flows stay");

    const report = await restoreRecord(db, entry.id, ana);
    assert.deepEqual([report.restored, report.leftOut], [{ applications: 1, interfaces: 1, "flow-steps": 3 }, []]);
    assert.deepEqual(await everything(), stored, "same ids, same values, same order");
  });

  it("brings a flow back with its steps, and a data object back into them", async () => {
    const stored = await everything();
    await deleteRecord(db, "dataObject", id.Order, ana);
    const steps = (await everything()).flowStep;
    assert.deepEqual([steps.length, steps.filter((row) => row.dataObjectId).length], [5, 0], "steps stay without what they are about");
    assert.deepEqual([(await restoreRecord(db, (await deletion(id.Order)).id, ana)).relinked], [3]);
    assert.deepEqual(await everything(), stored);

    await deleteRecord(db, "flow", id["Order to cash"], ana);
    const entry = await deletion(id["Order to cash"]);
    assert.deepEqual([entry.linked, (await everything()).interface.length], [3, 2], "the interfaces stay");
    // Meanwhile an interface goes: its step cannot come back, the others can.
    await deleteRecord(db, "interface", id.Mails, ana);
    const report = await restoreRecord(db, entry.id, ana);
    assert.deepEqual([report.restored, report.leftOut.map((r) => `${r.name}: ${r.reason}`)], [{ flows: 1, "flow-steps": 2 }, ['Confirm: the interface "Mails" no longer exists']]);
  });

  describe("restored after the flow was put in order", () => {
    const steps = async () => (await db.select().from(schema.flowSteps).where(eq(schema.flowSteps.flowId, id.Long)).orderBy(schema.flowSteps.position, schema.flowSteps.name)).map((s) => `${s.position} ${s.name}`);
    const order = async (...names: string[][]) => orderSteps(db, id.Long, { steps: names.map((stage) => stage.map((name) => id[name])) }, ana);
    const restore = async (name: string) => restoreRecord(db, (await deletion(id[name])).id, ana);
    const append = (name: string, row: Row = { applicationId: id.Billing }) => add("flowStep", name, { flowId: id.Long, ...row });
    beforeEach(async () => {
      await add("flow", "Long");
      for (const name of ["A", "B", "C", "D", "E"]) await append(name, "BD".includes(name) ? { interfaceId: id.Mails } : undefined);
    });

    it("they have their place back, and what is there by now moves on", async () => {
      assert.deepEqual(await steps(), ["1 A", "2 B", "3 C", "4 D", "5 E"]);
      await deleteRecord(db, "interface", id.Mails, ana);
      await order(["A"], ["C"], ["E"]);
      const report = await restore("Mails");
      assert.deepEqual([report.restored, report.leftOut], [{ interfaces: 1, "flow-steps": 3 }, []], "with the one of the other flow");
      assert.deepEqual(await steps(), ["1 A", "2 B", "3 C", "4 D", "5 E"]);
      const [entry] = (await history({ record: id.Mails, action: "restore" })).filter((e) => !e.cascaded);
      assert.equal(entry.linked, 3 + 3, "C moved on once, E twice");

      await deleteRecord(db, "flowStep", id.B, ana);
      await order(["A"], ["D"], ["C", "E"]);
      await restore("B");
      assert.deepEqual(await steps(), ["1 A", "2 B", "3 D", "4 C", "4 E"]);
      const [moved] = await history({ record: id.C });
      assert.deepEqual([moved.cascaded, moved.partOf?.name], [true, "B"], "the history says why");
    });

    it("also when a new step was added in the place of the last one", async () => {
      await deleteRecord(db, "flowStep", id.E, ana);
      await append("New end");
      await restore("E");
      assert.deepEqual((await steps()).slice(3), ["4 D", "5 E", "6 New end"]);
    });

    it("but steps that were at the same time still are", async () => {
      await order(["A"], ["B", "C", "D"], ["E"]);
      await deleteRecord(db, "interface", id.Mails, ana);
      await order(["A"], ["C", "E"]);
      await restore("Mails");
      assert.deepEqual(await steps(), ["1 A", "2 B", "2 C", "2 D", "2 E"]);
    });

    it("also when an earlier step went as well, so that the others moved up in between", async () => {
      await order(["B"], ["C", "D"], ["A"], ["E"]);
      await deleteRecord(db, "interface", id.Mails, ana);
      await order(["C"], ["E"], ["A"]);
      await restore("Mails");
      assert.deepEqual(await steps(), ["1 B", "2 C", "2 D", "3 E", "4 A"]);
    });
  });

  it("shows changes of the steps in the history of the flow and of the interface", async () => {
    await updateRecord(db, "flowStep", id.Send, { position: 3, interfaceId: id.Mails }, ana);
    for (const [name, about] of [["Order to cash", "flow"], ["Orders", "the interface before"], ["Mails", "the interface now"]]) {
      const [entry] = await history({ record: id[name] });
      assert.deepEqual([entry.action, entry.collection, entry.name], ["update", "flow-steps", "Send"], about);
    }
    const [entry] = await history({ record: id["Order to cash"] });
    assert.deepEqual(entry.fields, [{ field: "position", from: 2, to: 3 }, { field: "interfaceId", from: id.Orders, to: id.Mails, fromName: "Orders", toName: "Mails" }]);
  });

  it("come back from a snapshot as they were, also two steps of the same name", async () => {
    const twin = { flowId: id["Order to cash"], name: "Send", position: 7, interfaceId: id.Orders, direction: "Target to source" };
    await createRecord(db, "flowStep", twin, ana);
    const stored = await snapshot();
    assert.deepEqual([stored.data.flows.length, stored.data["flow-steps"].length], [2, 6]);
    const again = await importData(db, readCollections(stored), { mode: "merge" }, ana);
    assert.deepEqual([again.errors, again.warnings, again.summary.flowStep], [[], [], { created: 0, updated: 0, unchanged: 6 }]);

    await clearDatabase(db);
    assert.deepEqual(Object.values(await everything()).flat(), [], "cleared like everything else");
    await add("flow", "Something else");
    const report = await replace(readCollections(stored));
    assert.deepEqual([report.applied, report.errors, report.warnings, report.deletes], [true, [], [], 1]);
    assert.deepEqual((await snapshot()).data, stored.data);

    const [first] = await db.select().from(schema.flowSteps).where(eq(schema.flowSteps.id, id.Send));
    const sameName = await importData(db, readCollections({ "flow-steps": [{ flow: "Order to cash", name: "Send", position: 9 }] }), { mode: "merge" }, ana);
    assert.match(JSON.stringify(sameName.errors), /2 existing records have the same flow and name; add the interface, the application or the id of the one to change/);
    assert.deepEqual((await db.select().from(schema.flowSteps).where(eq(schema.flowSteps.id, id.Send)))[0], first);
  });

  it("are other steps when they go over another interface, also under the same name", async () => {
    const steps = async () => (await db.select().from(schema.flowSteps).where(eq(schema.flowSteps.flowId, id["Order to cash"])).orderBy(schema.flowSteps.position, schema.flowSteps.createdAt)).map((s) => [s.position, s.name, s.interfaceId === id.Orders ? "Orders" : s.interfaceId === id.Mails ? "Mails" : "Shop", s.notes].join(" "));
    const load = async (...rows: Row[]) => (await importData(db, readCollections({ "flow-steps": rows.map((row) => ({ flow: "Order to cash", ...row })) }), { mode: "merge" }, ana)).summary.flowStep;
    // The planned step has the name and the place of the one it replaces.
    const planned = { name: "Send", position: 2, interface: "Mails" };
    assert.deepEqual(await load(planned), { created: 1, updated: 0, unchanged: 0 });
    assert.deepEqual(await load(planned, { name: "send", position: 2, interface: "orders" }), { created: 0, updated: 1, unchanged: 1 });
    assert.deepEqual(await steps(), ["1 Check Shop ", "2 send Orders every hour", "2 Confirm Mails ", "2 Send Mails "]);
    // A row that does not say where it happens means the only step of that name.
    assert.deepEqual(await load({ name: "Confirm", notes: "by mail" }, { name: "check", position: 4 }), { created: 0, updated: 2, unchanged: 0 });
    assert.deepEqual(await steps(), ["2 send Orders every hour", "2 Confirm Mails by mail", "2 Send Mails ", "4 check Shop "]);
  });

  it("are not lost without a word when a file does not know them", async () => {
    // What the version before has written: everything but the two new collections.
    const { data } = await snapshot();
    delete data.flows;
    delete data["flow-steps"];
    const merged = await importData(db, readCollections(data), { mode: "merge" }, ana);
    assert.deepEqual([merged.warnings, (await everything()).flowStep.length], [[], 5], "a merge keeps them");
    const warnings = async () => (await replace(readCollections(data))).warnings.filter((w) => w.resource === "flows").map((w) => w.message);
    assert.deepEqual(await warnings(), ["The file contains no flows. Importing it removes all 2 with their steps"]);
    assert.deepEqual([(await everything()).flow, (await everything()).flowStep, (await everything()).interface.length], [[], [], 2]);
    assert.deepEqual(await warnings(), [], "nothing to lose any more");
    await add("flow", "Only one");
    assert.deepEqual(await warnings(), ["The file contains no flows. Importing it removes the only one with its steps"]);
  });

  it("travel as CSV, with names in place of ids", async () => {
    const { columns, rows } = await exportRows(db, "flowStep");
    assert.deepEqual(columns, ["id", "flowId", "flow", "name", "position", "interfaceId", "interface", "applicationId", "application", "dataObjectId", "dataObject", "direction", "notes"]);
    assert.deepEqual((await importData(db, readCsv("flowStep", toCsv(columns, rows)), { mode: "merge" }, ana)).summary.flowStep, { created: 0, updated: 0, unchanged: 5 });

    const csv = "flow,name,position,interface,application,dataObject,direction\nArchiving,fetch,5,Orders,,,target to source\nArchiving,Delete,6,,billing,order,\n";
    const report = await importData(db, readCsv("flowStep", csv), { mode: "merge" }, ana);
    assert.deepEqual([report.errors, report.summary.flowStep], [[], { created: 1, updated: 1, unchanged: 0 }]);
    const steps = (await db.select().from(schema.flowSteps).where(eq(schema.flowSteps.flowId, id.Archiving)).orderBy(schema.flowSteps.position)).map((s) => [s.name, s.position, s.interfaceId, s.applicationId, s.dataObjectId, s.direction]);
    assert.deepEqual(steps, [["File", 1, null, id.Billing, null, "Source to target"], ["fetch", 5, id.Orders, null, null, "Target to source"], ["Delete", 6, null, id.Billing, id.Order, "Source to target"]]);

    const wrong = await importData(db, readCsv("flowStep", "flow,name,interface,application\nNobody,A,Orders,\nArchiving,B,,\nArchiving,C,Orders,Shop\n"), { mode: "merge" }, ana);
    assert.deepEqual(wrong.errors.map((e) => [e.row, Object.keys(e.issues)]), [[2, ["flow"]], [3, ["interfaceId"]], [4, ["applicationId"]]]);
    assert.equal(wrong.applied, false);
  });
});
