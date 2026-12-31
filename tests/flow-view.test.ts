import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DataObject, FlowStep, Interface, InterfaceDataObject } from "../src/lib/db/schema";
import {
  absenceOf, allStages, completeStep, draftSteps, insertStep, isStoredOrder, linkStep, lostSteps, moveStep, orderOf, outsideSteps, summaryOf, withOrder, type FlowInterface, type StepValues,
} from "../src/lib/flow-view";
import { modelIn, stagesOf } from "../src/lib/flows";

const app = (id: string, architectureState: Interface["architectureState"] = "Both", hostingModel: "Cloud" | "SaaS" = "Cloud") => ({ id, name: id, hostingModel, architectureState });
const applications = [app("Shop"), app("Billing"), app("Mail", "Both", "SaaS"), app("Broker", "Both", "SaaS"), app("CRM", "To-Be")];
const iface = (id: string, sourceApplicationId: string, targetApplicationId: string, more: Partial<FlowInterface> = {}): FlowInterface => ({ id, name: id, sourceApplicationId, targetApplicationId, viaApplicationId: null, protocol: null, architectureState: "Both", ...more });
const interfaces = [iface("orders", "Shop", "Billing"), iface("letters", "Billing", "Mail"), iface("events", "Shop", "Billing", { viaApplicationId: "Broker" }), iface("sync", "Shop", "CRM"), iface("fax", "Shop", "Billing", { architectureState: "As-Is" })];
const dataObjects = [
  { id: "order", name: "Order", classification: "Internal" as const, personalData: false },
  { id: "customer", name: "Customer", classification: "Internal" as const, personalData: true },
  { id: "price", name: "Price", classification: "Public" as const, personalData: false },
];
const carries = (interfaceId: string, dataObjectId: string, direction: InterfaceDataObject["direction"] = "Source to target") => ({ id: `${interfaceId}-${dataObjectId}`, interfaceId, dataObjectId, direction });
const model = { applications, interfaces, dataObjects, interfaceDataObjects: [carries("orders", "order"), carries("letters", "customer"), carries("letters", "price", "Target to source"), carries("events", "customer", "Both ways")] };
const step = (id: string, position: number, more: Partial<FlowStep> = {}): FlowStep => ({
  id, flowId: "f", name: id, position, interfaceId: null, applicationId: null, dataObjectId: null, direction: "Source to target", notes: null, revision: 1, createdAt: new Date(position), updatedAt: new Date(position), ...more,
});

describe("a flow in an architecture state", () => {
  const flowSteps = [step("order", 1, { interfaceId: "orders" }), step("old", 2, { interfaceId: "fax" }), step("new", 3, { interfaceId: "sync" }), step("plan", 4, { applicationId: "CRM" })];
  const missing = (mode: Parameters<typeof modelIn>[1]) => stagesOf({ ...modelIn(model, mode), flowSteps }, "f").missing.map((s) => `${s.id}: ${absenceOf(s, model, mode)!.name} ${absenceOf(s, model, mode)!.state}`);

  it("names what a step lacks: the interface, one of its ends or the application", () => {
    assert.deepEqual(missing("as-is"), ["new: CRM To-Be", "plan: CRM To-Be"]);
    assert.deepEqual(missing("to-be"), ["old: fax As-Is"]);
    assert.deepEqual(missing("delta"), []);
    assert.equal(absenceOf(flowSteps[0], model, "as-is"), null);
  });

  it("counts seen calls only where something could have seen them, and never for a step inside an application", () => {
    const steps = [...flowSteps, step("check", 5, { applicationId: "Shop" })];
    const summary = (statuses: Record<string, "seen" | "not seen" | "not checked">) => summaryOf({ ...model, flowSteps: steps }, "f", "as-is", { orders: "not checked", fax: "not checked", sync: "not checked", ...statuses });
    assert.deepEqual([summary({}).calls, summary({}).seen], [2, null]);
    assert.equal(summary({ orders: "seen" }).seen, 1);
    assert.equal(summary({ fax: "not seen" }).seen, 0);
    assert.deepEqual([summary({}).stages.length, summary({}).missing.length, summary({}).applicationIds], [3, 2, ["Shop", "Billing"]]);
  });
});

describe("the order of the steps", () => {
  const order = [["a"], ["b", "c"], ["d"]];

  it("moves a step past the neighbours, and out of those at the same time", () => {
    assert.deepEqual(moveStep(order, "a", 1), [["b", "c"], ["a"], ["d"]]);
    assert.deepEqual(moveStep(order, "d", -1), [["a"], ["d"], ["b", "c"]]);
    assert.deepEqual(moveStep(order, "c", -1), [["a"], ["c"], ["b"], ["d"]]);
    assert.deepEqual(moveStep(order, "b", 1), [["a"], ["c"], ["b"], ["d"]]);
    assert.deepEqual([moveStep(order, "a", -1), moveStep(order, "d", 1)], [order, order]);
  });

  it("says that a step starts together with the one before it, or waits for it", () => {
    assert.deepEqual(linkStep(order, "b", true), [["a", "b", "c"], ["d"]]);
    assert.deepEqual(linkStep(order, "d", true), [["a"], ["b", "c", "d"]]);
    assert.deepEqual(linkStep(order, "c", false), [["a"], ["b"], ["c"], ["d"]]);
    assert.deepEqual([linkStep(order, "a", true), linkStep(order, "d", false), linkStep(order, "c", true)], [order, order, order]);
  });

  it("puts a new step after those that happen at the same time", () => {
    assert.deepEqual(insertStep(order, "b", "new"), [["a"], ["b", "c"], ["new"], ["d"]]);
  });

  it("shows an order that is not stored yet, together with steps of the other architecture state", () => {
    const steps = [step("a", 1, { interfaceId: "sync" }), step("b", 5, { applicationId: "Shop" }), step("c", 5, { interfaceId: "fax" })];
    assert.deepEqual(orderOf(allStages(model, steps, "f")), [["a"], ["b", "c"]]);
    assert.deepEqual(orderOf(allStages(model, withOrder(steps, [["c"], ["a", "b"]]), "f")), [["c"], ["a", "b"]]);
  });

  it("does not swap steps that are joined, so that taking them apart brings back what was there", () => {
    const steps = ["a", "b", "c"].map((id, i) => step(id, i + 1, { applicationId: "Shop" }));
    const shown = (order: string[][]) => orderOf(allStages(model, withOrder(steps, order), "f"));
    // "c" was added last and moved to the front.
    const front = [["c"], ["a"], ["b"]];
    const joined = shown(linkStep(front, "a", true));
    assert.deepEqual(joined, [["c", "a"], ["b"]]);
    assert.deepEqual(shown(linkStep(joined, "a", false)), front);
  });

  it("knows when it is stored, whatever the order of those at the same time", () => {
    const stored = [{ id: "a", position: 1 }, { id: "b", position: 2 }, { id: "c", position: 1 }];
    assert.ok(isStoredOrder(stored, [["c", "a"], ["b"]]));
    assert.ok(!isStoredOrder(stored, [["c"], ["a"], ["b"]]));
    assert.ok(!isStoredOrder(stored, [["c", "a"], ["b"], ["new"]]) && !isStoredOrder(stored, [["c", "a"]]), "somebody has added or deleted one");
  });
});

describe("the form of a step", () => {
  const empty: StepValues = { kind: "interface", interfaceId: "", applicationId: "", dataObjectId: "", direction: "Source to target", name: "", notes: "" };
  const change = (before: StepValues, values: Partial<StepValues>) => completeStep({ ...before, ...values }, before, model);

  it("takes data object, direction and name from the interface", () => {
    const orders = change(empty, { interfaceId: "orders" });
    assert.deepEqual([orders.dataObjectId, orders.direction, orders.name], ["order", "Source to target", "Send Order to Billing"]);
    // Two data objects: the person chooses.
    const letters = change(orders, { interfaceId: "letters" });
    assert.deepEqual([letters.dataObjectId, letters.name], ["", "letters"]);
    const price = change(letters, { dataObjectId: "price" });
    assert.deepEqual([price.direction, price.name], ["Target to source", "Get Price from Mail"]);
  });

  it("starts from source to target when the interface has it both ways, and lets the person choose", () => {
    const events = change(empty, { interfaceId: "events" });
    assert.deepEqual([events.dataObjectId, events.direction], ["customer", "Source to target"]);
    const back = change(events, { direction: "Target to source" });
    assert.deepEqual([back.direction, back.name], ["Target to source", "Get Customer from Billing"]);
    assert.equal(change(back, { notes: "x" }).direction, "Target to source");
  });

  it("leaves a name alone that somebody has written, also while it is being written", () => {
    const orders = change(empty, { interfaceId: "orders" });
    assert.equal(change(orders, { name: "B" }).name, "B");
    assert.equal(change(orders, { name: "" }).name, "");
    assert.equal(change({ ...orders, name: "Pay" }, { interfaceId: "letters" }).name, "Pay");
  });

  it("keeps a data object that was chosen before the interface", () => {
    const chosen = change(empty, { dataObjectId: "price" });
    assert.equal(change(chosen, { interfaceId: "orders" }).dataObjectId, "price");
  });

  it("suggests a name for a step inside an application", () => {
    const inside = change(change(empty, { kind: "application", applicationId: "Shop" }), { dataObjectId: "order" });
    assert.equal(inside.name, "Process Order");
  });
});

describe("sensitive data that leaves the own applications", () => {
  const found = (steps: Partial<FlowStep>[]) => outsideSteps(stagesOf({ ...model, flowSteps: steps.map((more, i) => step(`s${i}`, i, more)) }, "f").stages, model).map((o) => `${o.applicationId} ${o.dataObjectId} ${o.steps.map((s) => s.number)}`);

  it("is what a SaaS gets or passes on, with the numbers of the steps", () => {
    assert.deepEqual(
      found([{ interfaceId: "letters", dataObjectId: "customer" }, { interfaceId: "letters", dataObjectId: "price" }, { interfaceId: "events", dataObjectId: "customer" }, { interfaceId: "letters", dataObjectId: "customer" }]),
      ["Mail customer 1,4", "Broker customer 3"],
    );
  });

  it("is not what comes from outside, unless it also goes there", () => {
    assert.deepEqual(found([{ interfaceId: "letters", dataObjectId: "customer", direction: "Target to source" }]), []);
    assert.deepEqual(found([{ interfaceId: "letters", dataObjectId: "customer", direction: "Both ways" }]), ["Mail customer 1"]);
    assert.deepEqual(found([{ interfaceId: "letters" }, { applicationId: "Mail", dataObjectId: "customer" }]), []);
  });
});

describe("a flow drafted from the way of a data object", () => {
  const object = { id: "customer", name: "Customer", leadingApplicationId: "Billing" } as DataObject;
  const names = (links: ReturnType<typeof carries>[], leadingApplicationId: string | null = "Billing") => draftSteps({ ...model, interfaceDataObjects: links }, { ...object, leadingApplicationId }).map((s) => `${s.interfaceId}: ${s.name} (${s.direction})`);

  it("starts where the data comes from and has a step for every interface that carries it", () => {
    assert.deepEqual(names([carries("sync", "customer"), carries("letters", "customer"), carries("orders", "customer", "Target to source"), carries("letters", "price")]), [
      "letters: Send Customer to Mail (Source to target)",
      "orders: Get Customer from Billing (Target to source)",
      "sync: Send Customer to CRM (Source to target)",
    ]);
  });

  it("tells steps between the same applications apart, and ends when the data goes in a circle", () => {
    assert.deepEqual(names([carries("orders", "customer"), carries("events", "customer"), carries("fax", "customer", "Both ways")], null), [
      "orders: Send Customer to Billing (Source to target)",
      "events: Send Customer to Billing (events) (Source to target)",
      "fax: Exchange Customer with Billing (Both ways)",
    ]);
    assert.equal(names([carries("orders", "customer"), carries("fax", "customer", "Target to source")], null).length, 2);
    assert.deepEqual(names([]), []);
  });
});

it("the question before a delete names the steps that go with it, if there are any", () => {
  assert.equal(lostSteps(0, "over it"), "");
  assert.equal(lostSteps(1, "over it"), " 1 step of named flows goes over it and is deleted, too.");
  assert.equal(lostSteps(3, "through it"), " 3 steps of named flows go through it and are deleted, too.");
});
