import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;
const KEY = "a long random text for the tests";

const { getDb } = await import("../src/lib/db/client");
const { clearDatabase } = await import("../src/lib/db/collections");
const schema = await import("../src/lib/db/schema");
const { createRecord, deleteRecord, listRecords, toApiError, updateRecord } = await import("../src/lib/api/records");
const { listHistory, parseHistoryQuery, restoreRecord } = await import("../src/lib/audit");
const { exportSnapshot, importData, readCollections } = await import("../src/lib/import-export");
const { withChanges } = await import("../src/lib/changes");
const { createToken } = await import("../src/lib/auth/tokens");
const { openApiDocument } = await import("../src/lib/api/openapi");
const { unseal } = await import("../src/lib/secret-box");
const { createConnection, deleteConnection, getConnection, listConnections, updateConnection } = await import("../src/lib/connections/store");
const { applyConnection, connectionDetails, decide, readConnection } = await import("../src/lib/connections/sync");
const { syncDueConnections } = await import("../src/lib/connections/schedule");
const { loadDeployments } = await import("../src/lib/data/flows");
const { loadModelFrom } = await import("../src/lib/data/portfolio");
const { assetDetail, assetSummary } = await import("../src/lib/mcp/views");
const { GET: getImpact } = await import("../src/app/api/impact/route");
const collection = await import("../src/app/api/connections/route");
const single = await import("../src/app/api/connections/[id]/route");
const itemsRoute = await import("../src/app/api/connections/[id]/items/route");
const readRoute = await import("../src/app/api/connections/[id]/read/route");
const applyRoute = await import("../src/app/api/connections/[id]/apply/route");
import type { Principal } from "../src/lib/auth/principal";
import type { ApiError } from "../src/lib/api/errors";
import type { ItemView } from "../src/lib/connections/store";
import type { ItemDecision, Reader } from "../src/lib/connections/sync";
import type { FoundTechnology } from "../src/lib/connections/types";

type Item = Awaited<ReturnType<Reader>>["items"][number];
type Json = Record<string, unknown>;
const ana: Principal = { id: null, name: "Ana", role: "admin", source: "ui" };
const TOKEN = "7|secretTokenOfTheSource";

const tech = (product: string, name: string, cycle: string, more: Partial<FoundTechnology> = {}): FoundTechnology => ({
  product, name, cycle, category: "Framework", version: null, releaseDate: "2024-01-01", eolDate: "2027-01-01", extendedSupportEndDate: null, sources: ["package.json"], ...more,
});
const next15 = tech("nextjs", "Next.js", "15");
const next16 = tech("nextjs", "Next.js", "16");
const postgres = tech("postgresql", "PostgreSQL", "17", { category: "Database", sources: ["Docker image"] });
const ubuntu = (cycle: string) => tech("ubuntu", "Ubuntu", cycle, { category: "Operating System", sources: ["Server"] });
const item = (externalId: string, name: string, more: Partial<Item> = {}): Item => ({ kind: "application", externalId, name, facts: {}, technologies: [], unresolved: [], runsOn: [], ...more });
const server = (externalId: string, name: string, more: Partial<Item> = {}) => item(externalId, name, { kind: "server", ...more });

describe("connections", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  /** What the source answers at the moment. */
  let source: Awaited<ReturnType<Reader>>;
  const reader: Reader = async () => structuredClone(source);
  const show = (...items: Item[]) => void (source = { items, problems: [] });

  before(async () => {
    db = await getDb();
  });
  beforeEach(async () => {
    process.env.ENCRYPTION_KEY = KEY;
    await clearDatabase(db);
    await db.delete(schema.connections);
    await db.delete(schema.auditLog);
    show();
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  const add = async (more: Json = {}) => (await createConnection(db, { kind: "coolify", name: "Main", url: "https://coolify.example.com", token: TOKEN, ...more })).id;
  const read = (id: string) => readConnection(db, id, reader);
  const records = async (key: "application" | "asset" | "technology" | "applicationTechnology" | "applicationAsset") => (await listRecords(db, key)) as (Json & { id: string; name: string })[];
  const app = async (name: string, more: Json = {}) => String((await createRecord(db, "application", { name, businessDomain: "Sales", ...more }, ana)).id);
  const technology = async (name: string, version: string, more: Json = {}) => String((await createRecord(db, "technology", { name, version, category: "Framework", ...more }, ana)).id);
  const asset = async (name: string, more: Json = {}) => String((await createRecord(db, "asset", { name, assetType: "Server", ...more }, ana)).id);
  const linkTo = async (id: string, targets: Record<string, string>) => {
    const { items } = await connectionDetails(db, id);
    return decide(db, id, Object.entries(targets).map(([externalId, recordId]): ItemDecision => ({ itemId: items.find((i) => i.externalId === externalId)!.id, decision: "linked", recordId })), ana);
  };
  const apply = async (id: string) => (await applyConnection(db, id, ana)).applied.map((change) => change.text);
  const planned = async (id: string) => (await connectionDetails(db, id)).plan.changes.map((change) => change.text);
  /** "Shop → Next.js 16" for every link there is. */
  const links = async () => {
    const names = new Map([...(await records("application")), ...(await records("asset")), ...(await records("technology"))].map((r) => [r.id, `${r.name}${r.version ? ` ${r.version}` : ""}`]));
    return [...(await records("applicationTechnology")), ...(await records("applicationAsset"))].map((l) => `${names.get(l.applicationId as string)} → ${names.get((l.technologyId ?? l.assetId) as string)}`).sort();
  };
  const history = async () => (await db.select().from(schema.auditLog)).length;
  const refused = (status: number, message: RegExp, issue?: string) => (error: ApiError) => {
    assert.equal(error.status, status, error.message);
    assert.match(JSON.stringify([error.message, error.issues ?? {}]), message);
    if (issue) assert.deepEqual(Object.keys(error.issues ?? {}), [issue]);
    return true;
  };

  describe("settings", () => {
    it("keeps the token encrypted and never shows it", async () => {
      const id = await add();
      const [stored] = await db.select().from(schema.connections);
      assert.ok(!JSON.stringify(stored).includes(TOKEN));
      assert.equal(unseal(stored.token, id), TOKEN);
      const updated = await updateConnection(db, id, { name: "Renamed", token: "" });
      for (const view of [updated, await getConnection(db, id), ...(await listConnections(db))]) {
        assert.ok(!("token" in view) && view.hasToken);
        assert.ok(!JSON.stringify(view).includes(stored.token) && !JSON.stringify(view).includes(TOKEN));
      }
      assert.equal((await db.select().from(schema.connections))[0].token, stored.token, "a blank field keeps the token");
    });

    it("asks for the token again when the address changes", async () => {
      const id = await add();
      await assert.rejects(updateConnection(db, id, { url: "https://attacker.example.com" }), refused(422, /address has changed/, "token"));
      await assert.rejects(updateConnection(db, id, { url: "http://coolify.example.com", token: " " }), refused(422, /address has changed/, "token"));
      assert.equal((await getConnection(db, id)).url, "https://coolify.example.com");
      await updateConnection(db, id, { url: "https://coolify.example.com/ " }); // the same place
      const moved = await updateConnection(db, id, { url: "https://new.example.com/coolify/", token: "8|other" });
      assert.equal(moved.url, "https://new.example.com/coolify");
      assert.equal(unseal((await db.select().from(schema.connections))[0].token, id), "8|other");
    });

    it("needs a key for the encryption", async () => {
      delete process.env.ENCRYPTION_KEY;
      await assert.rejects(add(), refused(503, /ENCRYPTION_KEY/));
      assert.deepEqual(await listConnections(db), []);
      // With docker compose the variable has another name, but people do what the message says.
      assert.match(readFileSync("docker-compose.local.yml", "utf8"), /- ENCRYPTION_KEY=\$\{ENCRYPTION_KEY:-\$\{SERVICE_PASSWORD_ENCRYPTION:-\}\}$/m);
    });

    it("checks what is entered", async () => {
      await assert.rejects(createConnection(db, { kind: "coolify" }), (error: ApiError) => {
        assert.deepEqual(Object.keys(error.issues!).sort(), ["name", "token", "url"]);
        return true;
      });
      await assert.rejects(add({ token: undefined }), refused(422, /Required/, "token"));
      await assert.rejects(add({ token: "two words" }), refused(422, /no spaces/, "token"));
      await assert.rejects(add({ kind: "gitlab" }), refused(422, /coolify, github, grafana/, "kind"));
      for (const url of ["coolify.example.com", "ftp://example.com", "https://me:secret@example.com"]) await assert.rejects(add({ url }), refused(422, /address/, "url"));
      const id = await add();
      await assert.rejects(updateConnection(db, id, { kind: "github" }), refused(422, /Cannot be changed/));
      await assert.rejects(getConnection(db, "nope"), refused(404, /not found/));
      await assert.rejects(updateConnection(db, crypto.randomUUID(), { name: "X" }), refused(404, /not found/));
    });

    it("reads repositories in the forms people paste", async () => {
      const github = (repositories: unknown, more: Json = {}) => createConnection(db, { kind: "github", name: "Code", token: TOKEN, repositories, ...more });
      const { url, repositories } = await github("acme/shop\n\nhttps://github.com/acme/api.git\r\n github.com/Acme/Shop/tree/main \nacme/site.example");
      assert.equal(url, "https://api.github.com");
      assert.deepEqual(repositories, ["Acme/Shop", "acme/api", "acme/site.example"]);
      assert.equal((await github(["acme/shop"], { url: "https://github.com/" })).url, "https://api.github.com");
      assert.equal((await github(["acme/shop"], { url: "https://git.example.com/api/v3/" })).url, "https://git.example.com/api/v3");
      for (const wrong of [undefined, "", [], "shop", "acme/..", "https://gitlab.com/acme/shop"]) await assert.rejects(github(wrong), refused(422, /repositor/, "repositories"));
      await assert.rejects(github(Array.from({ length: 51 }, (_, i) => `acme/r${i}`)), refused(422, /At most 50/, "repositories"));
    });
  });

  describe("reading", () => {
    it("hands the reader the settings with the token, and stores what it answers", async () => {
      const id = await add({ kind: "github", url: "", repositories: "acme/shop" });
      const asked: unknown[] = [];
      const details = await readConnection(db, id, async (...args) => {
        asked.push(args);
        return { items: [item("acme/shop", "shop", { kind: "repository", url: "https://github.com/acme/shop", technologies: [next16], unresolved: [{ name: "app", version: null, source: "compose.yml", reason: "The version is not fixed" }] })], problems: [] };
      });
      assert.deepEqual(asked, [["github", { url: "https://api.github.com", token: TOKEN, repositories: ["acme/shop"] }]]);
      const [found] = details.items;
      assert.deepEqual([found.kind, found.externalId, found.name, found.url, found.decision, found.record, found.missingSince], ["repository", "acme/shop", "shop", "https://github.com/acme/shop", "new", null, null]);
      assert.deepEqual([found.technologies, found.unresolved.length], [[next16], 1]);
      assert.deepEqual([details.connection.items, details.connection.problems], [{ new: 1, linked: 0, ignored: 0, missing: 0 }, []]);
      assert.ok(details.connection.lastReadAt);
      assert.deepEqual(details.plan, { changes: [], notes: [] }, "nothing happens before somebody decides");
      assert.equal(await history(), 0);
    });

    it("keeps decisions, and notes what is gone and what is back", async () => {
      const id = await add();
      const shop = await app("Shop");
      show(item("a", "shop"), item("b", "blog"));
      await read(id);
      await linkTo(id, { a: shop });
      show(item("a", "shop-renamed", { technologies: [next16] }));
      let { items, connection } = await read(id);
      const byId = (externalId: string) => items.find((i) => i.externalId === externalId)!;
      assert.deepEqual([byId("a").name, byId("a").technologies.length, byId("a").record], ["shop-renamed", 1, { collection: "application", id: shop, name: "Shop" }]);
      const since = byId("b").missingSince;
      assert.ok(since && !byId("a").missingSince);
      assert.deepEqual(connection.items, { new: 0, linked: 1, ignored: 0, missing: 1 });
      ({ items } = await read(id));
      assert.deepEqual(byId("b").missingSince, since, "it counts from the first time");
      show(item("a", "shop"), item("b", "blog"));
      ({ items, connection } = await read(id));
      assert.deepEqual([byId("b").missingSince, byId("a").decision, connection.items.missing], [null, "linked", 0]);
    });

    it("leaves items alone that could not be read", async () => {
      const id = await add();
      show(item("acme/shop", "shop"), item("acme/shop#web", "web", { technologies: [next16] }), item("acme/blog", "blog"), item("acme/shopping", "shopping"));
      await read(id);
      source = { items: [item("acme/blog", "blog")], problems: [{ externalId: "acme/shop", message: "Not found" }] };
      const { items, connection } = await read(id);
      assert.deepEqual(items.map((i) => [i.externalId, !!i.missingSince]), [["acme/blog", false], ["acme/shop", false], ["acme/shopping", true], ["acme/shop#web", false]]);
      assert.equal(items.find((i) => i.externalId === "acme/shop#web")!.technologies.length, 1);
      assert.deepEqual(connection.problems, ["acme/shop: Not found"]);
    });

    it("changes nothing but the problem when the source fails, and never repeats the token", async () => {
      const id = await add();
      show(item("a", "shop"));
      const before = await read(id);
      await assert.rejects(
        readConnection(db, id, async (_kind, { token }) => {
          throw new Error(`Refused: Bearer ${token} ${"x".repeat(1000)}`);
        }),
        (error: ApiError) => refused(502, /Refused/)(error) && !error.message.includes(TOKEN) && error.message.length <= 300,
      );
      const { connection, items } = await connectionDetails(db, id);
      assert.deepEqual(items, before.items);
      assert.equal(connection.problems.length, 1);
      assert.ok(!connection.problems[0].includes(TOKEN));
      assert.deepEqual(connection.lastReadAt, before.connection.lastReadAt);
      assert.deepEqual((await read(id)).connection.problems, [], "the next read may follow at once and clears it");
    });

    it("forgets the problem of settings that have been replaced", async () => {
      const id = await add();
      const fail = () => assert.rejects(readConnection(db, id, () => Promise.reject(new Error("The token was refused"))), refused(502, /refused/));
      await fail();
      assert.deepEqual((await updateConnection(db, id, { name: "Renamed" })).problems, ["The token was refused"], "the same token still does not work");
      assert.deepEqual((await updateConnection(db, id, { token: "8|other" })).problems, []);
      await fail();
      assert.deepEqual((await updateConnection(db, id, { url: "https://new.example.com", token: "8|other" })).problems, []);
    });

    it("does not believe an answer without anything", async () => {
      const id = await add();
      assert.deepEqual((await read(id)).items, [], "there may be nothing yet");
      show(item("a", "shop"));
      await read(id);
      show();
      await assert.rejects(read(id), refused(502, /nothing/));
      const { items, connection } = await connectionDetails(db, id);
      assert.deepEqual([items[0].missingSince, connection.problems.length], [null, 1]);
    });

    it("says what to do when the token cannot be decrypted any more", async () => {
      const id = await add();
      process.env.ENCRYPTION_KEY = "another long random text";
      await assert.rejects(read(id), refused(409, /Enter the token again/));
      assert.match((await getConnection(db, id)).problems[0], /Enter the token again/);
    });

    it("runs one read of a connection at a time", async () => {
      const id = await add();
      let release = () => {};
      const slow = readConnection(db, id, () => new Promise((resolve) => (release = () => resolve({ items: [item("slow", "slow")], problems: [] }))));
      while (!(await getConnection(db, id)).lastStartedAt) await new Promise((r) => setTimeout(r, 5));
      await assert.rejects(read(id), refused(409, /being read right now/));

      // Ten minutes later the first one is taken for dead; when it answers after all, that no longer counts.
      await db.update(schema.connections).set({ lastStartedAt: sql`now() - interval '11 minutes'` });
      show(item("a", "shop"));
      await read(id);
      release();
      await assert.rejects(slow, refused(409, /changed while/));
      assert.deepEqual((await connectionDetails(db, id)).items.map((i) => i.externalId), ["a"]);
      assert.deepEqual((await getConnection(db, id)).problems, []);
    });

    it("forgets a read that was started with other settings", async () => {
      const id = await add();
      let release = () => {};
      const slow = readConnection(db, id, () => new Promise((resolve) => (release = () => resolve({ items: [item("old", "old")], problems: [] }))));
      while (!(await getConnection(db, id)).lastStartedAt) await new Promise((r) => setTimeout(r, 5));
      await updateConnection(db, id, { url: "https://new.example.com", token: TOKEN });
      show(item("new", "new"));
      await read(id);
      release();
      await assert.rejects(slow, refused(409, /changed while/));
      assert.deepEqual((await connectionDetails(db, id)).items.map((i) => i.externalId), ["new"]);
    });
  });

  describe("suggestions", () => {
    const suggestions = async (id: string) => Object.fromEntries((await connectionDetails(db, id)).items.map((i) => [i.externalId, i.suggestion?.name ?? null]));

    it("finds applications by what is left of the name", async () => {
      for (const name of ["Shop", "My Blog (Prod)", "Umami", "Test", "Shop Admin", "Portal North", "Portal North (test)"]) await app(name);
      const uuid = "xk4sggw0gw8cs0ocoowwks0g";
      show(
        item("a", "shop-staging"),
        item(uuid, `acme/shop:main-${uuid}`),
        item("c", "my_blog-green"),
        item("d", `umami-hk0sckc8owk8wgog8sw4kwgk`, { kind: "service" }),
        item("e", `clone-of-shop-${"hk0sckc8owk8wgog8sw4kwgk"}`),
        item("f", "test"),
        item("g", "shop-admin"),
        item("h", "shopping"),
        item("i", "portal-north"),
        item("j", "portal-north-staging"),
      );
      const id = await add();
      await read(id);
      assert.deepEqual(await suggestions(id), {
        a: "Shop", [uuid]: "Shop", c: "My Blog (Prod)", d: "Umami", e: null, f: "Test", g: "Shop Admin", h: null,
        i: "Portal North", j: null, // two applications are left with the same name
      });
      assert.deepEqual((await records("applicationTechnology")).length, 0);
      assert.ok((await connectionDetails(db, id)).items.every((i) => i.decision === "new" && !i.record), "it is only a suggestion");
    });

    it("finds servers by their own name only", async () => {
      await asset("web-prod");
      await asset("db 1");
      show(server("a", "web-staging"), server("b", "DB-1"));
      const id = await add();
      await read(id);
      await app("web-staging"); // no asset
      assert.deepEqual(await suggestions(id), { a: null, b: "db 1" });
    });

    it("finds what is deployed from a repository that is linked already", async () => {
      const shop = await app("Web store");
      const coolify = await add();
      show(item("a", "frontend", { facts: { Repository: "Acme/shop (main)" } }), item("b", "worker", { facts: { Repository: "acme/shop (develop)" } }), item("c", "other", { facts: { Repository: "acme/shop-tools (main)" } }));
      await read(coolify);
      assert.deepEqual(await suggestions(coolify), { a: null, b: null, c: null });
      await linkTo(coolify, { a: shop });
      const github = await add({ kind: "github", url: "", name: "Code", repositories: ["acme/shop"] });
      show(item("acme/shop", "acme/shop", { kind: "repository" }), item("acme/shop#apps/api", "api", { kind: "repository" }));
      await read(github);
      assert.deepEqual(await suggestions(coolify), { a: null, b: "Web store", c: null }, "a decided item needs none");
      assert.deepEqual(await suggestions(github), { "acme/shop": "Web store", "acme/shop#apps/api": "Web store" });
    });
  });

  describe("decisions", () => {
    const itemsOf = async (id: string) => Object.fromEntries((await connectionDetails(db, id)).items.map((i) => [i.externalId, i])) as Record<string, ItemView>;

    it("creates applications and assets from what the source says", async () => {
      const id = await add();
      show(
        item("web", "shop-web", { facts: { Description: "Sells things", Project: "Shop / production", Domains: "shop.example.com", Status: "running" } }),
        item("db", "shop-db", { kind: "database" }),
        server("s1", "hetzner-1", { facts: { CPU: "4" } }),
        server("s2", "db-staging-2"),
        server("s3", "box", { facts: { Project: "Shop / development" } }),
      );
      await read(id);
      const { web, db: database, s1, s2, s3 } = await itemsOf(id);
      const create = { name: "Shop", businessDomain: "Sales" };
      const { items } = await decide(db, id, [
        { itemId: web.id, decision: "linked", create },
        { itemId: database.id, decision: "linked", create: { ...create, name: " shop " } },
        ...[s1, s2, s3].map(({ id: itemId, name }): ItemDecision => ({ itemId, decision: "linked", create: { name } })),
      ], ana);
      const [shop, ...others] = await records("application");
      assert.deepEqual(others, [], "both items belong to one new application");
      assert.deepEqual([shop.name, shop.businessDomain, shop.hostingModel, shop.lifecycleStatus, shop.architectureState, shop.criticality], ["Shop", "Sales", "Cloud", "Active", "Both", "Tier 2"]);
      assert.match(String(shop.description), /^Sells things\nAdded by the connection "Main"\.\nProject: Shop \/ production; Domains: shop\.example\.com$/);
      assert.deepEqual((await records("asset")).map((a) => [a.name, a.assetType, a.environment]), [["box", "Server", "Dev"], ["db-staging-2", "Server", "Staging"], ["hetzner-1", "Server", "Prod"]]);
      assert.ok(items.every((i) => i.decision === "linked"));
      assert.deepEqual(items.find((i) => i.externalId === "db")!.record, { collection: "application", id: shop.id, name: "Shop" });
      const { entries } = await listHistory(db, parseHistoryQuery([]));
      assert.ok(entries.length === 4 && entries.every((e) => e.by === "Ana" && e.action === "create"));
    });

    it("stores all decisions or none", async () => {
      const id = await add();
      show(item("a", "shop"), server("s", "host"));
      await read(id);
      const { a, s } = await itemsOf(id);
      const [shop, host] = [await app("Shop"), await asset("Host")];
      const first: ItemDecision = { itemId: a.id, decision: "linked", create: { name: "New", businessDomain: "Sales" } };
      const wrong: [ItemDecision, RegExp, string][] = [
        [{ itemId: s.id, decision: "linked", recordId: shop }, /There is no asset/, "1.recordId"],
        [{ itemId: s.id, decision: "linked", recordId: crypto.randomUUID() }, /There is no asset/, "1.recordId"],
        [{ itemId: s.id, decision: "linked" }, /existing record or a new one/, "1.recordId"],
        [{ itemId: s.id, decision: "linked", recordId: host, create: { name: "X" } }, /existing record or a new one/, "1.recordId"],
        [{ itemId: s.id, decision: "ignored", recordId: host }, /Only a linked item/, "1.decision"],
        [{ itemId: a.id, decision: "ignored" }, /names it twice/, "1.itemId"],
        [{ itemId: crypto.randomUUID(), decision: "ignored" }, /no such item/, "1.itemId"],
        [{ itemId: s.id, decision: "linked", create: { name: " " } }, /Required/, "1.create.name"],
        [{ itemId: s.id, decision: "maybe" as "new" }, /Must be one of/, "1.decision"],
      ];
      for (const [decision, message, field] of wrong) await assert.rejects(decide(db, id, [first, decision], ana), refused(422, message, field));
      await assert.rejects(decide(db, id, [{ itemId: a.id, decision: "linked", recordId: host }], ana), refused(422, /There is no application/));
      await assert.rejects(decide(db, id, [{ itemId: a.id, decision: "linked", create: { name: "New" } }], ana), refused(422, /business domain/, "0.create.businessDomain"));
      await assert.rejects(decide(db, id, [{ itemId: s.id, decision: "ignored" }, { itemId: a.id, decision: "linked", create: { name: "SHOP", businessDomain: "Sales" } }], ana), refused(422, /already an application/, "1.create.name"));
      await assert.rejects(decide(db, id, undefined, ana), refused(422, /list of decisions/));
      assert.deepEqual((await records("application")).map((r) => r.name), ["Shop"]);
      assert.ok(Object.values(await itemsOf(id)).every((i) => i.decision === "new"));

      const other = await add({ name: "Other" });
      await assert.rejects(decide(db, other, [{ itemId: a.id, decision: "ignored" }], ana), refused(422, /no such item/), "items of another connection");
    });

    it("refuses a decision when somebody else has decided meanwhile", async () => {
      const id = await add();
      show(item("a", "shop-db"));
      await read(id);
      const { a } = await itemsOf(id);
      const create = (name: string) => ({ itemId: a.id, decision: "linked" as const, create: { name, businessDomain: "Sales" } });
      /** What a page shows that was opened at this moment. */
      const seen = async () => {
        const { decision, record } = (await itemsOf(id)).a;
        return { decision, recordId: record?.id ?? null };
      };
      const undecided = await seen();
      await decide(db, id, [{ ...create("Shop by Ben"), previous: undecided }], ana);
      const byBen = await seen();
      await assert.rejects(decide(db, id, [{ ...create("Shop by Ana"), previous: undecided }], ana), refused(409, /shop-db.*Someone else was faster, it is now linked to \\"Shop by Ben\\"/, "0.previous"));
      assert.deepEqual((await records("application")).map((r) => r.name), ["Shop by Ben"], "nothing is created");
      assert.deepEqual(await seen(), byBen);

      await decide(db, id, [{ ...create("Shop by Ana"), previous: byBen }], ana);
      await assert.rejects(decide(db, id, [{ itemId: a.id, decision: "ignored", previous: byBen }], ana), refused(409, /now linked to \\"Shop by Ana/), "another record is another decision");
      const byAna = await seen();
      await decide(db, id, [{ itemId: a.id, decision: "ignored" }], ana); // without it the last one wins
      await assert.rejects(decide(db, id, [{ itemId: a.id, decision: "new", previous: byAna }], ana), refused(409, /now ignored/));
      await decide(db, id, [{ itemId: a.id, decision: "new", previous: { decision: "ignored" } }], ana);
      await assert.rejects(decide(db, id, [{ itemId: a.id, decision: "ignored", previous: { decision: "ignored" } }], ana), refused(409, /now undecided/));

      show(item("a", "shop-db"), item("b", "shop-web"), item("c", "shop-cache"));
      await read(id);
      const { b, c } = await itemsOf(id);
      await decide(db, id, [{ itemId: b.id, decision: "ignored" }], ana);
      const list = [b, c, a].map(({ id: itemId }): ItemDecision => ({ itemId, decision: "ignored", previous: { decision: "linked" } }));
      await assert.rejects(decide(db, id, list, ana), (error: ApiError) => {
        assert.deepEqual([error.status, Object.keys(error.issues ?? {})], [409, ["0.previous", "1.previous", "2.previous"]], "all of them are named at once");
        return true;
      });

      // A linked item without its record is shown as undecided, so that is what the decision is based on.
      await decide(db, id, [create("Shop")], ana);
      await deleteRecord(db, "application", (await seen()).recordId!, ana);
      assert.deepEqual(await seen(), undecided);
      await decide(db, id, [{ itemId: a.id, decision: "ignored", previous: undecided }], ana);
      assert.equal((await seen()).decision, "ignored");
    });

    it("treats an item as undecided while its record does not exist", async () => {
      const id = await add();
      const shop = await app("Shop");
      show(item("a", "shop", { technologies: [next16] }));
      await read(id);
      await linkTo(id, { a: shop });
      await apply(id);
      await deleteRecord(db, "application", shop, ana);
      const { a } = await itemsOf(id);
      assert.deepEqual([a.decision, a.record, (await getConnection(db, id)).items.new], ["new", null, 1]);
      assert.deepEqual(await apply(id), []);
      const [entry] = (await listHistory(db, parseHistoryQuery([["action", "delete"], ["cascaded", "false"]]))).entries;
      await restoreRecord(db, entry.id, ana);
      assert.deepEqual([(await itemsOf(id)).a.record?.name, await planned(id)], ["Shop", []]);
      show(item("a", "shop", { technologies: [next15] }));
      await read(id);
      assert.deepEqual(await apply(id), ["Next.js 15 is added to the technologies", "Shop uses Next.js 15", "Shop no longer uses Next.js 16"], "its links are still those of the connection");
    });
  });

  describe("applying", () => {
    it("creates technologies and links, and finds nothing to do the second time", async () => {
      const id = await add();
      const [shop, host] = [await app("Shop"), await asset("host")];
      show(
        server("s", "host", { operatingSystem: ubuntu("24.04") }),
        item("a", "shop", { facts: { Project: "Shop / production" }, technologies: [{ ...next16, sources: ["package.json", "Dockerfile", "web/package.json", "api/package.json"] }], runsOn: ["s", "unknown"] }),
        item("b", "shop-staging", { facts: { Project: "Shop / staging" }, technologies: [next16, postgres], runsOn: ["s"] }),
        item("c", "not decided", { technologies: [next15], runsOn: ["s"] }),
      );
      await read(id);
      await linkTo(id, { a: shop, b: shop, s: host });
      const before = await history();
      const { plan, connection } = await connectionDetails(db, id);
      assert.equal(connection.lastAppliedAt, null);
      assert.deepEqual(plan.changes.map((c) => [c.action, c.text]), [
        ["create", "Next.js 16 is added to the technologies"],
        ["create", "PostgreSQL 17 is added to the technologies"],
        ["create", "Ubuntu 24.04 is added to the technologies"],
        ["update", "host runs Ubuntu 24.04"],
        ["link", "Shop uses Next.js 16"],
        ["link", "Shop runs on host"],
        ["link", "Shop uses PostgreSQL 17"],
      ]);
      assert.equal(await history(), before, "the plan changes nothing");

      const result = await applyConnection(db, id, ana);
      assert.deepEqual(result.applied, plan.changes);
      assert.ok(result.connection.lastAppliedAt);
      assert.deepEqual(await links(), ["Shop → Next.js 16", "Shop → PostgreSQL 17", "Shop → host"]);
      const next = (await records("technology")).find((t) => t.name === "Next.js")!;
      assert.deepEqual([next.version, next.category, next.eolProduct, next.eolCycle, next.releaseDate, next.eolDate, next.standardizationStatus], ["16", "Framework", "nextjs", "16", "2024-01-01", "2027-01-01", "Approved"]);
      assert.deepEqual((await records("applicationTechnology")).map((l) => l.usage).sort(), ["Found in Docker image", "Found in package.json, Dockerfile, web/package.json"]);
      assert.deepEqual((await records("applicationAsset")).map((l) => l.role), ["Runs here (production, staging)"]);
      const [os] = await db.select({ name: schema.technologies.name }).from(schema.assets).innerJoin(schema.technologies, eq(schema.technologies.id, schema.assets.operatingSystemId));
      assert.equal(os.name, "Ubuntu");

      const entries = await db.select().from(schema.auditLog);
      assert.equal(entries.length, before + 7);
      assert.equal(new Set(entries.slice(-7).map((e) => e.changeId)).size, 1, "one operation");
      const again = await applyConnection(db, id, ana);
      assert.deepEqual([again.applied, await history(), again.connection.lastAppliedAt], [[], before + 7, result.connection.lastAppliedAt]);
      await read(id);
      assert.deepEqual(await planned(id), []);
    });

    it("uses the technologies that exist, and only fills in what they lack", async () => {
      const id = await add();
      const shop = await app("Shop");
      const linked = await technology("Our framework", "sixteen", { eolProduct: "nextjs", eolCycle: "16", eolDate: "2030-05-05" });
      const named = await technology("PostgreSQL", "17.2");
      const broken = await technology("Redis", "7", { eolDate: "2020-01-01" });
      await technology("PostgreSQL", "16");
      show(item("a", "shop", { technologies: [next16, postgres, tech("redis", "Redis", "7", { extendedSupportEndDate: "2028-01-01" }), tech("nodejs", "Node.js", "22")] }));
      await technology("Node.js", "22", { eolProduct: "something-else" });
      await read(id);
      await linkTo(id, { a: shop });
      const applied = await apply(id);
      assert.deepEqual(applied.filter((text) => text.includes("added")), [], "none is added");
      assert.ok(applied.includes("PostgreSQL 17.2 gets missing dates: Release date, EOL date"), applied.join("\n"));
      const stored = new Map((await records("technology")).map((t) => [t.id, t]));
      const dates = (techId: string) => ["releaseDate", "eolDate", "extendedSupportEndDate", "eolProduct", "eolCycle"].map((field) => stored.get(techId)![field]);
      assert.deepEqual(dates(linked), ["2024-01-01", "2030-05-05", null, "nextjs", "16"], "an entered date stays");
      assert.deepEqual(dates(named), ["2024-01-01", "2027-01-01", null, "postgresql", "17"]);
      assert.deepEqual(dates(broken), [null, "2020-01-01", "2028-01-01", "redis", "7"], "a release after the end of life is left out");
      assert.deepEqual([...stored.values()].filter((t) => t.eolProduct === "something-else").map((t) => t.eolDate), [null]);
      assert.deepEqual(await links(), ["Shop → Node.js 22", "Shop → Our framework sixteen", "Shop → PostgreSQL 17.2", "Shop → Redis 7"]);
      assert.deepEqual(await planned(id), []);
    });

    it("uses the entry an application is linked to when the catalog has several for one release", async () => {
      const id = await add();
      const [shop, blog] = [await app("Shop"), await app("Blog")];
      const exact = { ...postgres, version: "17.4" };
      const [, newer] = [await technology("PostgreSQL", "17.2"), await technology("PostgreSQL", "17.4")];
      await createRecord(db, "applicationTechnology", { applicationId: shop, technologyId: newer, usage: "Orders" }, ana);
      show(item("a", "shop", { technologies: [postgres] }), item("b", "blog", { technologies: [exact, next16] }));
      await read(id);
      await linkTo(id, { a: shop, b: blog });
      await apply(id);
      assert.deepEqual(await links(), ["Blog → Next.js 16", "Blog → PostgreSQL 17.4", "Shop → PostgreSQL 17.4"], "without a link the exact version decides");

      await technology("Next", "16", { eolProduct: "nextjs", eolCycle: "16" });
      await technology("Older", "17", { eolProduct: "postgresql", eolCycle: "17" });
      assert.deepEqual(await apply(id), [], "a further entry moves nothing");
    });

    it("agrees on one entry when several items of an application name the same release", async () => {
      const [first, second] = [await add(), await add({ name: "Second" })];
      const shop = await app("Shop");
      await technology("Database", "17", { eolProduct: "postgresql", eolCycle: "17" });
      await technology("PostgreSQL", "17.4");
      const [a, b, z] = [item("a", "a", { technologies: [postgres] }), item("b", "b", { technologies: [{ ...postgres, version: "17.4" }] }), item("z", "z")];
      show(b, z);
      await read(second);
      await linkTo(second, { b: shop });
      show(a, z);
      await read(first);
      await linkTo(first, { a: shop });
      assert.deepEqual([(await apply(first)).filter((text) => text.startsWith("Shop")), await links()], [["Shop uses PostgreSQL 17.4"], ["Shop → PostgreSQL 17.4"]]);
      for (const id of [first, second, first]) assert.deepEqual(await apply(id), []);

      show(z);
      await read(first);
      assert.deepEqual([await apply(first), await links()], [[], ["Shop → PostgreSQL 17.4"]], "the other connection still justifies it");
      await read(second);
      assert.deepEqual([await apply(second), await links()], [["Shop no longer uses PostgreSQL 17.4"], []]);
    });

    it("finds nothing to do the second time when it has completed one of several entries", async () => {
      const id = await add();
      const shop = await app("Shop");
      await technology("PostgreSQL", "17.2"); // not linked to endoflife.date yet, and first by name afterwards
      await technology("Postgres server", "17.4", { eolProduct: "postgresql", eolCycle: "17" });
      show(item("a", "a", { technologies: [postgres] }), item("b", "b", { technologies: [{ ...postgres, version: "17.2" }] }));
      await read(id);
      await linkTo(id, { a: shop, b: shop });
      await apply(id);
      assert.deepEqual([await links(), await apply(id)], [["Shop → PostgreSQL 17.2"], []]);
    });

    it("follows a change to a release that another one is part of", async () => {
      const id = await add();
      const jenkins = (cycle: string) => item("a", "ci", { technologies: [tech("jenkins", "Jenkins", cycle)] });
      await technology("Jenkins", "2", { eolProduct: "jenkins", eolCycle: "2" });
      show(jenkins("2.516"));
      await read(id);
      await linkTo(id, { a: await app("CI") });
      await apply(id);
      assert.deepEqual(await links(), ["CI → Jenkins 2.516"]);
      show(jenkins("2")); // from the LTS line to the weekly one
      await read(id);
      await apply(id);
      assert.deepEqual([await links(), await apply(id)], [["CI → Jenkins 2"], []]);
    });

    it("follows an update, and leaves alone what people have linked", async () => {
      const id = await add();
      const shop = await app("Shop");
      const old = await technology("PostgreSQL", "17");
      await createRecord(db, "applicationTechnology", { applicationId: shop, technologyId: old, usage: "Orders" }, ana);
      show(item("a", "shop", { technologies: [next15, postgres] }));
      await read(id);
      await linkTo(id, { a: shop });
      assert.deepEqual((await apply(id)).filter((text) => text.startsWith("Shop")), ["Shop uses Next.js 15"], "the link that exists is not made again");

      show(item("a", "shop", { technologies: [next16] }));
      await read(id);
      assert.deepEqual(await apply(id), ["Next.js 16 is added to the technologies", "Shop uses Next.js 16", "Shop no longer uses Next.js 15"]);
      assert.deepEqual(await links(), ["Shop → Next.js 16", "Shop → PostgreSQL 17"], "a link somebody else made stays, although the source no longer confirms it");
      assert.equal((await records("applicationTechnology")).find((l) => l.technologyId === old)!.usage, "Orders");
      assert.equal((await records("technology")).length, 3, "no technology is deleted");
    });

    it("does not remove a link that somebody has edited since", async () => {
      const id = await add();
      show(item("a", "shop", { technologies: [next15, postgres] }));
      await read(id);
      await linkTo(id, { a: await app("Shop") });
      await apply(id);
      const link = (await records("applicationTechnology")).find((l) => l.usage === "Found in package.json")!;
      await updateRecord(db, "applicationTechnology", link.id, { usage: "Storefront, see the manual" }, ana);
      show(item("a", "shop"));
      await read(id);
      assert.deepEqual(await apply(id), ["Shop no longer uses PostgreSQL 17"]);
      assert.deepEqual((await records("applicationTechnology")).map((l) => l.usage), ["Storefront, see the manual"]);
    });

    describe("links between applications and servers that somebody has entered", () => {
      /** Shop and host are linked to what the source has; `links` are there already. */
      const setUp = async (...links: Json[]) => {
        const id = await add();
        const [shop, host] = [await app("Shop"), await asset("host")];
        for (const link of links) await createRecord(db, "applicationAsset", { applicationId: shop, assetId: host, ...link }, ana);
        show(server("s", "host"), item("a", "shop", { runsOn: ["s"] }), item("z", "z"));
        await read(id);
        await linkTo(id, { a: shop, s: host });
        return { id, shop, host };
      };
      const gone = async (id: string) => {
        show(server("s", "host"), item("z", "z"));
        await read(id);
      };
      const stored = async () => (await records("applicationAsset")).map(({ environment, address, role, revision }) => ({ environment, address, role, revision }));

      it("count as existing, whatever environment or address they have", async () => {
        const entered = [{ environment: "Staging", address: "https://shop.example.com" }, { environment: "Prod", role: "Web" }];
        const { id } = await setUp(...entered);
        const before = await stored();
        assert.deepEqual([await apply(id), await stored()], [[], before], "none is added next to them");
        await gone(id);
        assert.deepEqual([await apply(id), await stored()], [[], before], "and none is removed or changed");
      });

      it("do not make the connection drop its own", async () => {
        const { id, shop, host } = await setUp();
        assert.deepEqual(await apply(id), ["Shop runs on host"]);
        await createRecord(db, "applicationAsset", { applicationId: shop, assetId: host, environment: "Staging", address: "staging.example.com" }, ana);
        assert.deepEqual([await apply(id), (await stored()).length], [[], 2]);
        await gone(id);
        assert.deepEqual([await apply(id), (await stored()).map((l) => l.environment)], [["Shop no longer runs on host"], ["Staging"]]);
      });

      it("become somebody's own when details are entered", async () => {
        const { id } = await setUp();
        await apply(id);
        const [link] = await records("applicationAsset");
        await updateRecord(db, "applicationAsset", link.id, { entryApplicationId: await app("Edge CDN") }, ana);
        await gone(id);
        assert.deepEqual([await apply(id), (await stored()).length], [[], 1]);
      });

      it("are pointed out when the planned place is in use already", async () => {
        const { id } = await setUp({ architectureState: "To-Be" });
        const { plan } = await connectionDetails(db, id);
        assert.deepEqual([plan.changes, plan.notes.map((note) => note.text)], [[], ["Shop is recorded on host as planned (To-Be), but the source reports that it already runs there"]]);
        await updateRecord(db, "applicationAsset", (await records("applicationAsset"))[0].id, { architectureState: "Both" }, ana);
        assert.deepEqual((await connectionDetails(db, id)).plan.notes, []);
      });

      it("are not pointed out when only a staging copy runs at the planned place", async () => {
        const { id, shop, host } = await setUp({ architectureState: "To-Be" });
        show(server("s", "host"), item("a", "shop", { facts: { Project: "Shop / staging" }, runsOn: ["s"] }), item("z", "z"));
        await read(id);
        assert.deepEqual((await connectionDetails(db, id)).plan, { changes: [], notes: [] });
        const model = await loadModelFrom(db);
        assert.deepEqual((await loadDeployments(model, db)).filter((d) => d.applicationId === shop && d.assetId === host).map((d) => [d.environment, d.state, d.found]), [["Staging", "Both", true], ["Prod", "To-Be", false]]);
        await updateRecord(db, "applicationAsset", (await records("applicationAsset"))[0].id, { environment: "Staging" }, ana);
        assert.equal((await connectionDetails(db, id)).plan.notes.length, 1, "the staging copy was planned, and it runs");
      });

      it("count as they run: before they are applied, and in the environment they were found in", async () => {
        const { id, host } = await setUp();
        show(server("s", "host"), item("a", "shop", { facts: { Project: "Shop / staging" }, runsOn: ["s"] }), item("z", "z"));
        await read(id);
        const seen = async () => {
          const model = await loadModelFrom(db);
          const [record, deployments] = [model.assets.find((a) => a.id === host)!, await loadDeployments(model, db)];
          const { applicationCount, applications } = assetDetail(model, record, deployments);
          return [assetSummary(model, record, deployments).applicationCount, applicationCount, applications.map((a) => `${a.name} ${a.environment}`)];
        };
        assert.deepEqual(await seen(), [1, 1, ["Shop Staging"]], "nobody has applied it yet");
        await apply(id);
        assert.deepEqual([await seen(), (await stored()).map((l) => l.role)], [[1, 1, ["Shop Staging"]], ["Runs here (staging)"]]);
        const impact = async () => ((await (await getImpact(new NextRequest(`http://localhost/api/impact?assetId=${host}`))).json()) as { affected: Json[] }).affected.map((a) => [a.name, a.certain]);
        assert.deepEqual(await impact(), [["Shop", false]], "only the staging copy is lost, although the server is in production");
        show(server("s", "host"), item("a", "shop", { facts: { Project: "Shop / production" }, runsOn: ["s"] }), item("z", "z"));
        await read(id);
        assert.deepEqual(await impact(), [["Shop", true]]);
      });

      describe("next to a staging copy that the connection has linked on a production server", () => {
        const copy = async () => {
          const { id, shop, host } = await setUp();
          show(server("s", "host"), item("a", "shop", { facts: { Project: "Shop / staging" }, runsOn: ["s"] }), item("z", "z"));
          await read(id);
          await apply(id);
          const [{ id: link }] = await records("applicationAsset");
          return { id, link, place: { applicationId: shop, assetId: host } };
        };
        const enter = async (data: Json) => String((await createRecord(db, "applicationAsset", data, ana)).id);
        /** Every place with its entries. */
        const places = async () => {
          const model = await loadModelFrom(db);
          return (await loadDeployments(model, db)).map((d) => [d.environment, d.state, d.role, d.linkId, ...(d.furtherLinkIds ?? [])]).sort();
        };
        const lost = async (assetId: string, state: string) => ((await (await getImpact(new NextRequest(`http://localhost/api/impact?assetId=${assetId}&state=${state}`))).json()) as { affected: Json[] }).affected.map((a) => [a.name, a.certain]);
        const taken = refused(409, /already linked to this IT asset in this environment/);

        it("are a place of their own, whether they name the environment or leave it to the asset", async () => {
          for (const environment of ["Prod", null]) {
            await clearDatabase(db);
            await db.delete(schema.connections);
            const { link, place } = await copy();
            const planned = await enter({ ...place, environment, architectureState: "To-Be", role: "Server" });
            assert.deepEqual(await places(), [["Prod", "To-Be", "Server", planned], ["Staging", "Both", null, link]]);
            assert.deepEqual([await lost(place.assetId, "As-Is"), await lost(place.assetId, "To-Be")], [[["Shop", false]], [["Shop", true]]], "only the staging copy runs there today");
            await assert.rejects(enter({ ...place, environment }), taken);
          }
        });

        it("are refused when nothing says any more that the entry is about the staging copy", async () => {
          const { id, link, place } = await copy();
          await deleteConnection(db, id);
          assert.deepEqual(await places(), [["Prod", "Both", "Runs here (staging)", link]]);
          await assert.rejects(enter(place), (error) => taken(toApiError(error)));
        });

        it("are refused for the staging copy, which has an entry already", async () => {
          const { link, place } = await copy();
          await assert.rejects(enter({ ...place, environment: "Staging" }), taken);
          const lab = await enter({ ...place, environment: "Dev" });
          await assert.rejects(updateRecord(db, "applicationAsset", lab, { environment: "Staging" }, ana), taken);
          await updateRecord(db, "applicationAsset", lab, { environment: null }, ana);
          assert.deepEqual(await places(), [["Prod", "Both", null, lab], ["Staging", "Both", null, link]]);
        });

        it("come back when they are restored", async () => {
          const { id, link, place } = await copy();
          await deleteRecord(db, "applicationAsset", link, ana);
          const general = await enter(place);
          await deleteRecord(db, "applicationAsset", general, ana);
          await apply(id);
          const { entries } = await listHistory(db, parseHistoryQuery([["record", general], ["action", "delete"]]));
          await restoreRecord(db, entries[0].id, ana);
          assert.deepEqual((await places()).map(([environment, , , linkId]) => [environment, linkId === general]), [["Prod", true], ["Staging", false]]);
        });

        it("leave it a staging copy when somebody changes the role", async () => {
          const { link, place } = await copy();
          await updateRecord(db, "applicationAsset", link, { address: "staging.example.com" }, ana);
          assert.deepEqual((await stored()).map((l) => l.environment), [null], "nothing is stored as long as the connection knows it");
          await updateRecord(db, "applicationAsset", link, { role: "Application server" }, ana);
          assert.deepEqual([await places(), await lost(place.assetId, "As-Is")], [[["Staging", "Both", "Application server", link]], [["Shop", false]]]);
        });

        it("mean the asset when somebody says so", async () => {
          const { link } = await copy();
          await updateRecord(db, "applicationAsset", link, { role: "Application server", environment: null }, ana);
          assert.deepEqual(await places(), [["Prod", "Both", "Application server", link], ["Staging", "Both", null, undefined]]);
        });

        it("leave it a staging copy when an import changes the role", async () => {
          const { link, place } = await copy();
          const importLinks = (...rows: Json[]) => importData(db, readCollections({ "application-assets": rows }), { mode: "merge" }, ana);
          assert.equal((await importLinks({ ...place, id: link, environment: "", role: "Runs here (staging)" })).summary.applicationAsset!.unchanged, 1);
          const prod = await enter({ ...place, environment: "Prod" });
          assert.deepEqual((await importLinks({ ...place, id: link, environment: "", role: "Application server" })).errors, [], "it does not meet the entry for production");
          assert.deepEqual(await places(), [["Prod", "Both", null, prod], ["Staging", "Both", "Application server", link]]);
        });

        it("become production when an import leaves the environment empty, however often", async () => {
          const { link, place } = await copy();
          for (const outcome of ["created", "unchanged"] as const) {
            const { errors, summary } = await importData(db, readCollections({ "application-assets": [{ ...place, environment: "", role: "Application server", architectureState: "To-Be" }] }), { mode: "merge" }, ana);
            assert.deepEqual([errors, summary.applicationAsset![outcome]], [[], 1]);
            const [prod, staging] = await places();
            assert.deepEqual([prod.slice(0, 3), staging], [["Prod", "To-Be", "Application server"], ["Staging", "Both", null, link]]);
          }
          // Without the column, the row means the one link there is.
          await deleteRecord(db, "applicationAsset", (await places())[0][3] as string, ana);
          await importData(db, readCollections({ "application-assets": [{ ...place, role: "Preview" }] }), { mode: "merge" }, ana);
          assert.deepEqual(await places(), [["Staging", "Both", "Preview", link]]);
        });

        it("change its entry when an import names the staging copy", async () => {
          const { link, place } = await copy();
          await importData(db, readCollections({ "application-assets": [{ ...place, environment: "Staging", role: "Preview" }] }), { mode: "merge" }, ana);
          assert.deepEqual(await places(), [["Staging", "Both", "Preview", link]]);
        });
      });

      it("say when only a database runs there", async () => {
        const id = await add();
        const [shop, host] = [await app("Shop"), await asset("host")];
        show(server("s", "host"), item("d", "shop-db", { kind: "database", facts: { Project: "Shop / production" }, runsOn: ["s"] }));
        await read(id);
        await linkTo(id, { d: shop, s: host });
        await apply(id);
        assert.deepEqual((await stored()).map((l) => l.role), ["Runs here as a database (production)"]);
      });
    });

    it("keeps a link until the last item that justifies it is gone", async () => {
      const id = await add();
      const [shop, host] = [await app("Shop"), await asset("host")];
      const [s, a, b, z] = [server("s", "host"), item("a", "web", { facts: { Project: "Shop" }, technologies: [next16], runsOn: ["s"] }), item("b", "worker", { technologies: [next16], runsOn: ["s"] }), item("z", "z")];
      show(s, a, b, z);
      await read(id);
      await linkTo(id, { s: host, a: shop, b: shop });
      await apply(id);
      assert.deepEqual((await records("applicationAsset")).map((l) => l.role), ["Runs here"]);
      show(s, b, z);
      await read(id);
      assert.deepEqual(await apply(id), []);
      show(s, z);
      await read(id);
      assert.deepEqual(await apply(id), ["Shop no longer runs on host", "Shop no longer uses Next.js 16"].sort().reverse());
      assert.deepEqual([await links(), (await records("application")).length, (await records("asset")).length, (await records("technology")).length], [[], 1, 1, 1], "the records stay");
    });

    it("keeps a link that another connection justifies", async () => {
      const [first, second] = [await add(), await add({ name: "Second" })];
      const shop = await app("Shop");
      show(item("a", "shop", { technologies: [next16] }), item("z", "z"));
      await read(first);
      await linkTo(first, { a: shop });
      await apply(first);
      await read(second);
      await linkTo(second, { a: shop });
      assert.deepEqual(await planned(second), [], "so nobody would click there");
      show(item("z", "z"));
      await read(first);
      assert.deepEqual([await apply(first), await links()], [[], ["Shop → Next.js 16"]]);
      await read(second);
      assert.deepEqual([await apply(second), await links()], [["Shop no longer uses Next.js 16"], []]);
    });

    it("does only its own work", async () => {
      const [first, second] = [await add(), await add({ name: "Second" })];
      const [shop, host] = [await app("Shop"), await asset("host")];
      await technology("Next.js", "16");
      show(server("s", "host", { operatingSystem: ubuntu("24.04") }), item("a", "shop", { technologies: [next16, postgres], runsOn: ["s"] }));
      await read(second);
      await linkTo(second, { a: shop, s: host });
      show(item("b", "blog", { runsOn: ["s"] }));
      await read(first);
      await linkTo(first, { b: shop });
      assert.deepEqual(await planned(first), [], "servers are those of the same connection");
      assert.equal((await planned(second)).length, 7);
    });

    it("passes a link on when another item takes over", async () => {
      const id = await add();
      const shop = await app("Shop");
      show(item("a", "old", { technologies: [next16] }));
      await read(id);
      await linkTo(id, { a: shop });
      await apply(id);
      show(item("b", "new", { technologies: [next16] }));
      await read(id);
      await linkTo(id, { b: shop });
      assert.deepEqual([await apply(id), await links()], [[], ["Shop → Next.js 16"]]);
      show(item("b", "new"));
      await read(id);
      assert.deepEqual([await apply(id), await links()], [["Shop no longer uses Next.js 16"], []]);
    });

    it("puts together what several items know about a new technology", async () => {
      const id = await add();
      show(item("a", "shop", { technologies: [{ ...next16, eolDate: null }] }), item("b", "shop", { technologies: [next16] }));
      await read(id);
      const shop = await app("Shop");
      await linkTo(id, { a: shop, b: shop });
      assert.deepEqual(await apply(id), ["Next.js 16 is added to the technologies", "Shop uses Next.js 16"]);
      assert.equal((await records("technology"))[0].eolDate, "2027-01-01");
      assert.deepEqual(await apply(id), []);
    });

    it("moves links when a decision changes", async () => {
      const id = await add();
      const [shop, blog] = [await app("Shop"), await app("Blog")];
      show(item("a", "shop", { technologies: [next16] }));
      const [{ id: itemId }] = (await read(id)).items;
      await linkTo(id, { a: shop });
      await apply(id);
      await linkTo(id, { a: blog });
      assert.deepEqual(await links(), ["Shop → Next.js 16"], "nothing changes before it is applied");
      assert.deepEqual(await apply(id), ["Blog uses Next.js 16", "Shop no longer uses Next.js 16"]);
      for (const decision of ["ignored", "new"] as const) {
        await linkTo(id, { a: shop });
        await apply(id);
        await decide(db, id, [{ itemId, decision }], ana);
        assert.deepEqual([await apply(id), await links()], [["Shop no longer uses Next.js 16"], []], decision);
      }
    });

    it("updates the version of an operating system, but no entry that says something else", async () => {
      const id = await add();
      const report = async (cycle: string) => {
        show(server("s", "host", { operatingSystem: ubuntu(cycle) }));
        await read(id);
      };
      const host = await asset("host");
      const current = async () => {
        const [{ operatingSystemId }] = await records("asset");
        const found = (await records("technology")).find((t) => t.id === operatingSystemId);
        return found ? `${found.name} ${found.version}` : null;
      };
      await report("22.04");
      await linkTo(id, { s: host });
      assert.deepEqual([await current(), await apply(id), await current()], [null, ["Ubuntu 22.04 is added to the technologies", "host runs Ubuntu 22.04"], "Ubuntu 22.04"]);
      await report("24.04");
      assert.deepEqual([await apply(id), await current()], [["Ubuntu 24.04 is added to the technologies", "host runs Ubuntu 24.04 instead of Ubuntu 22.04"], "Ubuntu 24.04"]);

      await updateRecord(db, "asset", host, { operatingSystemId: await technology("Debian", "12", { eolProduct: "debian" }) }, ana);
      const { plan } = await connectionDetails(db, id);
      assert.deepEqual(plan, { changes: [], notes: [{ itemId: plan.notes[0].itemId, text: "host is recorded with Debian 12, but the source reports Ubuntu 24.04" }] });
      assert.deepEqual([await apply(id), await current()], [[], "Debian 12"]);

      await updateRecord(db, "asset", host, { operatingSystemId: await technology("Ubuntu", "24.04 LTS") }, ana);
      assert.deepEqual((await apply(id)).filter((text) => text.startsWith("host")), [], "the same release under the name somebody gave it");
      assert.deepEqual([await current(), (await connectionDetails(db, id)).plan], ["Ubuntu 24.04 LTS", { changes: [], notes: [] }]);

      await updateRecord(db, "asset", host, { operatingSystemId: await technology("Ubuntu LTS", "24.04") }, ana);
      await apply(id);
      assert.deepEqual([await current(), (await connectionDetails(db, id)).plan], ["Ubuntu LTS 24.04", { changes: [], notes: [] }], "the same system under another name");
    });

    it("only points out an operating system that is older than the recorded one", async () => {
      const [first, second] = [await add(), await add({ name: "Second" })];
      const host = await asset("host", { operatingSystemId: await technology("Ubuntu", "24.04 LTS", { eolProduct: "ubuntu" }) });
      for (const [id, cycle] of [[first, "22.04"], [second, "26.04"]] as const) {
        show(server("s", "host", { operatingSystem: ubuntu(cycle) }));
        await read(id);
        await linkTo(id, { s: host });
      }
      const older = async () => (await connectionDetails(db, first)).plan.notes.map((note) => note.text);
      assert.deepEqual([await apply(first), await older()], [[], ["host is recorded with Ubuntu 24.04 LTS, but the source reports Ubuntu 22.04"]]);
      assert.deepEqual(await apply(second), ["Ubuntu 26.04 is added to the technologies", "host runs Ubuntu 26.04 instead of Ubuntu 24.04 LTS"]);
      assert.deepEqual([await apply(first), await older(), await apply(second)], [[], ["host is recorded with Ubuntu 26.04, but the source reports Ubuntu 22.04"], []], "two sources do not take turns");
    });

    it("does not swing between two servers that stand for one asset", async () => {
      const id = await add();
      show(server("s1", "node 1", { operatingSystem: ubuntu("22.04") }), server("s2", "node 2", { operatingSystem: ubuntu("24.04") }));
      await read(id);
      const cluster = await asset("cluster");
      await linkTo(id, { s1: cluster, s2: cluster });
      assert.equal((await apply(id)).length, 2);
      assert.deepEqual(await planned(id), []);
      await updateRecord(db, "asset", cluster, { operatingSystemId: await technology("Ubuntu", "24.04", { eolProduct: "ubuntu", eolCycle: "24.04", releaseDate: "2024-01-01", eolDate: "2027-01-01" }) }, ana);
      assert.deepEqual(await planned(id), [], "one of them runs what is recorded");
    });

    it("survives clearing all data and a replace import", async () => {
      const id = await add();
      show(item("a", "shop", { technologies: [next15] }));
      await read(id);
      await linkTo(id, { a: await app("Shop") });
      await apply(id);
      const backup = JSON.parse(JSON.stringify(await exportSnapshot(db)));
      await withChanges(db, ana, async (tx, changes) => {
        await clearDatabase(tx);
        changes.push({ action: "clear", key: null, counts: {} });
      }, { exclusive: true });
      assert.deepEqual([(await getConnection(db, id)).items, await apply(id)], [{ new: 1, linked: 0, ignored: 0, missing: 0 }, []]);

      const report = await importData(db, readCollections(backup), { mode: "replace", dryRun: false }, ana);
      assert.ok(report.applied);
      assert.deepEqual([(await getConnection(db, id)).items.linked, await planned(id)], [1, []]);
      show(item("a", "shop", { technologies: [next16] }));
      await read(id);
      await apply(id);
      assert.deepEqual(await links(), ["Shop → Next.js 16"], "it still knows which link was its own");
    });

    it("leaves the records when the connection is deleted", async () => {
      const id = await add();
      show(item("a", "shop", { technologies: [next16] }));
      await read(id);
      await linkTo(id, { a: await app("Shop") });
      await apply(id);
      await deleteConnection(db, id);
      assert.deepEqual([await links(), await db.$count(schema.connectionItems), await db.$count(schema.connectionLinks)], [["Shop → Next.js 16"], 0, 0]);
      await assert.rejects(deleteConnection(db, id), refused(404, /not found/));
      for (const work of [read, apply, planned, () => decide(db, id, [{ itemId: id, decision: "ignored" }], ana)]) await assert.rejects(work(id), refused(404, /not found/));
    });
  });

  describe("daily run", () => {
    const yesterday = (id: string) => db.update(schema.connections).set({ lastStartedAt: sql`now() - interval '25 hours'` }).where(eq(schema.connections.id, id));
    const quietly = async (work: () => Promise<unknown>) => {
      const { error, info } = console;
      const logged: string[] = [];
      console.error = console.info = (...args: unknown[]) => void logged.push(args.join(" "));
      try {
        await work();
      } finally {
        Object.assign(console, { error, info });
      }
      return logged;
    };

    it("reads automatic connections once a day and applies the changes under the name of the connection", async () => {
      const id = await add({ automatic: true });
      const manual = await add({ name: "By hand" });
      const reads: string[] = [];
      const counting: Reader = (...args) => {
        reads.push(args[1].url);
        return reader(...args);
      };
      show(item("a", "shop", { technologies: [next15] }));
      await quietly(() => syncDueConnections(db, counting));
      assert.deepEqual([reads.length, (await getConnection(db, manual)).lastReadAt, await links()], [1, null, []], "undecided items change nothing");
      await quietly(() => syncDueConnections(db, counting));
      assert.equal(reads.length, 1, "not due yet");

      await linkTo(id, { a: await app("Shop") });
      await yesterday(id);
      const logged = await quietly(() => Promise.all([syncDueConnections(db, counting), syncDueConnections(db, counting)]));
      assert.equal(reads.length, 2, "two replicas read it once");
      assert.deepEqual(await links(), ["Shop → Next.js 15"]);
      assert.deepEqual(logged, ['[horizon-ea] Connection "Main": 2 changes applied.']);
      const { entries } = await listHistory(db, parseHistoryQuery([["collection", "application-technologies"]]));
      assert.deepEqual([entries[0].by, entries[0].source], ['Connection "Main"', "connection"]);
    });

    it("applies what somebody else has read, although no read is due", async () => {
      const [id, manual] = [await add({ automatic: true }), await add({ name: "By hand" })];
      const [shop, blog] = [await app("Shop"), await app("Blog")];
      const sync = () => quietly(() => syncDueConnections(db, () => assert.fail("read again")));
      for (const technologies of [[next15], [next16]]) {
        show(item("a", "shop", { technologies }));
        await read(id);
        await read(manual);
        await linkTo(id, { a: shop });
        await linkTo(manual, { a: blog });
        await sync();
        assert.deepEqual(await links(), [`Shop → Next.js ${technologies[0].cycle}`]);
      }
      const before = await history();
      assert.deepEqual([await sync(), await history()], [[], before]);
    });

    it("says once that the changes cannot be applied, and only as long as it is true", async () => {
      const id = await add({ automatic: true });
      source = { items: [item("a", "shop", { technologies: [{ ...next16, category: "Nonsense" as "Framework" }] })], problems: [{ externalId: "acme/blog", message: "Not found" }] };
      await read(id);
      await linkTo(id, { a: await app("Shop") });
      const problems = async () => (await getConnection(db, id)).problems;
      for (let hour = 0; hour < 3; hour++) {
        assert.match((await quietly(() => syncDueConnections(db, reader))).join(), /could not be applied/);
        assert.deepEqual(await problems(), ["acme/blog: Not found", "The changes could not be applied: Validation failed"]);
      }

      // A read by hand is running, which the empty list of problems shows.
      await db.update(schema.connections).set({ lastStartedAt: sql`now()`, problems: [] });
      await quietly(() => syncDueConnections(db, reader));
      assert.deepEqual(await problems(), []);
      await assert.rejects(read(id), refused(409, /being read right now/));

      await db.update(schema.connections).set({ lastReadAt: sql`now()` });
      await quietly(() => syncDueConnections(db, reader));
      assert.equal((await problems()).length, 1);
      await technology("Next.js", "16");
      await quietly(() => syncDueConnections(db, reader));
      assert.deepEqual([await problems(), await links()], [[], ["Shop → Next.js 16"]]);
    });

    it("notes a failure with the connection and in the log, and goes on with the next one", async () => {
      const [bad, good] = [await add({ automatic: true, name: "Bad", url: "https://bad.example.com" }), await add({ automatic: true, name: "Good" })];
      show(item("a", "shop"));
      const logged = await quietly(() =>
        syncDueConnections(db, async (kind, settings) => {
          if (settings.url.includes("bad")) throw new Error(`The token ${settings.token} was refused`);
          return reader(kind, settings);
        }),
      );
      assert.deepEqual((await getConnection(db, bad)).problems, ["The token … was refused"]);
      assert.deepEqual(logged, ['[horizon-ea] Connection "Bad" could not be read: The token … was refused']);
      assert.ok((await getConnection(db, good)).lastReadAt);
    });
  });

  describe("REST API", () => {
    const call = async (handler: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>, method: string, { id = "", token, body }: { id?: string; token?: string; body?: unknown } = {}) => {
      const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) };
      const res = await handler(new Request("http://localhost/api/connections", { method, headers, body: body ? JSON.stringify(body) : undefined }), { params: Promise.resolve({ id }) });
      return { status: res.status, body: res.status === 204 ? null : await res.json() };
    };
    const NEW = { kind: "coolify", name: "Main", url: "https://coolify.example.com", token: TOKEN };

    it("lets admins manage connections, editors use them and viewers see nothing", async () => {
      const token = async (role: "viewer" | "editor" | "admin") => (await createToken(db, { name: role, role }, ana)).token;
      const [viewer, editor, admin] = [await token("viewer"), await token("editor"), await token("admin")];
      assert.equal((await call(collection.POST, "POST", { token: editor, body: NEW })).status, 403);
      const created = await call(collection.POST, "POST", { token: admin, body: NEW });
      assert.equal(created.status, 201);
      const { id } = created.body;
      show(item("a", "shop"));
      const { items } = await read(id);
      const decisions = { decisions: [{ itemId: items[0].id, decision: "ignored" }] };
      const calls: [string, () => ReturnType<typeof call>, number][] = [];
      const as = (role: string, given: string, manage: number, use: number) =>
        calls.push(
          [`${role} list`, () => call(collection.GET, "GET", { token: given }), use],
          [`${role} get`, () => call(single.GET, "GET", { id, token: given }), use],
          [`${role} items`, () => call(itemsRoute.GET, "GET", { id, token: given }), use],
          [`${role} decide`, () => call(itemsRoute.PUT, "PUT", { id, token: given, body: decisions }), use],
          [`${role} apply`, () => call(applyRoute.POST, "POST", { id, token: given }), use],
          [`${role} change`, () => call(single.PATCH, "PATCH", { id, token: given, body: { name: "Main" } }), manage],
        );
      as("viewer", viewer, 403, 403);
      as("editor", editor, 403, 200);
      as("admin", admin, 200, 200);
      for (const [name, run, status] of calls) {
        const answer = await run();
        assert.equal(answer.status, status, name);
        assert.ok(!JSON.stringify(answer.body).includes(TOKEN), name);
      }
      assert.equal((await call(readRoute.POST, "POST", { id, token: viewer })).status, 403);
      await db.update(schema.connections).set({ lastStartedAt: sql`now()`, lastReadAt: null, problems: [] });
      assert.equal((await call(readRoute.POST, "POST", { id, token: editor })).status, 409, "an editor may read, but not twice at a time");
      for (const [given, status] of [[viewer, 403], [editor, 403], [admin, 204], [admin, 404]] as const) assert.equal((await call(single.DELETE, "DELETE", { id, token: given })).status, status);
    });

    it("answers as documented", async () => {
      const document = JSON.parse(JSON.stringify(openApiDocument()));
      const inline = (node: unknown): unknown =>
        Array.isArray(node) ? node.map(inline) : node && typeof node === "object" ? ("$ref" in node ? inline(document.components.schemas[String(node.$ref).split("/").at(-1)!]) : Object.fromEntries(Object.entries(node).map(([k, v]) => [k, inline(v)]))) : node;
      const strict = (node: unknown): unknown =>
        Array.isArray(node) ? node.map(strict) : node && typeof node === "object" ? { ...Object.fromEntries(Object.entries(node).map(([k, v]) => [k, strict(v)])), ...("required" in node && "properties" in node ? { additionalProperties: false } : {}) } : node;
      const matches = (path: string, method: string, body: unknown) => {
        const [response] = Object.entries(document.paths[path][method].responses as Json).filter(([status]) => /^2/.test(status)).map(([, r]) => r as { content: Record<string, { schema: unknown }> });
        const parsed = z.fromJSONSchema(strict(inline(response.content["application/json"].schema)) as never).safeParse(body);
        assert.ok(parsed.success, `${method} ${path}: ${parsed.error && z.prettifyError(parsed.error)}`);
      };
      const created = await call(collection.POST, "POST", { body: NEW });
      matches("/api/connections", "post", created.body);
      const { id } = created.body;
      await app("Shop");
      const debian = await technology("Debian", "12");
      const host = await asset("host", { operatingSystemId: debian });
      show(item("a", "shop-dev", { url: "https://coolify.example.com/a", facts: { Project: "Shop / dev" }, technologies: [next16], unresolved: [{ name: "x", version: null, source: "Docker image", reason: "Unknown" }] }), server("s", "host", { operatingSystem: ubuntu("24.04") }));
      await read(id);
      matches("/api/connections/{id}/items", "get", (await call(itemsRoute.GET, "GET", { id })).body);
      const { items } = (await call(itemsRoute.GET, "GET", { id })).body as { items: ItemView[] };
      const body = { decisions: items.map((i) => ({ itemId: i.id, decision: "linked", recordId: i.kind === "server" ? host : i.suggestion!.id })) };
      const decided = await call(itemsRoute.PUT, "PUT", { id, body });
      matches("/api/connections/{id}/items", "put", decided.body);
      assert.deepEqual([decided.body.plan.changes.length, decided.body.plan.notes.length], [2, 1]);
      const applied = await call(applyRoute.POST, "POST", { id });
      matches("/api/connections/{id}/apply", "post", applied.body);
      assert.equal(applied.body.applied.length, 2);
      matches("/api/connections", "get", (await call(collection.GET, "GET")).body);
      matches("/api/connections/{id}", "get", (await call(single.GET, "GET", { id })).body);
      matches("/api/connections/{id}", "patch", (await call(single.PATCH, "PATCH", { id, body: { automatic: true } })).body);
    });
  });
});
