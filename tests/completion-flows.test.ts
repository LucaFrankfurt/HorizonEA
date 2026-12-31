import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { clearDatabase } = await import("../src/lib/db/collections");
const { createRecord, listRecords } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { completeInitiative, planCompletion } = await import("../src/lib/completion");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
import type { ResourceKey } from "../src/lib/api/resources";

/** What completing an initiative means for places, interfaces and data objects. */
describe("completing an initiative carries data flows over", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  let id: Record<string, string>;
  before(async () => {
    db = await getDb();
  });
  beforeEach(async () => {
    await clearDatabase(db);
    id = {};
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  const add = async (key: ResourceKey, row: Record<string, unknown>) => String((await createRecord(db, key, row, SYSTEM)).id);
  const named = async (key: ResourceKey, name: string, row: Record<string, unknown> = {}) => (id[name] = await add(key, { name, ...row }));
  /** "Shop" for one that is there today, "New: To-Be" for a planned one. */
  const apps = async (...names: string[]) => {
    for (const text of names) {
      const [name, state] = text.split(": ");
      await named("application", name, { businessDomain: "Sales", ...(state ? { architectureState: state, lifecycleStatus: "Planned" } : {}) });
    }
  };
  const iface = (name: string, source: string, target: string, row: Record<string, unknown> = {}) => named("interface", name, { sourceApplicationId: id[source], targetApplicationId: id[target], ...row });
  const carries = (name: string, object: string, row: Record<string, unknown> = {}) => add("interfaceDataObject", { interfaceId: id[name], dataObjectId: id[object], ...row });
  const initiative = async (name: string, ...items: [from: string | null, to: string | null][]) => {
    await named("initiative", name, { strategy: "Replace" });
    for (const [from, to] of items) await add("initiativeItem", { initiativeId: id[name], kind: "Application", sourceApplicationId: from && id[from], targetApplicationId: to && id[to] });
  };
  const plan = async (name: string, ...groups: string[]) => planCompletion(await loadModelFrom(db), id[name]).filter((step) => !groups.length || groups.includes(step.group));
  const texts = async (name: string, ...groups: string[]) => (await plan(name, ...groups)).map((step) => step.text).sort();
  const complete = async (name: string) => {
    await completeInitiative(db, id[name], (await plan(name)).map((step) => step.id), SYSTEM);
    assert.deepEqual(await texts(name), [], "nothing is left to do");
  };

  it("brings the places of an application in step", async () => {
    await apps("Shop", "Old", "Bystander");
    for (const name of ["old-host", "new-host", "db-host"]) await named("asset", name, { assetType: "Server" });
    const place = (app: string, asset: string, row: object = {}) => add("applicationAsset", { applicationId: id[app], assetId: id[asset], ...row });
    await place("Shop", "old-host", { architectureState: "As-Is" });
    const next = await place("Shop", "new-host", { architectureState: "To-Be" });
    await place("Shop", "new-host", { architectureState: "To-Be", environment: "Staging" });
    const kept = await place("Shop", "db-host", { role: "Database" });
    await place("Old", "db-host", { role: "Database" });
    const others = [await place("Bystander", "old-host", { architectureState: "As-Is" }), await place("Bystander", "new-host", { architectureState: "To-Be" })];
    await initiative("Move", ["Shop", "Shop"], ["Old", null]);

    assert.deepEqual(await texts("Move", "IT assets"), ["Old no longer keeps its data on db-host", "Shop no longer runs on old-host", "Shop runs on new-host", "Shop runs on new-host (Staging)"]);
    await initiative("Second", ["Shop", "Shop"]);
    assert.deepEqual((await plan("Move", "IT assets")).map((step) => step.caution).filter(Boolean), Array(3).fill("Shop is also being changed by Second"), "which of the two moves it is not known");

    await complete("Move");
    const links = await listRecords(db, "applicationAsset");
    assert.deepEqual(new Map(links.map((link) => [link.id, link.architectureState])).get(next), "Both");
    assert.deepEqual(links.filter((link) => link.applicationId !== id.Bystander).length, 3);
    assert.ok([kept, ...others].every((other) => links.some((link) => link.id === other)));
  });

  it("puts the replacement in front of others, and names it as the leading application", async () => {
    await apps("Shop", "Gateway: To-Be", "Second Gateway: To-Be", "Old Gateway", "Alone");
    await named("asset", "web-1", { assetType: "Server" });
    const shop = await add("applicationAsset", { applicationId: id.Shop, assetId: id["web-1"], entryApplicationId: id["Old Gateway"] });
    const gateway = await add("applicationAsset", { applicationId: id.Gateway, assetId: id["web-1"], entryApplicationId: id["Old Gateway"], environment: "Staging" });
    await named("dataObject", "Route", { leadingApplicationId: id["Old Gateway"] });
    await named("dataObject", "Order", { leadingApplicationId: id.Alone });

    await initiative("Switch off", ["Old Gateway", null], ["Alone", null]);
    assert.deepEqual(await texts("Switch off", "IT assets", "Data objects"), [], "without a replacement there is nothing to suggest");

    await initiative("Replace", ["Old Gateway", "Gateway"]);
    assert.deepEqual(await texts("Replace", "IT assets", "Data objects"), [
      "Gateway is the leading application of Route instead of Old Gateway",
      "Gateway stands in front of Shop on web-1 instead of Old Gateway",
      "Nothing stands in front of Gateway on web-1 (Staging) any more: Gateway itself replaces Old Gateway",
    ]);
    assert.ok((await plan("Replace", "Data objects")).every((step) => step.caution === "Old Gateway is also being changed by Switch off"));
    await add("initiativeItem", { initiativeId: id.Replace, kind: "Application", sourceApplicationId: id["Old Gateway"], targetApplicationId: id["Second Gateway"] });
    assert.match((await plan("Replace", "Data objects"))[0].caution!, /The initiative also names Second Gateway$/);

    await complete("Replace");
    const entries = new Map((await listRecords(db, "applicationAsset")).map((link) => [link.id, link.entryApplicationId]));
    assert.deepEqual([entries.get(shop), entries.get(gateway)], [id.Gateway, null]);
    assert.deepEqual((await listRecords(db, "dataObject")).map((object) => [object.name, object.leadingApplicationId]), [["Order", id.Alone], ["Route", id.Gateway]]);
  });

  it("lets the replacement pass interfaces on", async () => {
    await apps("Shop", "Billing", "Old Broker", "Broker: To-Be", "Later: To-Be");
    await iface("Orders", "Shop", "Billing", { viaApplicationId: id["Old Broker"] });
    await iface("Status", "Broker", "Shop", { viaApplicationId: id["Old Broker"] });
    await iface("Planned", "Shop", "Broker", { viaApplicationId: id.Later, architectureState: "To-Be" });
    await initiative("Broker change", ["Old Broker", "Broker"]);
    assert.deepEqual(await texts("Broker change", "Interfaces"), [
      '"Orders" (Shop → Billing) is passed on by Broker instead of Old Broker',
      '"Status" (Broker → Shop) needs nothing in between any more: one of the two replaces Old Broker',
    ], "what goes through an application that is still planned is not in use yet");
    await complete("Broker change");
    assert.deepEqual((await listRecords(db, "interface")).map((i) => [i.name, i.viaApplicationId, i.architectureState]), [["Orders", id.Broker, "Both"], ["Planned", id.Later, "To-Be"], ["Status", null, "Both"]]);
  });

  it("replaces a current interface through the old broker by the planned one, with its data", async () => {
    await apps("Shop", "Billing", "Old Broker", "Broker: To-Be");
    await iface("Orders", "Shop", "Billing", { viaApplicationId: id["Old Broker"], architectureState: "As-Is" });
    await iface("Order events", "Shop", "Billing", { viaApplicationId: id.Broker, architectureState: "To-Be" });
    await iface("Prices", "Shop", "Billing", { viaApplicationId: id["Old Broker"], architectureState: "As-Is" });
    await iface("Prices", "Shop", "Billing", { architectureState: "To-Be" });
    await iface("Unrelated", "Billing", "Shop", { architectureState: "To-Be" });
    await named("dataObject", "Order");
    await carries("Orders", "Order");
    await initiative("Broker change", ["Old Broker", "Broker"]);
    assert.deepEqual(await texts("Broker change", "Interfaces", "Data objects"), [
      '"Order events" (Shop → Billing) carries Order, as "Orders" did',
      '"Order events" (Shop → Billing) is in use',
      '"Orders" (Shop → Billing) is removed, with its link to Order',
      '"Prices" (Shop → Billing) is in use',
      '"Prices" (Shop → Billing) is removed',
    ]);
    await complete("Broker change");
    assert.deepEqual((await listRecords(db, "interface")).map((i) => [i.name, i.architectureState]), [["Order events", "Both"], ["Prices", "Both"], ["Unrelated", "To-Be"]]);
    assert.deepEqual((await listRecords(db, "interfaceDataObject")).map((link) => [link.interfaceId, link.dataObjectId]), [[id["Order events"], id.Order]]);
  });

  it("hands the data of removed interfaces over to the one that takes their place, in the right direction", async () => {
    await apps("Old CRM", "ERP", "CRM: To-Be");
    await iface("Customer sync", "Old CRM", "ERP");
    await iface("Invoice lookup", "ERP", "Old CRM");
    await iface("CRM API", "ERP", "CRM", { architectureState: "To-Be" });
    for (const name of ["Customer", "Contract", "Invoice"]) await named("dataObject", name);
    await carries("Customer sync", "Customer", { notes: "key accounts" });
    await carries("Customer sync", "Contract", { direction: "Target to source" });
    await carries("Customer sync", "Invoice");
    await carries("Invoice lookup", "Customer");
    await carries("CRM API", "Invoice");
    await initiative("New CRM", ["Old CRM", "CRM"]);
    assert.deepEqual(await texts("New CRM", "Interfaces", "Data objects"), [
      '"CRM API" (ERP → CRM) carries Customer and Contract, as "Customer sync" and "Invoice lookup" did',
      '"CRM API" (ERP → CRM) is in use',
      '"Customer sync" (Old CRM → ERP) is removed, with its links to Customer, Contract and Invoice',
      '"Invoice lookup" (ERP → Old CRM) is removed, with its link to Customer',
    ]);
    assert.ok((await plan("New CRM")).every((step) => !step.caution));
    await complete("New CRM");
    const names = new Map(Object.entries(id).map(([name, value]) => [value, name]));
    assert.deepEqual((await listRecords(db, "interfaceDataObject")).map((link) => [names.get(String(link.interfaceId)), names.get(String(link.dataObjectId)), link.direction, link.notes]).sort(), [
      ["CRM API", "Contract", "Source to target", null],
      ["CRM API", "Customer", "Both ways", "key accounts"],
      ["CRM API", "Invoice", "Source to target", null],
    ]);
  });

  it("does not drop data without a word when nothing takes over", async () => {
    await apps("Old CRM", "ERP", "Archive", "CRM: To-Be");
    await named("dataObject", "Customer");
    await iface("Customer sync", "Old CRM", "ERP");
    await iface("Plain", "Old CRM", "Archive");
    await carries("Customer sync", "Customer");
    await initiative("New CRM", ["Old CRM", "CRM"]);
    const removals = async () => (await plan("New CRM", "Interfaces")).filter((step) => step.changes[0].set === null).map((step) => [step.text, step.caution]);
    const caution = "No interface between CRM and ERP carries Customer yet. Document that first, or tick this if the data takes another way now or is no longer needed";
    const sync = '"Customer sync" (Old CRM → ERP) is removed, with its link to Customer';
    assert.deepEqual(await removals(), [[sync, caution], ['"Plain" (Old CRM → Archive) is removed', undefined]]);

    // Which of two takes over is for a person to say, unless one has the same name.
    for (const name of ["Accounts", "Contacts"]) await iface(name, "CRM", "ERP", { architectureState: "To-Be" });
    assert.equal((await removals())[0][1], caution);
    await iface("Customer sync", "CRM", "ERP", { architectureState: "To-Be" });
    assert.deepEqual((await removals())[0], [sync, undefined]);
    assert.deepEqual(await texts("New CRM", "Data objects"), ['"Customer sync" (CRM → ERP) carries Customer, as "Customer sync" did']);

    // Without a replacement the data flow ends with the application. That is the point of it.
    await initiative("Switch off", ["Old CRM", null]);
    assert.deepEqual((await plan("Switch off", "Interfaces")).map((step) => step.caution), ["Old CRM is also being changed by New CRM", "Old CRM is also being changed by New CRM"]);
  });
});
