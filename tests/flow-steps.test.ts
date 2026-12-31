import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { createRecord, deleteRecord, listRecords } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { listHistory, parseHistoryQuery } = await import("../src/lib/audit");
const { POST: order } = await import("../src/app/api/flows/[id]/order/route");
const { POST: draft } = await import("../src/app/api/data-objects/[id]/flow/route");
const { POST: addStep } = await import("../src/app/api/flow-steps/route");
const { PATCH: changeStep } = await import("../src/app/api/flow-steps/[id]/route");

const NOBODY = "00000000-0000-4000-8000-000000000001";
const call = async (handler: typeof order, id: string, body: unknown) => {
  const res = await handler(new NextRequest("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: await res.json() };
};
type Step = { id: string; flowId: string; name: string; position: number; interfaceId: string | null; dataObjectId: string | null; direction: string };
const create = async (key: Parameters<typeof createRecord>[1], record: Record<string, unknown>) => String((await createRecord(await getDb(), key, record, SYSTEM)).id);
const stepsOf = async (flowId: string) => ((await listRecords(await getDb(), "flowStep")) as unknown as Step[]).filter((s) => s.flowId === flowId);
const positions = async (flowId: string) => (await stepsOf(flowId)).map((s) => `${s.position} ${s.name}`).sort();
const history = async (limit: number) => (await listHistory(await getDb(), parseHistoryQuery([["limit", String(limit)]]))).entries;

const id: Record<string, string> = {};
before(async () => {
  for (const name of ["Shop", "Billing", "Mail"]) id[name] = await create("application", { name, businessDomain: "Sales" });
  const connect = (name: string, source: string, target: string, more = {}) => create("interface", { name, sourceApplicationId: id[source], targetApplicationId: id[target], ...more });
  id.letters = await connect("Letters", "Billing", "Mail");
  id.orders = await connect("Orders", "Shop", "Billing");
  id.planned = await connect("Planned letters", "Shop", "Mail", { architectureState: "To-Be" });
  id.customer = await create("dataObject", { name: "Customer", personalData: true, leadingApplicationId: id.Shop });
  id.nothing = await create("dataObject", { name: "Nothing" });
  for (const interfaceId of [id.letters, id.orders, id.planned]) await create("interfaceDataObject", { interfaceId, dataObjectId: id.customer, direction: interfaceId === id.orders ? "Both ways" : "Source to target" });
});
after(async () => {
  await (await globalThis.__horizonDb)?.close();
});

describe("the order of the steps of a flow", () => {
  let steps: Record<string, string>;
  beforeEach(async () => {
    if (id.flow) await deleteRecord(await getDb(), "flow", id.flow, SYSTEM);
    id.flow = await create("flow", { name: "Customer orders" });
    steps = {};
    for (const [index, name] of ["a", "b", "c", "d"].entries()) steps[name] = await create("flowStep", { flowId: id.flow, name, position: index + 1, applicationId: id.Shop });
  });
  const put = (...names: string[][]) => call(order, id.flow, { steps: names.map((stage) => stage.map((name) => steps[name])) });

  it("becomes 1, 2, 3, the same number for steps at the same time, with entries only for those that move", async () => {
    const { status, json } = await put(["a"], ["c", "b"], ["d"]);
    assert.deepEqual([status, json.map((s: Step) => `${s.position} ${s.name}`)], [200, ["1 a", "2 c", "2 b", "3 d"]]);
    assert.deepEqual(await positions(id.flow), ["1 a", "2 b", "2 c", "3 d"]);
    const [d, c, before] = await history(3);
    assert.deepEqual([d, c].map((e) => `${e.action} ${e.collection} ${e.name}: ${e.fields.map(({ field, from, to }) => `${field} ${from} to ${to}`)}`), ["update flow-steps d: position 4 to 3", "update flow-steps c: position 3 to 2"]);
    assert.ok(d.changeId === c.changeId && before.changeId !== c.changeId, "one change with these two");
  });

  it("leaves no entry when nothing moves", async () => {
    const [last] = await history(1);
    assert.equal((await put(["a"], ["b"], ["c"], ["d"])).status, 200);
    assert.equal((await history(1))[0].id, last.id);
  });

  it("is refused when it was made for other steps, and then nothing changes", async () => {
    const before = await positions(id.flow);
    for (const names of [[["d"], ["a"], ["b"]], []]) assert.equal((await put(...names)).status, 409, JSON.stringify(names));
    const other = await create("flow", { name: "Another one" });
    const foreign = await create("flowStep", { flowId: other, name: "x", position: 7, applicationId: id.Shop });
    const mixed = await call(order, id.flow, { steps: [[foreign], [steps.a], [steps.b], [steps.c]] });
    assert.equal(mixed.status, 409);
    assert.match(mixed.json.error, /have changed in the meantime/);
    assert.equal((await call(order, id.flow, { steps: [[steps.d], [steps.a], [steps.b], [steps.c], [foreign]] })).status, 409);
    assert.deepEqual([await positions(id.flow), await positions(other)], [before, ["7 x"]]);
    await deleteRecord(await getDb(), "flow", other, SYSTEM);
  });

  it("puts a new step that says no position after all others, also those somebody else has just added", async () => {
    const request = (method: string, body: object) => new NextRequest("http://localhost/api/flow-steps", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const add = (name: string, more: object = {}) => addStep(request("POST", { flowId: id.flow, name, applicationId: id.Shop, ...more }));
    const added = await Promise.all([add("one"), add("another"), add("blank", { position: "" })]);
    assert.deepEqual((await Promise.all(added.map(async (res) => (await res.json()).position))).sort(), [5, 6, 7]);
    await add("first of all", { position: 0 });
    assert.deepEqual((await positions(id.flow)).map((text) => text.slice(0, 1)), ["0", "1", "2", "3", "4", "5", "6", "7"]);
    const kept = await changeStep(request("PATCH", { position: null, notes: "x" }), { params: Promise.resolve({ id: steps.c }) });
    assert.deepEqual([kept.status, (await kept.json()).position], [200, 3], "a change without one keeps it");

    const other = await create("flow", { name: "Empty one" });
    assert.equal((await stepsOf(other)).length, 0);
    await add("x", { flowId: other });
    assert.deepEqual(await positions(other), ["1 x"]);
    await deleteRecord(await getDb(), "flow", other, SYSTEM);
    assert.deepEqual([(await add("y", { flowId: NOBODY })).status, (await add("y", { position: "x" })).status], [422, 422]);
  });

  it("names every step once, in lists that are not empty, of a flow that exists", async () => {
    const all = Object.values(steps).map((step) => [step]);
    for (const body of [{ steps: [...all, [steps.a]] }, { steps: [...all, []] }, { steps: Object.values(steps) }, { steps: [["x"]] }, {}, { steps: all, more: 1 }]) assert.equal((await call(order, id.flow, body)).status, 422, JSON.stringify(body));
    assert.equal((await call(order, NOBODY, { steps: [] })).status, 404);
    assert.equal((await call(order, "x", { steps: [] })).status, 404);
  });
});

describe("a flow from the way of a data object", () => {
  it("has a step for every interface, from where the data comes from, all in one change", async () => {
    const { status, json } = await call(draft, id.customer, { name: "Customer data", trigger: "Somebody registers", owner: "Sales" });
    assert.deepEqual([status, json.name, json.trigger, json.owner], [201, "Customer data", "Somebody registers", "Sales"]);
    const steps = (await stepsOf(json.id)).sort((a, b) => a.position - b.position);
    assert.deepEqual(steps.map((s) => [s.position, s.name, s.interfaceId, s.direction]), [
      [1, "Exchange Customer with Billing", id.orders, "Both ways"],
      [2, "Send Customer to Mail", id.planned, "Source to target"],
      [3, "Send Customer to Mail (Letters)", id.letters, "Source to target"],
    ]);
    assert.ok(steps.every((s) => s.dataObjectId === id.customer));
    assert.equal(new Set((await history(4)).map((e) => e.changeId)).size, 1);
  });

  it("only takes the interfaces of the architecture state somebody looks at", async () => {
    // An interface needs both of its ends: this one leads to an application that is only planned.
    const portal = await create("application", { name: "Portal", businessDomain: "Sales", architectureState: "To-Be" });
    const sync = await create("interface", { name: "Sync", sourceApplicationId: id.Shop, targetApplicationId: portal });
    await create("interfaceDataObject", { interfaceId: sync, dataObjectId: id.customer });
    const over = async (name: string, state?: string) => (await stepsOf((await call(draft, id.customer, { name, state })).json.id)).map((s) => s.interfaceId).sort();
    assert.deepEqual(await over("Today", "As-Is"), [id.letters, id.orders].sort());
    assert.deepEqual(await over("Tomorrow", "To-Be"), [id.letters, id.orders, id.planned, sync].sort());
    assert.deepEqual(await over("Always"), [id.letters, id.orders, id.planned, sync].sort());
  });

  it("is refused as a whole when the name is taken or nothing carries the data", async () => {
    const before = (await listRecords(await getDb(), "flowStep")).length;
    assert.equal((await call(draft, id.customer, { name: "Today" })).status, 409);
    const empty = await call(draft, id.nothing, { name: "Empty" });
    assert.deepEqual([empty.status, empty.json.error], [422, "No interface carries Nothing, so there is nothing to make steps of"]);
    assert.equal((await call(draft, id.customer, { name: " " })).status, 422);
    assert.equal((await call(draft, NOBODY, { name: "Nobody" })).status, 404);
    assert.equal((await listRecords(await getDb(), "flowStep")).length, before);
    assert.ok(!(await listRecords(await getDb(), "flow")).some((flow) => flow.name === "Empty"));
  });
});
