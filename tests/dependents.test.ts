import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { findDependents } from "../src/lib/api/dependents";
import { REFERENCES, RESOURCES, type Reference, type ResourceKey } from "../src/lib/api/resources";
import { isInHistory } from "../src/lib/history-labels";

type Rows = Partial<Record<ResourceKey, Record<string, unknown>[]>>;
const cascade = (field: string, target: ResourceKey): Reference => ({ field, label: field, target, onDelete: "cascade" });
const unlink = (field: string, target: ResourceKey): Reference => ({ ...cascade(field, target), onDelete: "set null" });

/** The dependents of a record as readable lines; ids serve as names. */
async function dependents(rows: Rows, key: ResourceKey, id: string) {
  const { deleted, unlinked } = await findDependents(key, id, (child, references) =>
    (rows[child] ?? []).filter((row) => references.some(({ field, ids }) => ids.has(String(row[field])))),
  );
  return { deleted: deleted.map(({ row }) => row.id), unlinked: unlinked.map(({ row, fields }) => `${row.id}: ${fields.join(", ")}`) };
}

describe("dependents of a record", () => {
  it("reaches the data object links of an application through its interfaces, each once", async () => {
    const rows: Rows = {
      interface: [
        { id: "orders", sourceApplicationId: "shop", targetApplicationId: "billing" },
        { id: "invoices", sourceApplicationId: "billing", targetApplicationId: "shop", viaApplicationId: null },
        { id: "stock", sourceApplicationId: "billing", targetApplicationId: "warehouse", viaApplicationId: "shop" },
      ],
      dataObject: [{ id: "order", leadingApplicationId: "shop" }, { id: "article", leadingApplicationId: "billing" }],
      interfaceDataObject: [
        { id: "orders-order", interfaceId: "orders", dataObjectId: "order" },
        { id: "orders-article", interfaceId: "orders", dataObjectId: "article" },
        { id: "stock-article", interfaceId: "stock", dataObjectId: "article" },
      ],
      applicationAsset: [{ id: "billing-srv", applicationId: "billing", assetId: "srv", entryApplicationId: "shop" }],
    };
    assert.deepEqual(await dependents(rows, "application", "shop"), {
      deleted: ["orders", "invoices", "orders-order", "orders-article"],
      unlinked: ["stock: viaApplicationId", "billing-srv: entryApplicationId", "order: leadingApplicationId"],
    });
    assert.deepEqual(await dependents(rows, "dataObject", "article"), { deleted: ["orders-article", "stock-article"], unlinked: [] });
    assert.deepEqual(await dependents(rows, "interface", "stock"), { deleted: ["stock-article"], unlinked: [] });
    assert.deepEqual(await dependents(rows, "application", "unknown"), { deleted: [], unlinked: [] });
  });

  it("comes to an end when capabilities are above each other", async () => {
    const rows: Rows = { capability: [{ id: "a", parentId: "b" }, { id: "b", parentId: "a" }, { id: "self", parentId: "self" }] };
    assert.deepEqual(await dependents(rows, "capability", "a"), { deleted: [], unlinked: ["b: parentId"] });
    assert.deepEqual(await dependents(rows, "capability", "self"), { deleted: [], unlinked: [] });
  });

  // The collections do not nest any deeper yet. When they do, nobody should have to think of this.
  describe("with more levels than there are today", () => {
    const original = { ...REFERENCES };
    beforeEach(() => {
      REFERENCES.capability = [cascade("parentId", "capability")];
      REFERENCES.asset = [unlink("operatingSystemId", "technology"), cascade("ownerApplicationId", "application")];
      REFERENCES.application = [cascade("platformId", "technology")];
      REFERENCES.dataObject = [unlink("leadingApplicationId", "application"), unlink("storeId", "asset")];
    });
    afterEach(() => void Object.assign(REFERENCES, { application: undefined }, original));

    const rows: Rows = {
      application: [{ id: "shop", platformId: "java" }],
      asset: [{ id: "srv", operatingSystemId: "java", ownerApplicationId: "shop" }, { id: "other", operatingSystemId: "java", ownerApplicationId: null }],
      applicationTechnology: [{ id: "shop-java", applicationId: "shop", technologyId: "java" }],
      applicationAsset: [{ id: "shop-srv", applicationId: "shop", assetId: "srv" }],
      dataObject: [{ id: "order", leadingApplicationId: "shop", storeId: "srv" }],
      capability: [{ id: "a", parentId: "c" }, { id: "b", parentId: "a" }, { id: "c", parentId: "b" }],
    };

    it("names a record once that is reached several ways, and after everything it needs", async () => {
      const { deleted } = await dependents(rows, "technology", "java");
      assert.deepEqual([...deleted].sort(), ["shop", "shop-java", "shop-srv", "srv"]);
      for (const [link, ...needs] of [["shop-java", "shop"], ["shop-srv", "shop", "srv"]]) {
        for (const need of needs) assert.ok(deleted.indexOf(need) < deleted.indexOf(link), `${need} comes before ${link}`);
      }
    });

    it("finds links that get lost on deeper levels, but none of what is deleted anyway", async () => {
      const { unlinked } = await dependents(rows, "technology", "java");
      assert.deepEqual(unlinked.sort(), ["order: leadingApplicationId, storeId", "other: operatingSystemId"], "srv loses its platform first and is deleted later");
    });

    it("goes round a circle once", async () => {
      assert.deepEqual(await dependents(rows, "capability", "a"), { deleted: ["b", "c"], unlinked: [] });
    });
  });
});

describe("delete dialog", () => {
  it("promises that a record can be restored exactly where that is true", () => {
    for (const { slug } of Object.values(RESOURCES)) assert.equal(isInHistory(`/api/${slug}/1`), true, slug);
    for (const slug of ["users", "tokens", "webhooks", "connections", "views"]) assert.equal(isInHistory(`/api/${slug}/1`), false, slug);
  });
});
