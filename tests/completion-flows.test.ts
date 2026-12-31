import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { clearDatabase } = await import("../src/lib/db/collections");
const { createRecord, listRecords, updateRecord } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { completeInitiative, planCompletion } = await import("../src/lib/completion");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
import type { ResourceKey } from "../src/lib/api/resources";

/** What completing an initiative means for places, interfaces, data objects and flows. */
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

  describe("and the steps of flows", () => {
    let position = 0;
    /** A step over an interface or inside an application, after the one before unless `row` says otherwise. */
    const step = (flow: string, name: string, place: string, row: Record<string, unknown> = {}) =>
      add("flowStep", { flowId: id[flow], name, position: ++position, [Object.hasOwn(row, "applicationId") ? "applicationId" : "interfaceId"]: id[place], ...row });
    const steps = async () => {
      const names = new Map(Object.entries(id).map(([name, value]) => [value, name]));
      return (await listRecords(db, "flowStep")).map((row) => `${row.name}: ${names.get(String(row.interfaceId ?? row.applicationId))}, ${row.direction}`).sort();
    };
    const removal = async (initiativeName: string, name: string) => {
      const found = (await plan(initiativeName, "Interfaces")).find((s) => s.changes.at(-1)!.recordId === id[name])!;
      return [found.text, found.caution];
    };
    beforeEach(async () => {
      await apps("Old CRM", "ERP", "Archive", "CRM: To-Be");
      for (const name of ["Onboarding", "Billing run"]) await named("flow", name);
      for (const name of ["Customer", "Contract"]) await named("dataObject", name);
    });

    it("moves them with the removal of the interface, turned round where needed", async () => {
      await iface("Customer sync", "Old CRM", "ERP");
      await iface("CRM API", "ERP", "CRM", { architectureState: "To-Be" });
      await iface("Reports", "ERP", "Archive");
      const ids = [await step("Onboarding", "Send the customer", "Customer sync", { dataObjectId: id.Customer }), await step("Onboarding", "Answer", "Customer sync", { direction: "Target to source" })];
      await step("Billing run", "Compare", "Customer sync", { direction: "Both ways" });
      await step("Billing run", "Report", "Reports");
      await initiative("New CRM", ["Old CRM", "CRM"]);

      assert.deepEqual(await removal("New CRM", "Customer sync"), ['"Customer sync" (Old CRM → ERP) is removed. "Billing run" and "Onboarding" go over "CRM API" (ERP → CRM) instead', undefined]);
      const untouched = await steps();
      await completeInitiative(db, id["New CRM"], [], SYSTEM);
      assert.deepEqual(await steps(), untouched, "whoever keeps the interface keeps the steps on it");
      await complete("New CRM");
      assert.deepEqual(await steps(), ["Answer: CRM API, Source to target", "Compare: CRM API, Both ways", "Report: Reports, Source to target", "Send the customer: CRM API, Target to source"]);
      assert.deepEqual((await listRecords(db, "flowStep")).filter((row) => ids.includes(String(row.id))).length, 2, "the same records as before");
    });

    it("lets go of a step that the flow has over the new interface already", async () => {
      await iface("Customer sync", "Old CRM", "ERP", { architectureState: "As-Is" });
      await iface("CRM API", "CRM", "ERP", { architectureState: "To-Be" });
      await step("Onboarding", "Send the customer", "Customer sync", { position: 1, dataObjectId: id.Customer });
      const next = await step("Onboarding", "Send the customer to the ERP", "CRM API", { position: 1, dataObjectId: id.Customer });
      await step("Onboarding", "Send the contract", "Customer sync", { position: 2, dataObjectId: id.Contract });
      await step("Billing run", "Ask for the customer", "Customer sync", { position: 1 });
      await step("Billing run", "Ask for the customer", "CRM API", { position: 4 });
      await initiative("New CRM", ["Old CRM", "CRM"]);
      const has = (flow: string, next: string, old: string) => `. "${flow}" has "${next}" over "CRM API" (CRM → ERP) already, so the old step "${old}" is removed`;
      assert.deepEqual(await removal("New CRM", "Customer sync"), [
        `"Customer sync" (Old CRM → ERP) is removed. "Onboarding" goes over "CRM API" (CRM → ERP) instead${has("Billing run", "Ask for the customer", "Ask for the customer")}${has("Onboarding", "Send the customer to the ERP", "Send the customer")}`,
        undefined,
      ]);
      const shown = (await plan("New CRM")).map((s) => s.id);
      await step("Onboarding", "Send the customer again", "Customer sync", { position: 1, dataObjectId: id.Customer });
      await assert.rejects(completeInitiative(db, id["New CRM"], shown, SYSTEM), /has changed since the preview/, "one more step would move");
      await complete("New CRM");
      assert.deepEqual(await steps(), ["Ask for the customer", "Send the contract", "Send the customer again", "Send the customer to the ERP"].map((name) => `${name}: CRM API, Source to target`));
      assert.ok((await listRecords(db, "flowStep")).some((row) => row.id === next));
    });

    it("lets a planned step stand in for one old step only, the closest", async () => {
      await iface("Customer sync", "Old CRM", "ERP");
      await iface("Contract sync", "Old CRM", "ERP");
      await iface("CRM API", "CRM", "ERP", { architectureState: "To-Be" });
      const send = (place: string, at: number, notes?: string) => step("Onboarding", "Send the customer", place, { position: at, dataObjectId: id.Customer, notes });
      await send("Customer sync", 1);
      await send("Customer sync", 4, "again, once it is approved");
      await send("CRM API", 5);
      // Two old interfaces have the same successor.
      await step("Billing run", "Send the contract", "Contract sync", { position: 1, dataObjectId: id.Contract });
      await step("Billing run", "Send the old contract", "Customer sync", { position: 1, dataObjectId: id.Contract });
      await step("Billing run", "Send the contract", "CRM API", { position: 1, dataObjectId: id.Contract });
      await initiative("New CRM", ["Old CRM", "CRM"]);
      await complete("New CRM");
      const stored = (await listRecords(db, "flowStep")).map((row) => [row.flowId === id.Onboarding ? "Onboarding" : "Billing run", row.position, row.name, row.notes, row.interfaceId === id["CRM API"]].join(" ")).sort();
      assert.deepEqual(stored, ["Billing run 1 Send the contract  true", "Billing run 1 Send the old contract  true", "Onboarding 1 Send the customer  true", "Onboarding 5 Send the customer  true"]);
    });

    it("knows the step that was planned with the name the form suggests, wherever it is", async () => {
      await iface("Customer sync", "ERP", "Old CRM");
      await iface("CRM API", "ERP", "CRM", { architectureState: "To-Be" });
      for (const object of ["Customer", "Contract"]) await step("Onboarding", `Send ${object} to Old CRM`, "Customer sync", { dataObjectId: id[object] });
      await step("Onboarding", "Close the case", "ERP", { applicationId: id.ERP });
      await step("Onboarding", "Send Customer to CRM", "CRM API", { dataObjectId: id.Customer });
      await initiative("New CRM", ["Old CRM", "CRM"]);
      await complete("New CRM");
      assert.deepEqual(await steps(), ["Close the case: ERP, Source to target", "Send Contract to Old CRM: CRM API, Source to target", "Send Customer to CRM: CRM API, Source to target"]);
    });

    it("takes a step that goes both ways for the one that the planned step does one way", async () => {
      await apps("Shop");
      await iface("Old sync", "Shop", "Old CRM");
      await iface("New sync", "Shop", "CRM");
      await step("Onboarding", "Exchange the customer", "Old sync", { position: 1, dataObjectId: id.Customer, direction: "Both ways" });
      await step("Onboarding", "Send the customer", "New sync", { position: 1, dataObjectId: id.Customer });
      await initiative("New CRM", ["Old CRM", "CRM"]);
      await complete("New CRM");
      assert.deepEqual(await steps(), ["Send the customer: New sync, Source to target"]);
    });

    it("keeps a step that only looks like one the flow has over the new interface", async () => {
      await apps("Shop");
      await iface("Credit API", "Shop", "Old CRM");
      await iface("Address API", "Shop", "CRM");
      await step("Onboarding", "Check the credit", "Credit API", { position: 1, dataObjectId: id.Customer });
      await step("Onboarding", "Ask for the address", "Address API", { position: 1, dataObjectId: id.Customer });
      await step("Billing run", "Say that the customer has left", "Credit API", { position: 1 });
      await step("Billing run", "Ask for the limit", "Address API", { position: 1 });
      await step("Billing run", "Answer", "Credit API", { position: 2, dataObjectId: id.Contract, direction: "Target to source" });
      await step("Billing run", "Call", "Address API", { position: 2, dataObjectId: id.Contract });
      const inside = (name: string, place: string) => step("Onboarding", name, place, { position: 3, applicationId: id[place], dataObjectId: id.Customer });
      await inside("Rate the customer", "Old CRM");
      await inside("Write the welcome letter", "CRM");
      await initiative("New CRM", ["Old CRM", "CRM"]);

      // The new CRM is planned: only the same data object at the same time says that a step replaces another one.
      const replaced = [
        '"Credit API" (Shop → Old CRM) is removed. "Billing run" goes over "Address API" (Shop → CRM) instead. "Onboarding" has "Ask for the address" over "Address API" (Shop → CRM) already, so the old step "Check the credit" is removed',
        '"Rate the customer" of "Onboarding" no longer happens in Old CRM, only as "Write the welcome letter" in CRM',
      ];
      assert.deepEqual((await texts("New CRM", "Interfaces", "Flows")).filter((text) => text.includes("Onboarding")), replaced);
      // It is in use: whatever happens at the same time are two things.
      await updateRecord(db, "application", id.CRM, { architectureState: "Both", lifecycleStatus: "Active" }, SYSTEM);
      await complete("New CRM");
      assert.deepEqual(await steps(), [
        "Answer: Address API, Target to source",
        "Ask for the address: Address API, Source to target",
        "Ask for the limit: Address API, Source to target",
        "Call: Address API, Source to target",
        "Check the credit: Address API, Source to target",
        "Rate the customer: CRM, Source to target",
        "Say that the customer has left: Address API, Source to target",
        "Write the welcome letter: CRM, Source to target",
      ]);
    });

    it("does not ask for a step that the flow has over one of several new interfaces", async () => {
      await iface("Customer sync", "Old CRM", "ERP");
      for (const name of ["Customer events", "Customer batch"]) {
        await iface(name, "CRM", "ERP", { architectureState: "To-Be" });
        await carries(name, "Customer");
      }
      await step("Onboarding", "Send the customer", "Customer sync", { position: 1, dataObjectId: id.Customer });
      await initiative("New CRM", ["Old CRM", "CRM"]);
      assert.match((await removal("New CRM", "Customer sync"))[1]!, /^Let the step of "Onboarding" go over another interface first/);
      await step("Onboarding", "Send the customer to the ERP", "Customer batch", { position: 1, dataObjectId: id.Customer });
      assert.deepEqual(await removal("New CRM", "Customer sync"), ['"Customer sync" (Old CRM → ERP) is removed. "Onboarding" has "Send the customer to the ERP" over "Customer batch" (CRM → ERP) already, so the old step "Send the customer" is removed', undefined]);
      await complete("New CRM");
      assert.deepEqual(await steps(), ["Send the customer to the ERP: Customer batch, Source to target"]);
    });

    it("names the flows that lose a step", async () => {
      await iface("Customer sync", "Old CRM", "ERP");
      await iface("Old archive", "Old CRM", "Archive");
      await step("Onboarding", "Send the customer", "Customer sync", { dataObjectId: id.Customer });
      await initiative("New CRM", ["Old CRM", "CRM"]);
      const [text, caution] = ['"Customer sync" (Old CRM → ERP) is removed. "Onboarding" loses a step', 'Let the step of "Onboarding" go over another interface first, or tick this if it is no longer needed'];
      assert.deepEqual(await removal("New CRM", "Customer sync"), [text, caution]);
      assert.deepEqual(await removal("New CRM", "Old archive"), ['"Old archive" (Old CRM → Archive) is removed', undefined]);

      // Which of two takes over is for a person to say, unless only one carries what the step is about.
      for (const name of ["Accounts", "Contracts"]) await iface(name, "CRM", "ERP", { architectureState: "To-Be" });
      assert.deepEqual(await removal("New CRM", "Customer sync"), [text, caution]);
      await carries("Contracts", "Contract");
      await step("Onboarding", "Send the contract", "Customer sync", { dataObjectId: id.Contract });
      assert.deepEqual(await removal("New CRM", "Customer sync"), ['"Customer sync" (Old CRM → ERP) is removed. "Onboarding" goes over "Contracts" (CRM → ERP) instead. "Onboarding" loses a step', caution]);
      await step("Onboarding", "Send it again", "Customer sync");
      await step("Billing run", "Send the customer", "Customer sync");
      assert.deepEqual(await removal("New CRM", "Customer sync"), [
        '"Customer sync" (Old CRM → ERP) is removed. "Onboarding" goes over "Contracts" (CRM → ERP) instead. "Billing run" and "Onboarding" lose 3 steps',
        'Let the steps of "Billing run" and "Onboarding" go over another interface first, or tick this if they are no longer needed',
      ]);
      await complete("New CRM");
      assert.deepEqual(await steps(), ["Send the contract: Contracts, Source to target"]);
    });

    it("says it without a caution when the application goes for good", async () => {
      await iface("Customer sync", "Old CRM", "ERP");
      for (const name of ["Send the customer", "Send it again"]) await step("Onboarding", name, "Customer sync");
      await initiative("Switch off", ["Old CRM", null]);
      assert.deepEqual(await removal("Switch off", "Customer sync"), ['"Customer sync" (Old CRM → ERP) is removed. "Onboarding" loses 2 steps', undefined]);
    });

    it("moves them to the planned interface when only the broker in between is replaced", async () => {
      await apps("Old Broker", "Broker: To-Be");
      await iface("Orders", "ERP", "Archive", { viaApplicationId: id["Old Broker"], architectureState: "As-Is" });
      await iface("Order events", "ERP", "Archive", { viaApplicationId: id.Broker, architectureState: "To-Be" });
      await step("Billing run", "Archive the order", "Orders");
      await initiative("Broker change", ["Old Broker", "Broker"]);
      await complete("Broker change");
      assert.deepEqual(await steps(), ["Archive the order: Order events, Source to target"]);
    });

    it("lets a step inside the old application happen in the new one", async () => {
      await apps("Second CRM: To-Be");
      const inside = (flow: string, name: string, place: string, row: Record<string, unknown> = {}) => step(flow, name, place, { applicationId: id[place], ...row });
      await inside("Onboarding", "Check the credit", "Old CRM");
      await inside("Onboarding", "Welcome", "Old CRM");
      await inside("Onboarding", "Welcome", "CRM");
      await inside("Billing run", "Close the month", "ERP");
      await initiative("Switch off", ["Old CRM", null]);
      assert.deepEqual(await texts("Switch off", "Flows"), [], "without a replacement there is nothing to suggest");
      await initiative("New CRM", ["Old CRM", "CRM"], ["Old CRM", "Second CRM"]);
      assert.deepEqual(await texts("New CRM", "Flows"), ['"Check the credit" of "Onboarding" happens in CRM instead of Old CRM', '"Welcome" of "Onboarding" no longer happens in Old CRM, only in CRM']);
      const doubt = "Old CRM is also being changed by Switch off";
      assert.deepEqual((await plan("New CRM", "Flows")).map((s) => s.caution), [`${doubt}. The initiative also names Second CRM`, doubt], "somebody has chosen CRM for the second one already");
      await complete("New CRM");
      assert.deepEqual(await steps(), ["Check the credit: CRM", "Close the month: ERP", "Welcome: CRM"].map((text) => `${text}, Source to target`));
    });
  });
});
