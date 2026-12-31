import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { draftsOf, isChange, linkable, newDraft, rebased, toDecisions, type Draft, type Drafts, type Records } from "../src/lib/connections/drafts";
import type { ItemView } from "../src/lib/connections/store";

const item = (id: string, more: Partial<ItemView> = {}): ItemView => ({
  id, kind: "application", externalId: id, name: id, url: null, facts: {}, technologies: [], operatingSystem: null, unresolved: [], decision: "new", record: null, suggestion: null, missingSince: null, ...more,
});
const shop = { collection: "application" as const, id: "app-1", name: "Shop" };
const records: Records = { application: [{ id: "app-1", name: "Shop" }, { id: "app-2", name: "shop" }, { id: "app-3", name: "CRM" }], asset: [{ id: "asset-1", name: "Shop" }] };
const draft = (choice: Draft["choice"], more: Partial<Draft> = {}): Draft => ({ choice, record: "", name: "", businessDomain: "", ...more });
const undecided = { decision: "new" as const, recordId: undefined };
const decide = (items: ItemView[], drafts: Drafts) => toDecisions(items, drafts, records);

describe("drafts of decisions", () => {
  it("start with what is known about the item", () => {
    assert.equal(newDraft(item("a", { suggestion: shop }), "link").record, "Shop");
    assert.equal(newDraft(item("a", { decision: "linked", record: shop }), "link").record, "Shop");
    const uuid = "k900sw0c4okg8wgcs0s4w8oo";
    assert.equal(newDraft(item(uuid, { name: `acme/shop:main-${uuid}` }), "create").name, "shop");
    assert.equal(newDraft(item("acme/shop#web", { kind: "repository", name: "shop/web" }), "create", "Sales").name, "shop/web");
  });

  it("count only when they differ from what is stored", () => {
    const linked = item("a", { decision: "linked", record: shop });
    assert.ok(!isChange(linked, undefined));
    assert.ok(!isChange(linked, draft("link", { record: "Shop " })));
    assert.ok(isChange(linked, draft("link", { record: "CRM" })) && isChange(linked, draft("ignore")) && isChange(linked, draft("create")));
    assert.ok(!isChange(item("a", { decision: "ignored" }), draft("ignore")) && isChange(item("a"), draft("ignore")));
  });

  it("find records by name, first in the same spelling", () => {
    const items = [item("a"), item("b"), item("c", { kind: "server" }), item("d"), item("e")];
    const { decisions, issues } = decide(items, { a: draft("link", { record: "shop" }), b: draft("link", { record: " crm" }), c: draft("link", { record: "Shop" }), d: draft("ignore") });
    assert.deepEqual(issues, {});
    assert.deepEqual(decisions, [
      { itemId: "a", decision: "linked", recordId: "app-2", previous: undecided },
      { itemId: "b", decision: "linked", recordId: "app-3", previous: undecided },
      { itemId: "c", decision: "linked", recordId: "asset-1", previous: undecided },
      { itemId: "d", decision: "ignored", previous: undecided },
    ]);
  });

  it("link an address to an application or an IT asset, and tell the two apart when they have one name", () => {
    assert.deepEqual(linkable("host", records).map((r) => r.name), ["Shop", "shop", "CRM", "Shop (IT asset)"]);
    const host = (id: string, more: Partial<ItemView> = {}) => item(id, { kind: "host", ...more });
    const items = [host("a"), host("b"), host("c", { suggestion: { collection: "asset", id: "asset-1", name: "Shop" } })];
    const { decisions } = decide(items, { a: draft("link", { record: "Shop" }), b: draft("link", { record: "shop (it asset)" }), c: newDraft(items[2], "link") });
    assert.deepEqual(decisions.map((d) => d.recordId), ["app-1", "asset-1", "asset-1"], "what was suggested is what is saved");
    assert.deepEqual(["api.pay.example", "10.0.0.5:80", "shop-db"].map((name) => newDraft(host(name), "create").name), ["Pay", "10.0.0.5:80", "shop-db"]);
  });

  it("let several items share an application that does not exist yet", () => {
    const drafts = { a: draft("link", { record: "billing" }), b: draft("create", { name: "Billing ", businessDomain: "Finance" }), c: draft("link", { record: "Billing" }) };
    const { decisions, issues } = decide([item("a"), item("b"), item("c", { kind: "server" })], drafts);
    const create = { name: "Billing", businessDomain: "Finance" };
    assert.deepEqual(decisions.slice(0, 2), ["a", "b"].map((itemId) => ({ itemId, decision: "linked", create, previous: undecided })));
    assert.deepEqual(Object.keys(issues), ["c"], "an application is no home for a server");
  });

  it("say what they are based on, so that nobody overwrites a decision without knowing", () => {
    const { decisions } = decide([item("a", { decision: "linked", record: shop }), item("b", { decision: "ignored" })], { a: draft("ignore"), b: draft("link", { record: "CRM" }) });
    assert.deepEqual(decisions.map((d) => d.previous), [{ decision: "linked", recordId: "app-1" }, { decision: "ignored", recordId: undefined }]);

    // The page may load newer data while there are drafts.
    const drafts = { a: newDraft(item("a"), "ignore"), b: newDraft(item("b"), "ignore") };
    const now = ["a", "b"].map((id) => item(id, { decision: "linked", record: shop }));
    const previous = (all: Drafts) => decide(now, JSON.parse(JSON.stringify(all)) as Drafts).decisions.map((d) => d.previous?.decision);
    assert.deepEqual(previous(drafts), ["new", "new"], "what was on the screen when they were begun");
    assert.deepEqual(previous(rebased(drafts, ["b"])), ["new", "linked"], "until the author knows of the change");
  });

  it("are left out when their item is gone", () => {
    const drafts = { a: draft("ignore"), gone: draft("create", { name: "Old", businessDomain: "Sales" }) };
    assert.deepEqual(draftsOf([item("a"), item("b")], drafts), { a: drafts.a });
  });

  it("say what is missing, and bring the answer of the server to the right item", () => {
    const drafts = { a: draft("link"), b: draft("create"), c: draft("create", { name: "web-1" }) };
    const { issues, issuesOf } = decide([item("x"), item("a"), item("b"), item("c", { kind: "server" })], drafts);
    assert.deepEqual(issues, { a: { record: "Choose one from the list" }, b: { name: "Required", businessDomain: "Required" } });
    assert.deepEqual(issuesOf({ "0.recordId": "Gone", "1.create.name": "Taken", "2.itemId": "Unknown", other: "?" }), { a: { record: "Gone" }, b: { name: "Taken" }, c: { _: "Unknown" } });
  });
});
