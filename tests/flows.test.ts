import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Flow, FlowStep, Interface, InterfaceDataObject } from "../src/lib/db/schema";
import { factsOf, flowsThrough, modelIn, stagesOf, wayOf } from "../src/lib/flows";

const apps = ["shop", "billing", "mail", "broker"].map((id) => ({ id, hostingModel: id === "mail" ? ("SaaS" as const) : ("Cloud" as const) }));
const iface = (id: string, sourceApplicationId: string, targetApplicationId: string, more: Partial<Interface> = {}) => ({ id, name: id, sourceApplicationId, targetApplicationId, viaApplicationId: null, ...more });
const carries = (interfaceId: string, dataObjectId: string, direction: InterfaceDataObject["direction"] = "Source to target") => ({ id: `${interfaceId}-${dataObjectId}`, interfaceId, dataObjectId, direction });
const objects = [
  { id: "order", leadingApplicationId: "shop", classification: "Internal" as const, personalData: false },
  { id: "customer", leadingApplicationId: "billing", classification: "Confidential" as const, personalData: true },
];
const step = (id: string, position: number, more: Partial<FlowStep> = {}): FlowStep => ({
  id, flowId: "f", name: id, position, interfaceId: null, applicationId: null, dataObjectId: null, direction: "Source to target", notes: null, revision: 1, createdAt: new Date(position), updatedAt: new Date(position), ...more,
});

describe("the way of a data object", () => {
  const model = { applications: apps, interfaces: [iface("i1", "shop", "billing"), iface("i2", "billing", "mail", { viaApplicationId: "broker" }), iface("i3", "billing", "shop")], dataObjects: objects };
  const text = (way: ReturnType<typeof wayOf>) => way.edges.map((e) => `${e.from} ${e.bothWays ? "<>" : ">"} ${e.to} ${e.interfaceIds.join("+")}${e.via.length ? ` via ${e.via}` : ""}`);

  it("goes in the direction of the data, whoever calls whom", () => {
    assert.deepEqual(text(wayOf({ ...model, interfaceDataObjects: [carries("i1", "order"), carries("i2", "order")] }, "order")), ["shop > billing i1", "billing > mail i2 via broker"]);
    assert.deepEqual(text(wayOf({ ...model, interfaceDataObjects: [carries("i1", "order", "Target to source")] }, "order")), ["billing > shop i1"]);
  });

  it("is one line for what goes there and back, from the side of the leading application", () => {
    assert.deepEqual(text(wayOf({ ...model, interfaceDataObjects: [carries("i1", "order"), carries("i3", "order")] }, "order")), ["shop <> billing i1+i3"]);
    assert.deepEqual(text(wayOf({ ...model, interfaceDataObjects: [carries("i1", "customer", "Both ways")] }, "customer")), ["billing <> shop i1"]);
  });

  it("starts with the leading application, unless it is not part of the landscape", () => {
    const links = { interfaceDataObjects: [carries("i1", "customer")] };
    assert.deepEqual(wayOf({ ...model, ...links }, "customer").applicationIds, ["billing", "shop"]);
    const without = wayOf({ ...model, ...links, applications: apps.filter((a) => a.id !== "billing"), interfaces: [] }, "customer");
    assert.deepEqual([without.leadingApplicationId, without.applicationIds, without.edges], [null, [], []]);
  });
});

describe("the steps of a flow", () => {
  const interfaces = [iface("order", "shop", "billing"), iface("mail", "billing", "mail", { viaApplicationId: "broker" })];
  const steps = [
    step("check", 1, { applicationId: "shop" }),
    step("bill", 5, { interfaceId: "order", dataObjectId: "order" }),
    step("answer", 5, { interfaceId: "order", dataObjectId: "customer", direction: "Target to source", createdAt: new Date(6) }),
    step("send", 9, { interfaceId: "mail", dataObjectId: "customer" }),
    step("gone", 7, { interfaceId: "planned" }),
    step("other", 1, { flowId: "g", interfaceId: "mail" }),
  ];
  const model = { applications: apps, interfaces, flowSteps: steps, dataObjects: objects };

  it("are numbered in order, those at the same time with a letter", () => {
    const { stages, missing } = stagesOf(model, "f");
    assert.deepEqual(stages.map((stage) => stage.map((s) => `${s.number} ${s.from}>${s.to} ${s.step.id}`)), [["1 shop>shop check"], ["2a shop>billing bill", "2b billing>shop answer"], ["3 billing>mail send"]]);
    assert.deepEqual(missing.map((s) => s.id), ["gone"]);
  });

  it("say what the flow touches and who gets it outside", () => {
    assert.deepEqual(factsOf(stagesOf(model, "f").stages, model), { applicationIds: ["shop", "billing", "broker", "mail"], dataObjectIds: ["order", "customer"], classification: "Confidential", personalData: true, externalIds: ["mail"] });
    assert.deepEqual(factsOf([], model), { applicationIds: [], dataObjectIds: [], classification: null, personalData: false, externalIds: [] });
  });

  it("exist in a landscape when the interface and both its ends do", () => {
    const state = (id: string) => (id === "mail" ? ("To-Be" as const) : id === "broker" ? ("As-Is" as const) : ("Both" as const));
    const both = { ...model, applications: apps.map((a) => ({ ...a, architectureState: state(a.id) })), interfaces: interfaces.map((i) => ({ ...i, architectureState: "Both" as const })) };
    const names = (mode: Parameters<typeof modelIn>[1]) => stagesOf(modelIn(both, mode), "f").stages.flat().map((s) => s.step.id);
    assert.deepEqual([names("as-is"), names("to-be"), names("delta")], [["check", "bill", "answer"], ["check", "bill", "answer", "send"], ["check", "bill", "answer", "send"]], "what only passes it on may be missing");
    const planned = { ...both, interfaces: both.interfaces.map((i) => ({ ...i, architectureState: i.id === "order" ? ("To-Be" as const) : ("Both" as const) })) };
    assert.deepEqual(stagesOf(modelIn(planned, "as-is"), "f").missing.map((s) => s.id), ["bill", "answer", "gone", "send"]);
  });

  it("tell which flows go through an interface or an application", () => {
    const flows = ["f", "g"].map((id) => ({ id, name: id }) as Flow);
    const through = (what: Parameters<typeof flowsThrough>[1]) => flowsThrough({ ...model, flows }, what).map(({ flow, steps: own }) => `${flow.id}: ${own.map((s) => s.id).join(" ")}`);
    assert.deepEqual(through({ interfaceId: "mail" }), ["f: send", "g: other"]);
    assert.deepEqual(through({ applicationId: "shop" }), ["f: check bill answer"]);
    assert.deepEqual(through({ applicationId: "broker" }), ["f: send", "g: other"]);
  });
});
