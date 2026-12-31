import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { createRecord, deleteRecord, listRecords, updateRecord } = await import("../src/lib/api/records");
const { SYSTEM } = await import("../src/lib/auth/principal");
const { listHistory, parseHistoryQuery } = await import("../src/lib/audit");
const { POST } = await import("../src/app/api/data-objects/link/route");
const { POST: createLink } = await import("../src/app/api/interface-data-objects/route");

const post = (path: string, body: unknown) => new NextRequest(`http://localhost/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const link = async (body: unknown) => {
  const res = await POST(post("data-objects/link", body));
  return { status: res.status, json: await res.json() };
};
const objects = async () => (await listRecords(await getDb(), "dataObject")) as { id: string; name: string; classification: string; personalData: boolean }[];
const links = async () => (await listRecords(await getDb(), "interfaceDataObject")) as { interfaceId: string; dataObjectId: string; direction: string; notes: string | null }[];

describe("creating data objects with their links", () => {
  const id: Record<string, string> = {};
  before(async () => {
    const db = await getDb();
    for (const name of ["Shop", "ERP"]) id[name] = String((await createRecord(db, "application", { name, businessDomain: "Sales" }, SYSTEM)).id);
    for (const name of ["Orders", "Prices"]) id[name] = String((await createRecord(db, "interface", { name, sourceApplicationId: id.Shop, targetApplicationId: id.ERP }, SYSTEM)).id);
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  it("is one step with one entry in the history", async () => {
    const { status, json } = await link({
      dataObjects: [
        { name: " Order ", classification: "Confidential", personalData: true, interfaces: [{ id: id.Orders }] },
        { name: "Price", interfaces: [{ id: id.Prices, direction: "Target to source", notes: "net" }, { id: id.Orders }] },
      ],
    });
    assert.deepEqual([status, json], [200, { created: 2, linked: 3 }]);
    assert.deepEqual((await objects()).map((o) => [o.name, o.classification, o.personalData]), [["Order", "Confidential", true], ["Price", "Internal", false]]);
    const price = (await objects())[1].id;
    const linkTo = async (interfaceId: string) => (await links()).filter((l) => l.dataObjectId === price && l.interfaceId === interfaceId).map((l) => [l.direction, l.notes]);
    assert.deepEqual([await linkTo(id.Prices), await linkTo(id.Orders)], [[["Target to source", "net"]], [["Source to target", null]]]);

    const { entries } = await listHistory(await getDb(), parseHistoryQuery([["limit", "5"]]));
    assert.equal(new Set(entries.map((e) => e.changeId)).size, 1);
    assert.deepEqual(entries.map((e) => `${e.action} ${e.collection}`).sort(), ["create data-objects", "create data-objects", "create interface-data-objects", "create interface-data-objects", "create interface-data-objects"]);
  });

  it("only adds what is missing and never changes an object that exists", async () => {
    const [order] = await objects();
    await updateRecord(await getDb(), "dataObject", order.id, { classification: "Restricted" }, SYSTEM);
    // The list on the screen was older: it still thinks that nobody has created this one.
    const { json } = await link({ dataObjects: [{ name: "ORDER", classification: "Public", personalData: false, interfaces: [{ id: id.Orders, direction: "Both ways" }, { id: id.Prices }, { id: id.Prices }] }] });
    assert.deepEqual(json, { created: 0, linked: 1 });
    const [after, ...others] = await objects();
    assert.deepEqual([after.name, after.classification, after.personalData, others.length], ["Order", "Restricted", true, 1]);
    assert.equal((await links()).find((l) => l.dataObjectId === order.id && l.interfaceId === id.Orders)!.direction, "Source to target", "the link that was there stays as it is");
  });

  it("finds the object that is written exactly like the name, before one in another letter case", async () => {
    const db = await getDb();
    for (const names of [["Tax", "TAX"], ["VAT", "Vat"]]) {
      const ids: string[] = [];
      for (const name of names) ids.push(String((await createRecord(db, "dataObject", { name }, SYSTEM)).id));
      for (const [index, name] of names.entries()) {
        assert.deepEqual((await link({ dataObjects: [{ name, interfaces: [{ id: id.Prices }] }] })).json, { created: 0, linked: 1 }, name);
        assert.deepEqual((await links()).filter((l) => ids.includes(l.dataObjectId)).map((l) => l.dataObjectId).sort(), ids.slice(0, index + 1).sort(), name);
      }
      for (const dataObjectId of ids) await deleteRecord(db, "dataObject", dataObjectId, SYSTEM);
    }
  });

  it("says in words that an interface carries a data object already", async () => {
    const [{ interfaceId, dataObjectId }] = await links();
    const again = await createLink(post("interface-data-objects", { interfaceId, dataObjectId }));
    assert.equal(again.status, 409);
    assert.match((await again.json()).error, /^This interface already carries this data object\. Change that entry/);
  });

  it("creates nothing when a part of it is wrong", async () => {
    const before = [(await objects()).length, (await links()).length];
    const unknown = "11111111-2222-4333-8444-555555555555";
    const fine = { name: "Stock", interfaces: [{ id: id.Orders }] };
    for (const [body, status] of [
      [{ dataObjects: [fine, { name: "Supplier", interfaces: [{ id: unknown }] }] }, 422],
      [{ dataObjects: [fine, { name: " ", interfaces: [{ id: id.Orders }] }] }, 422],
      [{ dataObjects: [fine, { name: "Supplier", classification: "Top secret", interfaces: [{ id: id.Orders }] }] }, 422],
      [{ dataObjects: [fine, { name: "Supplier", interfaces: [] }] }, 422],
      [{ dataObjects: [] }, 422],
      [{}, 422],
    ] as const) assert.equal((await link(body)).status, status, JSON.stringify(body));
    assert.deepEqual([(await objects()).length, (await links()).length], before);
  });
});
