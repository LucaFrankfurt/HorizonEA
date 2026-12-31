import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";
import type { Principal } from "../src/lib/auth/principal";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
process.env.WEBHOOK_ALLOW_PRIVATE = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { clearDatabase } = await import("../src/lib/db/collections");
const { createRecord, deleteRecord, updateRecord } = await import("../src/lib/api/records");
const { listHistory, parseHistoryQuery, restoreRecord } = await import("../src/lib/audit");
const { withChanges } = await import("../src/lib/changes");
const { deliverDue, pruneDeliveries, RETRY_MINUTES, startWebhookWorker } = await import("../src/lib/webhooks");
const { isPrivateAddress } = await import("../src/lib/address-guard");
const { postEvent } = await import("../src/lib/webhook-request");
const schema = await import("../src/lib/db/schema");
const collection = await import("../src/app/api/webhooks/route");
const item = await import("../src/app/api/webhooks/[id]/route");
const testEvent = await import("../src/app/api/webhooks/[id]/test/route");
const newSecret = await import("../src/app/api/webhooks/[id]/secret/route");
const deliveriesRoute = await import("../src/app/api/webhooks/[id]/deliveries/route");

const ana: Principal = { id: null, name: "Ana", role: "admin", source: "ui" };

describe("webhooks", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  let base: string;
  const received: { path: string; headers: http.IncomingHttpHeaders; body: string; json: Record<string, unknown> }[] = [];
  /** Answer per path; 200 when not set. */
  const answers = new Map<string, (res: http.ServerResponse) => void>();
  const receiver = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url!, headers: req.headers, body, json: JSON.parse(body) });
    const answer = answers.get(req.url!);
    if (answer) answer(res);
    else res.end("ok");
  });

  before(async () => {
    db = await getDb();
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  });
  beforeEach(async () => {
    await clearDatabase(db);
    await db.delete(schema.webhooks);
    received.length = 0;
    answers.clear();
    process.env.WEBHOOK_ALLOW_PRIVATE = "true";
  });
  after(async () => {
    clearInterval(globalThis.__horizonWebhookWorker?.timer);
    receiver.closeAllConnections();
    receiver.close();
    await (await globalThis.__horizonDb)?.close();
  });

  const request = (method: string, body?: unknown) =>
    new Request("http://localhost/api/webhooks", { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const at = (id: string) => ({ params: Promise.resolve({ id }) });
  const add = async (path: string, more: Record<string, unknown> = {}) => {
    const res = await collection.POST(request("POST", { name: path, url: base + path, ...more }));
    assert.equal(res.status, 201);
    return (await res.json()) as { id: string; secret: string };
  };
  const app = (name: string) => createRecord(db, "application", { name, businessDomain: "X" }, ana);
  const deliveries = (webhookId: string) => db.select().from(schema.webhookDeliveries).where(eq(schema.webhookDeliveries.webhookId, webhookId)).orderBy(schema.webhookDeliveries.createdAt);
  const makeDue = () => db.update(schema.webhookDeliveries).set({ nextAttemptAt: sql`now()` }).where(sql`${schema.webhookDeliveries.nextAttemptAt} is not null`);

  it("delivers the entries of the history, signed", async () => {
    const hook = await add("/cmdb");
    const wms = await app("WMS");
    const erp = await app("ERP");
    await createRecord(db, "interface", { name: "Orders", sourceApplicationId: erp.id, targetApplicationId: wms.id }, ana);
    await updateRecord(db, "application", String(wms.id), { owner: "Bo", plannedEolDate: "2030-01-01" }, ana);
    await deleteRecord(db, "application", String(wms.id), ana);
    const [entry] = (await listHistory(db, parseHistoryQuery([["action", "delete"], ["cascaded", "false"]]))).entries;
    await restoreRecord(db, entry.id, ana);
    await deliverDue(db);

    assert.deepEqual(received.map((r) => r.json.text), [
      'Ana added the application "WMS"',
      'Ana added the application "ERP"',
      'Ana added the interface "Orders"',
      'Ana changed the application "WMS": Owner, Planned EOL date',
      'Ana deleted the application "WMS" and 1 linked record',
      'Ana restored the application "WMS" and 1 linked record',
    ], "in the order of the changes");
    const [update, removal] = received.slice(3);
    assert.deepEqual([update.json.event, update.json.by, update.json.source, update.json.total], ["record.changed", "Ana", "ui", 1]);
    assert.deepEqual(update.json.changes, [
      { action: "update", collection: "applications", id: wms.id, name: "WMS", fields: [{ field: "owner", from: null, to: "Bo" }, { field: "plannedEolDate", from: null, to: "2030-01-01" }], cascaded: false },
    ]);
    assert.equal(removal.json.changeId, entry.changeId, "the payload leads to the entries in the history");
    assert.deepEqual((removal.json.changes as { name: string; cascaded: boolean }[]).map((c) => [c.name, c.cascaded]), [["WMS", false], ["Orders", true]]);

    const { headers, body } = update;
    const expected = createHmac("sha256", hook.secret).update(`${headers["x-horizon-timestamp"]}.${body}`).digest("hex");
    assert.equal(headers["x-horizon-signature"], `sha256=${expected}`);
    assert.ok(Math.abs(Date.now() / 1000 - Number(headers["x-horizon-timestamp"])) < 60);
    assert.deepEqual([headers["x-horizon-event"], headers["x-horizon-delivery"], headers["content-type"]], ["record.changed", update.json.id, "application/json"]);
    assert.equal(new Set(received.map((r) => r.json.id)).size, 6);
    assert.ok((await deliveries(hook.id)).every((d) => d.deliveredAt && !d.nextAttemptAt && d.attempts === 1));
  });

  it("tells of every level a deletion reaches, the cause first", async () => {
    await add("/cmdb");
    const [wms, erp] = [await app("WMS"), await app("ERP")];
    const order = await createRecord(db, "dataObject", { name: "Order", leadingApplicationId: wms.id }, ana);
    const orders = await createRecord(db, "interface", { name: "Orders", sourceApplicationId: erp.id, targetApplicationId: wms.id }, ana);
    const link = await createRecord(db, "interfaceDataObject", { interfaceId: orders.id, dataObjectId: order.id }, ana);
    await deleteRecord(db, "application", String(wms.id), ana);
    await deliverDue(db);
    const { text, total, changes } = received.at(-1)!.json;
    assert.deepEqual([text, total], ['Ana deleted the application "WMS" and 3 linked records', 4]);
    assert.deepEqual((changes as Record<string, unknown>[]).map((c) => [c.action, c.collection, c.id, c.cascaded]), [
      ["delete", "applications", wms.id, false],
      ["delete", "interfaces", orders.id, true],
      ["delete", "interface-data-objects", link.id, true],
      ["update", "data-objects", order.id, true],
    ]);
    assert.deepEqual((changes as Record<string, unknown>[])[3].fields, [{ field: "leadingApplicationId", from: wms.id, to: null }]);
  });

  it("describes changes of the whole repository and of many records", async () => {
    await add("/chat");
    await withChanges(db, ana, async (_tx, changes) => changes.push({ action: "clear", key: null, counts: {} }));
    const rows = [await app("A"), await app("B")];
    await withChanges(db, ana, async (_tx, changes) => changes.push(...rows.map((before) => ({ action: "delete" as const, key: "application" as const, before }))));
    await deliverDue(db);
    assert.deepEqual([received[0], received[3]].map((r) => r.json.text), ["Ana cleared the whole repository", "Ana deleted 2 records"]);
  });

  it("sends nothing for a change that was rolled back, to a paused webhook or for other events", async () => {
    const paused = await add("/paused", { active: false });
    const digest = await add("/digest", { events: ["eol.digest"] });
    const changes = await add("/changes", { events: "record.changed" });
    await app("WMS");
    await assert.rejects(app("WMS"));
    assert.deepEqual([(await deliveries(paused.id)).length, (await deliveries(digest.id)).length, (await deliveries(changes.id)).length], [0, 0, 1]);

    await item.PATCH(request("PATCH", { active: false }), at(changes.id));
    await deliverDue(db);
    assert.equal(received.length, 0, "events that wait stay in the outbox while the webhook is paused");
    await item.PATCH(request("PATCH", { active: true }), at(changes.id));
    await deliverDue(db);
    assert.equal(received.length, 1);
  });

  it("repeats failed deliveries with growing delays, keeps the error and gives up in the end", async () => {
    const hook = await add("/down");
    await app("WMS");
    answers.set("/down", (res) => res.writeHead(503).end());
    let previous = 0;
    for (let i = 1; i <= RETRY_MINUTES.length; i++) {
      await deliverDue(db);
      await deliverDue(db); // not due yet: no second attempt
      const [delivery] = await deliveries(hook.id);
      assert.deepEqual([delivery.attempts, delivery.lastError, delivery.deliveredAt], [i, "HTTP 503", null]);
      const pause = (delivery.nextAttemptAt!.getTime() - Date.now()) / 60_000;
      assert.ok(Math.abs(pause - RETRY_MINUTES[i - 1]) < 0.5 && pause > previous, `${pause} minutes after attempt ${i}`);
      previous = pause;
      await makeDue();
    }
    await deliverDue(db);
    const [delivery] = await deliveries(hook.id);
    assert.deepEqual([delivery.attempts, delivery.nextAttemptAt, delivery.lastError], [RETRY_MINUTES.length + 1, null, "HTTP 503"]);
    assert.equal(received.length, RETRY_MINUTES.length + 1);
    assert.equal(new Set(received.map((r) => r.headers["x-horizon-delivery"])).size, 1, "receivers can recognise a repetition");
    const [view] = await (await deliveriesRoute.GET(request("GET"), at(hook.id))).json();
    assert.deepEqual([view.status, view.lastError, view.text], ["failed", "HTTP 503", 'Ana added the application "WMS"']);
  });

  it("succeeds later, with the current address and secret", async () => {
    const hook = await add("/wrong");
    answers.set("/wrong", (res) => res.writeHead(404).end());
    await app("WMS");
    await deliverDue(db);
    await item.PATCH(request("PATCH", { url: `${base}/right` }), at(hook.id));
    const renewed = await (await newSecret.POST(request("POST"), at(hook.id))).json();
    assert.notEqual(renewed.secret, hook.secret);
    await makeDue();
    await deliverDue(db);
    const last = received.at(-1)!;
    assert.equal(last.path, "/right");
    assert.equal(last.headers["x-horizon-signature"], `sha256=${createHmac("sha256", renewed.secret).update(`${last.headers["x-horizon-timestamp"]}.${last.body}`).digest("hex")}`);
    assert.deepEqual((await deliveries(hook.id)).map((d) => [d.attempts, !!d.deliveredAt, d.nextAttemptAt]), [[2, true, null]]);
  });

  it("does not follow redirects and explains connection problems", async () => {
    answers.set("/moved", (res) => res.writeHead(302, { location: `${base}/secret-place` }).end());
    answers.set("/hangup", (res) => res.destroy());
    const target = { secret: "s", id: "1", event: "webhook.test", body: "{}" };
    await assert.rejects(postEvent({ ...target, url: `${base}/moved` }), /HTTP 302: redirects are not followed/);
    assert.deepEqual(received.map((r) => r.path), ["/moved"]);
    await assert.rejects(postEvent({ ...target, url: `${base}/hangup` }), /closed the connection/);
    await assert.rejects(postEvent({ ...target, url: "http://127.0.0.1:1/" }), /Connection refused/);
  });

  it("gives up on a receiver that does not answer, without holding up others", async () => {
    const slow = await add("/slow");
    const fast = await add("/fast");
    const open: http.ServerResponse[] = [];
    answers.set("/slow", (res) => open.push(res));
    await app("WMS");
    const started = Date.now();
    const done = deliverDue(db);
    while (!received.some((r) => r.path === "/fast")) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(Date.now() - started < 5_000);
    await done;
    assert.equal((await deliveries(slow.id))[0].lastError, "No answer within 10 seconds");
    assert.ok((await deliveries(fast.id))[0].deliveredAt);
  });

  it("does not call addresses in the local network unless that is allowed", async () => {
    const hook = await add("/internal");
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
    const port = new URL(base).port;
    const target = { secret: "s", id: "1", event: "webhook.test", body: "{}" };
    // localhost is a name: it is refused because of the address it resolves to.
    for (const url of [base, `http://localhost:${port}/`, `http://2130706433:${port}/`, `http://[::1]:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, "http://169.254.169.254/latest/meta-data"]) {
      await assert.rejects(postEvent({ ...target, url }), /not a public address/, url);
    }
    await app("WMS");
    await deliverDue(db);
    assert.equal(received.length, 0);
    assert.match((await deliveries(hook.id))[0].lastError!, /127\.0\.0\.1 is not a public address/);
    const res = await collection.POST(request("POST", { name: "x", url: "http://10.0.0.5/hook" }));
    assert.deepEqual([res.status, Object.keys((await res.json()).issues)], [422, ["url"]]);

    for (const address of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "172.31.255.255", "192.168.0.1", "255.255.255.255", "::", "fe80::1", "fd12::1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::"]) {
      assert.equal(isPrivateAddress(address), true, address);
    }
    for (const address of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111"]) assert.equal(isPrivateAddress(address), false, address);
  });

  it("shows the secret once and validates what is entered", async () => {
    const hook = await add("/x", { events: "eol.digest", active: false });
    assert.match(hook.secret, /^whsec_[\w-]{43}$/);
    const listed = await (await collection.GET(request("GET"))).json();
    assert.deepEqual([listed.length, listed[0].events, "secret" in listed[0]], [1, ["eol.digest"], false]);
    const renamed = await (await item.PATCH(request("PATCH", { name: "Renamed" }), at(hook.id))).json();
    assert.deepEqual([renamed.name, renamed.url, renamed.events, renamed.active, "secret" in renamed], ["Renamed", `${base}/x`, ["eol.digest"], false, false]);
    assert.deepEqual((await (await item.PATCH(request("PATCH", { events: null }), at(hook.id))).json()).events, [], "an empty choice in the form means every event");

    for (const [input, field] of [[{ url: base }, "name"], [{ name: "x", url: "example.com" }, "url"], [{ name: "x", url: "file:///etc/passwd" }, "url"], [{ name: "x", url: base, events: ["nonsense"] }, "events.0"]] as const) {
      const res = await collection.POST(request("POST", input));
      assert.deepEqual([res.status, Object.keys((await res.json()).issues)], [422, [field]]);
    }
    const unknown = "00000000-0000-4000-8000-000000000000";
    for (const id of [unknown, "nonsense"]) {
      assert.equal((await item.PATCH(request("PATCH", { name: "x" }), at(id))).status, 404);
      assert.equal((await item.DELETE(request("DELETE"), at(id))).status, 404);
      assert.equal((await testEvent.POST(request("POST"), at(id))).status, 404);
    }
    assert.equal((await item.DELETE(request("DELETE"), at(hook.id))).status, 204);
  });

  it("sends a test event right away and does not repeat it", async () => {
    const hook = await add("/test", { active: false });
    const ok = await (await testEvent.POST(request("POST"), at(hook.id))).json();
    assert.deepEqual([ok.status, ok.event, received[0].json.event], ["delivered", "webhook.test", "webhook.test"]);
    answers.set("/test", (res) => res.writeHead(401).end());
    const failed = await (await testEvent.POST(request("POST"), at(hook.id))).json();
    assert.deepEqual([failed.status, failed.lastError, failed.nextAttemptAt], ["failed", "HTTP 401", null]);
  });

  it("removes old deliveries", async () => {
    const hook = await add("/old");
    await app("WMS");
    await app("ERP");
    const [first] = await deliveries(hook.id);
    await db.update(schema.webhookDeliveries).set({ createdAt: sql`now() - interval '31 days'` }).where(eq(schema.webhookDeliveries.id, first.id));
    await pruneDeliveries(db);
    assert.deepEqual((await deliveries(hook.id)).map((d) => d.payload.text), ['Ana added the application "ERP"']);
  });

  it("is woken by a change", async () => {
    await add("/live");
    startWebhookWorker(async () => db);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await app("WMS");
    const deadline = Date.now() + 5_000;
    while (!received.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(received.length, 1);
  });
});
