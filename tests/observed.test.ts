import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callsIn } from "../src/lib/connections/calls";
import type { ConnectionFlow } from "../src/lib/db/schema";
import { compareFlows } from "../src/lib/observed";

type Args = Parameters<typeof compareFlows>;
type Interface = Args[0]["interfaces"][number];
type Item = Args[1][number];

const NOW = new Date("2026-12-31T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

const iface = (id: string, sourceApplicationId: string, targetApplicationId: string, more: Partial<Interface> = {}): Interface => ({
  id, sourceApplicationId, targetApplicationId, viaApplicationId: null, integrationPattern: "Synchronous API", direction: "Unidirectional", architectureState: "Both", ...more,
});
/** A linked item is called like its record, e.g. "shop" of the kind telemetry → application "shop". */
const item = (id: string, kind: Item["kind"], recordId: string | null, more: Partial<Item> = {}): Item => ({
  id, connectionId: "c", kind, name: id, decision: recordId ? "linked" : "new", recordId, recordCollection: null, missingSince: null, ...more,
});
const flow = (fromItemId: string, toItemId: string, more: Partial<ConnectionFlow> = {}): ConnectionFlow => ({
  id: `${fromItemId}>${toItemId}`, connectionId: "c", fromItemId, toItemId, evidence: "traces", protocol: null, detail: null, calls: 10, ignored: false, firstSeenAt: daysAgo(60), lastSeenAt: NOW, ...more,
});

/** Services and addresses of the applications shop, billing, broker and erp. */
const ITEMS = [
  ...["shop", "billing", "broker", "erp"].flatMap((app) => [item(`${app}-web`, "telemetry", app), item(`${app}.example.com`, "host", app)]),
  item("db.example.com", "host", "ledger", { recordCollection: "asset" }),
  item("unknown.example.com", "host", null),
];
const compare = (interfaces: Interface[], flows: ConnectionFlow[], more: { items?: Item[]; links?: Args[0]["applicationAssets"] } = {}) =>
  compareFlows({ interfaces, applicationAssets: more.links ?? [] }, more.items ?? ITEMS, flows, NOW);
const statusOf = (interfaces: Interface[], flows: ConnectionFlow[], more = {}) => {
  const { status, calls } = compare(interfaces, flows, more).interfaces.get(interfaces[0].id)!;
  return calls === null ? status : `${status} ${calls}`;
};
const pairs = (flows: { from: { name: string }; to: { name: string } }[]) => flows.map(({ from, to }) => `${from.name} ${to.name}`);

describe("documented and observed calls", () => {
  it("says for each interface whether it was seen, is configured, was not seen or cannot be checked", () => {
    const shopToBilling = [iface("i", "shop", "billing")];
    assert.equal(statusOf(shopToBilling, [flow("shop-web", "billing.example.com")]), "seen 10");
    assert.equal(statusOf(shopToBilling, [flow("shop-web", "billing.example.com", { evidence: "configuration", calls: null })]), "configured");
    assert.equal(statusOf(shopToBilling, [flow("shop-web", "broker.example.com")]), "not seen", "the caller sends traces");
    const billingOnly = ITEMS.filter((entry) => entry.id !== "shop-web");
    assert.equal(statusOf(shopToBilling, [flow("billing-web", "shop.example.com")], { items: billingOnly }), "not checked", "nobody listens to the caller");
    assert.equal(statusOf([iface("i", "shop", "billing", { architectureState: "To-Be" })], []), "not checked", "it need not exist yet");
    const gone = ITEMS.map((entry) => (entry.id === "shop-web" ? { ...entry, missingSince: daysAgo(3) } : entry));
    assert.equal(statusOf(shopToBilling, [], { items: gone }), "not checked", "a service that sends nothing any more proves nothing");
  });

  it("names the addresses the caller calls and nobody has decided about", () => {
    const undecided = (interfaces: Interface[], flows: ConnectionFlow[], items = ITEMS) => compare(interfaces, flows, { items }).interfaces.get("i")!.undecided;
    const shopToBilling = [iface("i", "shop", "billing")];
    const calls = [flow("shop-web", "unknown.example.com"), flow("shop-web", "unknown.example.com", { id: "set", evidence: "configuration" })];
    assert.deepEqual(undecided(shopToBilling, calls), ["unknown.example.com"]);
    assert.deepEqual(undecided([iface("i", "billing", "shop")], calls), [], "somebody else calls it");
    assert.deepEqual(undecided(shopToBilling, [flow("shop-web", "unknown.example.com", { lastSeenAt: daysAgo(31) })]), [], "too long ago");
    assert.deepEqual(undecided(shopToBilling, calls, ITEMS.map((entry) => (entry.id === "unknown.example.com" ? { ...entry, decision: "ignored" } : entry))), [], "somebody has decided");
  });

  it("counts a call as seen for 30 days, and keeps the date of the last one", () => {
    const at = (days: number, more: Partial<ConnectionFlow> = {}) => flow("shop-web", "billing.example.com", { lastSeenAt: daysAgo(days), ...more });
    const interfaces = [iface("i", "shop", "billing")];
    assert.equal(statusOf(interfaces, [at(29)]), "seen 10");
    assert.equal(statusOf(interfaces, [at(31)]), "not seen");
    assert.deepEqual(compare(interfaces, [at(31)]).interfaces.get("i")!.lastSeenAt, daysAgo(31));
    // An address was read today, but that is no call.
    const { status, lastSeenAt, flows } = compare(interfaces, [at(12), at(0, { id: "set", evidence: "configuration", calls: null })]).interfaces.get("i")!;
    assert.deepEqual([status, lastSeenAt, flows.length], ["seen", daysAgo(12), 2]);
    assert.equal(compare(interfaces, [at(0, { evidence: "configuration", calls: null })]).interfaces.get("i")!.lastSeenAt, null);
  });

  it("adds up the calls of all services and addresses of an application", () => {
    const items = [...ITEMS, item("shop-worker", "telemetry", "shop"), item("billing-old.example.com", "host", "billing")];
    const flows = [flow("shop-web", "billing.example.com"), flow("shop-worker", "billing.example.com", { calls: 5 }), flow("shop-worker", "billing-old.example.com", { calls: 1 })];
    assert.equal(statusOf([iface("i", "shop", "billing")], flows, { items }), "seen 16");
  });

  it("knows who calls: the reader of a database, either side for files, both for a bidirectional interface", () => {
    const there = flow("shop-web", "billing.example.com");
    const back = flow("billing-web", "shop.example.com", { calls: 3 });
    const status = (more: Partial<Interface>, flows: ConnectionFlow[]) => statusOf([iface("i", "shop", "billing", more)], flows);
    assert.deepEqual([status({}, [there]), status({}, [back])], ["seen 10", "not seen"]);
    assert.deepEqual([status({ integrationPattern: "Database Integration" }, [there]), status({ integrationPattern: "Database Integration" }, [back])], ["not seen", "seen 3"]);
    for (const integrationPattern of ["File Transfer", "ETL / Batch"] as const) assert.deepEqual([status({ integrationPattern }, [there]), status({ integrationPattern }, [back])], ["seen 10", "seen 3"]);
    assert.equal(status({ direction: "Bidirectional" }, [there, back]), "seen 13");
    assert.deepEqual(pairs(compare([iface("i", "shop", "billing")], [there, back]).undocumented), ["billing-web shop.example.com"]);
    assert.deepEqual(compare([iface("i", "shop", "billing", { direction: "Bidirectional" })], [there, back]).undocumented, []);
  });

  it("looks at both sides of a broker or gateway, and counts no call twice", () => {
    const via = (more: Partial<Interface> = {}) => [iface("i", "shop", "billing", { viaApplicationId: "broker", ...more })];
    const sent = flow("shop-web", "broker.example.com");
    const delivered = flow("broker-web", "billing.example.com", { calls: 8 });
    const fetched = flow("billing-web", "broker.example.com", { calls: 7 });
    assert.deepEqual([statusOf(via(), [sent]), statusOf(via(), [delivered]), statusOf(via(), [sent, delivered])], ["seen 10", "seen 8", "seen 10"]);
    for (const integrationPattern of ["File Transfer", "Asynchronous Messaging"] as const) assert.equal(statusOf(via({ integrationPattern }), [sent, delivered, fetched]), "seen 10", integrationPattern);
    assert.equal(compare(via({ integrationPattern: "Event Streaming", direction: "Bidirectional" }), [sent, delivered, fetched]).interfaces.get("i")!.flows.length, 3, "each finding once");
    assert.deepEqual(compare(via({ integrationPattern: "Event Streaming" }), [sent, delivered, fetched]).undocumented, []);
    assert.deepEqual(pairs(compare(via(), [sent, delivered, fetched]).undocumented), ["billing-web broker.example.com"], "who is called through a gateway does not call it");
    assert.deepEqual(pairs(compare(via(), [flow("shop-web", "billing.example.com")]).undocumented), ["shop-web billing.example.com"], "past the broker");
  });

  it("does not take the calls of an interface of today for those of a planned one", () => {
    const soap = iface("soap", "shop", "billing", { architectureState: "As-Is" });
    const rest = iface("i", "shop", "billing", { architectureState: "To-Be" });
    const calls = [flow("shop-web", "billing.example.com"), flow("shop-web", "billing.example.com", { id: "set", evidence: "configuration", calls: null })];
    const found = compare([rest, soap], calls);
    assert.deepEqual([found.interfaces.get("soap")!.status, found.interfaces.get("i")!.status], ["seen", "not checked"]);
    assert.deepEqual([found.interfaces.get("i")!.flows, found.interfaces.get("i")!.lastSeenAt], [[], null], "nothing of it belongs to the planned one");
    assert.equal(statusOf([rest], calls), "seen 10", "no other interface explains the calls, so it runs already");

    // The new receiver stands behind a broker that is in use.
    const planned = [iface("i", "shop", "erp", { viaApplicationId: "broker", architectureState: "To-Be" }), iface("today", "shop", "billing", { viaApplicationId: "broker" })];
    const inUse = [flow("shop-web", "broker.example.com"), flow("broker-web", "billing.example.com")];
    assert.equal(statusOf(planned, inUse), "not checked");
    assert.equal(statusOf(planned, [...inUse, flow("broker-web", "erp.example.com", { calls: 2 })]), "seen 2");
  });

  it("does not take a call to a shared broker for one of every interface through it", () => {
    for (const integrationPattern of ["Synchronous API", "Event Streaming"] as const) {
      const via = (id: string, source: string, target: string) => iface(id, source, target, { viaApplicationId: "broker", integrationPattern });
      const toErp = via("i", "shop", "erp");
      const toBilling = via("billing", "shop", "billing");
      const flows = [flow("shop-web", "broker.example.com", { calls: 12 }), flow("broker-web", "billing.example.com")];
      const found = compare([toErp, toBilling], flows).interfaces;
      assert.deepEqual([found.get("i")!.status, found.get("i")!.lastSeenAt, found.get("i")!.flows.length], ["not seen", null, 1], integrationPattern);
      assert.deepEqual([found.get("billing")!.status, found.get("billing")!.calls], ["seen", 10], "the leg of its own tells the number");
      assert.equal(statusOf([via("i", "erp", "billing"), toBilling], flows), "not seen", "ERP sends nothing");
      assert.equal(statusOf([toErp, toBilling], [...flows, flow("broker-web", "erp.example.com", { calls: 3 })]), "seen 3");
      assert.deepEqual(compare([toErp, toBilling], [...flows, flow("broker-web", "erp.example.com", { lastSeenAt: daysAgo(40) })]).interfaces.get("i")!.lastSeenAt, daysAgo(40), "the last call of its own, not of the broker");

      // Two interfaces between the same applications cannot be told apart.
      const twice = [via("i", "shop", "billing"), toBilling, via("erp", "shop", "erp")];
      assert.equal(statusOf(twice, flows), "seen 10");
      assert.equal(statusOf(twice, [flows[0]]), "not seen", "nothing arrives");
      // Nobody listens to the broker, so what is missing there proves nothing.
      assert.equal(statusOf([toErp, toBilling], flows, { items: ITEMS.filter((entry) => entry.id !== "broker-web") }), "seen 12");
    }
  });

  it("finds the calls to a database that is recorded as an IT asset", () => {
    const reads = [iface("i", "shop", "billing", { integrationPattern: "Database Integration" })];
    const calls = [flow("billing-web", "db.example.com")];
    const ofShop = { applicationId: "shop", assetId: "ledger", role: "Database" };
    const found = compare(reads, calls, { links: [ofShop] });
    assert.deepEqual([found.interfaces.get("i")!.status, pairs(found.undocumented)], ["seen", []]);
    // Two readers of one database: each is documented by its own interface.
    assert.deepEqual(statusOf([iface("i", "shop", "erp", { integrationPattern: "Database Integration" }), ...reads.map((r) => ({ ...r, id: "other" }))], [flow("erp-web", "db.example.com")], { links: [ofShop] }), "seen 10");
    assert.equal(statusOf(reads, calls, { links: [{ ...ofShop, role: null }] }), "not seen", "Shop runs there, but keeps no data there as far as anybody knows");
    assert.equal(statusOf(reads, calls, { links: [ofShop, { ...ofShop, applicationId: "billing" }] }), "not seen", "Billing keeps data of its own there");
    assert.equal(statusOf([iface("i", "shop", "billing")], calls, { links: [ofShop] }), "not seen", "only for this pattern");
    // The same database for Prod and for Staging: two links, but each call happened once.
    const twice = compare(reads, calls, { links: [ofShop, ofShop] }).interfaces.get("i")!;
    assert.deepEqual([twice.calls, twice.flows.length], [10, 1]);
  });

  it("does not add up numbers of different days", () => {
    const items = [...ITEMS, item("shop-worker", "telemetry", "shop")];
    const flows = [flow("shop-web", "billing.example.com"), flow("shop-worker", "billing.example.com", { calls: 5000, lastSeenAt: daysAgo(25) })];
    assert.equal(statusOf([iface("i", "shop", "billing")], flows, { items }), "seen 10");
    const [call] = callsIn(compare([], flows, { items }).undocumented, (id) => id);
    assert.deepEqual([call.calls, call.lastSeenAt, call.found.length], [10, NOW, 2]);
    assert.equal(callsIn(compare([], [flow("shop-web", "billing.example.com", { evidence: "configuration", calls: null })]).undocumented, (id) => id)[0].calls, null, "an address is no call");
    // Yesterday's read has taken longer than today's, so there are less than 24 hours between what they have stored.
    const yesterday = flow("shop-worker", "billing.example.com", { calls: 5000, lastSeenAt: new Date(NOW.getTime() - 86_400_000 + 8000) });
    assert.equal(statusOf([iface("i", "shop", "billing")], [flows[0], yesterday], { items }), "seen 10");
    assert.equal(statusOf([iface("i", "shop", "billing")], [flows[0], { ...yesterday, connectionId: "other" }], { items }), "seen 5010", "another connection is read at another time");
  });

  it("lists what nobody has documented, only between known and different records", () => {
    const flows = [
      flow("shop-web", "billing.example.com"),
      flow("shop-web", "shop.example.com"), // itself
      flow("shop-web", "db.example.com"),
      flow("shop-web", "unknown.example.com"),
      flow("stranger", "billing.example.com"),
    ];
    const items = [...ITEMS, item("stranger", "telemetry", null)];
    const found = compare([], flows, { items });
    assert.deepEqual([pairs(found.undocumented), pairs(found.unknown)], [["shop-web billing.example.com", "shop-web db.example.com"], ["shop-web unknown.example.com"]]);
    assert.deepEqual(found.undocumented[1].to.record, { collection: "asset", id: "ledger" });
    const documented = compare([iface("i", "shop", "billing")], flows, { items, links: [{ applicationId: "shop", assetId: "ledger", role: null }] });
    assert.deepEqual(documented.undocumented, [], "a link to the IT asset documents the call");
    const settled = items.map((entry) => (entry.id === "unknown.example.com" ? { ...entry, decision: "ignored" as const } : entry));
    assert.deepEqual(compare([], flows, { items: settled }).unknown, []);
  });

  it("forgets undocumented calls that were last seen more than 30 days ago", () => {
    const old = { lastSeenAt: daysAgo(31) };
    const found = compare([], [flow("shop-web", "billing.example.com", old), flow("shop-web", "unknown.example.com", old), flow("billing-web", "shop.example.com", { ...old, evidence: "configuration" })]);
    assert.deepEqual([pairs(found.undocumented), pairs(found.unknown)], [["billing-web shop.example.com"], []], "what is configured is there until it is removed");
  });

  it("compares very many calls without delay, also when nobody has said what their ends are", () => {
    const items = [...ITEMS, ...Array.from({ length: 200 }, (_, i) => [item(`job-${i}`, "telemetry", null), item(`h${i}.example.com`, "host", null)]).flat()];
    const flows = Array.from({ length: 40_000 }, (_, i) => flow(`job-${i % 200}`, `h${Math.floor(i / 200)}.example.com`));
    const started = performance.now();
    compare([], [...flows, flow("shop-web", "billing.example.com")], { items });
    assert.ok(performance.now() - started < 1500);
  });

  it("applies a decision to ignore to everything between the two records, but not to the way back", () => {
    const flows = [
      flow("shop-web", "billing.example.com", { ignored: true, lastSeenAt: daysAgo(50) }),
      flow("shop-app", "billing-api", { connectionId: "other", evidence: "configuration" }),
      flow("billing-web", "shop.example.com"),
    ];
    const items = [...ITEMS, item("shop-app", "application", "shop", { connectionId: "other" }), item("billing-api", "application", "billing", { connectionId: "other" })];
    const found = compare([], flows, { items });
    assert.deepEqual([pairs(found.undocumented), pairs(found.ignored)], [["billing-web shop.example.com"], ["shop-app billing-api"]]);
    assert.deepEqual(compare([iface("i", "shop", "billing")], flows, { items }).ignored, [], "it is documented by now");
  });
});
