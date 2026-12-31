import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "true";
delete process.env.DATABASE_URL;

const { getDb } = await import("../src/lib/db/client");
const { createRecord } = await import("../src/lib/api/records");
const { collectionHandlers } = await import("../src/lib/api/crud");
const { fieldsOf } = await import("../src/lib/api/query");
const { RESOURCES } = await import("../src/lib/api/resources");
const { SYSTEM } = await import("../src/lib/auth/principal");
const schema = await import("../src/lib/db/schema");
import type { ResourceKey } from "../src/lib/api/resources";

type Row = Record<string, string | number | null>;

async function list(key: ResourceKey, query = "") {
  const { slug } = RESOURCES[key];
  const res = await collectionHandlers(key).GET(new NextRequest(`http://localhost/api/${slug}${query && `?${query}`}`));
  const body = await res.json();
  return { status: res.status, rows: body as Row[], error: body as { error: string; issues: Record<string, string> }, total: Number(res.headers.get("x-total-count")), link: res.headers.get("link") };
}
const names = async (key: ResourceKey, query: string) => (await list(key, query)).rows.map((row) => row.name);

/** The query must be refused, and the answer must name exactly these parameters. */
async function refuses(key: ResourceKey, query: string, ...parameters: string[]) {
  const { status, error } = await list(key, query);
  assert.equal(status, 400, query);
  assert.deepEqual(Object.keys(error.issues), parameters, query);
  for (const name of parameters) assert.ok(error.error.includes(name), error.error);
  return Object.values(error.issues);
}

describe("list endpoints", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  before(async () => {
    db = await getDb();
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  it("returns everything as a plain array without parameters", async () => {
    for (const key of Object.keys(RESOURCES) as ResourceKey[]) {
      const { status, rows, total, link } = await list(key);
      const stored = await db.$count(RESOURCES[key].table);
      assert.deepEqual([status, rows.length, total, link], [200, stored, stored, null], key);
      if (rows.length) assert.deepEqual(Object.keys(rows[0]), fieldsOf(key).map((field) => field.name), key);
    }
  });

  describe("paging and sorting", () => {
    it("reaches every row exactly once by following the next link, also when the sort key repeats", async () => {
      const seen: unknown[] = [];
      let query: string | undefined = "limit=7&sort=criticality&lifecycleStatus=Active&lifecycleStatus=Phase-Out&lifecycleStatus=Planned";
      const { total } = await list("application", query);
      for (let page = 0; query; page++) {
        assert.ok(page < 10, "the links end");
        const res = await list("application", query);
        assert.equal(res.total, total);
        seen.push(...res.rows.map((row) => row.id));
        query = /<\/api\/applications\?([^>]*)>; rel="next"/.exec(res.link ?? "")?.[1];
      }
      assert.deepEqual([seen.length, new Set(seen).size], [total, total]);
      assert.equal(total, 30);
    });

    it("links back to the first and the previous page", async () => {
      const { link } = await list("application", "q=a&offset=10&limit=4");
      assert.equal(link, '</api/applications?q=a&offset=0&limit=4>; rel="first", </api/applications?q=a&offset=6&limit=4>; rel="prev", </api/applications?q=a&offset=14&limit=4>; rel="next"');
      const beyond = await list("application", "offset=500&limit=10");
      assert.deepEqual([beyond.rows, beyond.total], [[], 31]);
      assert.match(beyond.link!, /offset=21&limit=10>; rel="prev"$/);
      assert.equal((await list("application", "limit=31")).link, null);
      assert.equal((await list("application", "offset=29")).rows.length, 2);
    });

    it("sorts by several fields, descending with a minus, and puts missing values last", async () => {
      const { rows } = await list("technology", "sort=-eolDate,name");
      const dates = rows.map((row) => row.eolDate as string | null);
      const known = dates.filter((date) => date !== null);
      assert.ok(known.length < dates.length);
      assert.deepEqual(dates, [...known.toSorted().reverse(), ...Array(dates.length - known.length).fill(null)]);
      assert.equal((await list("technology", "sort=eolDate")).rows.at(-1)!.eolDate, null);

      const apps = (await list("application", "sort=criticality&sort=-name")).rows;
      assert.deepEqual(apps.map((a) => a.criticality), apps.map((a) => a.criticality).toSorted());
      const first = apps.filter((a) => a.criticality === "Tier 1").map((a) => a.id);
      const expected = (await list("application", "criticality=Tier 1&sort=name")).rows.map((a) => a.id).reverse();
      assert.deepEqual(first, expected);
    });
  });

  describe("filters", () => {
    it("reads values as loosely as a record and takes repeated ones as alternatives", async () => {
      const exact = await names("application", "criticality=Tier%201");
      assert.ok(exact.length > 0);
      assert.deepEqual(await names("application", "criticality=tier1"), exact);
      const either = await list("application", "criticality=tier1&criticality=TIER-3");
      assert.deepEqual(new Set(either.rows.map((a) => a.criticality)), new Set(["Tier 1", "Tier 3"]));
      assert.ok((await list("technology", "eolDate=12.01.2027")).rows.every((t) => t.eolDate === "2027-01-12"));
      assert.equal((await list("initiative", "budget=1%20600%20000")).rows.length, 1);
    });

    it("compares dates and numbers", async () => {
      const { rows, total } = await list("technology", "eolDate[lte]=2027-06-30&eolDate[gt]=2027-01-12");
      assert.ok(total > 0);
      assert.ok(rows.every((t) => String(t.eolDate) > "2027-01-12" && String(t.eolDate) <= "2027-06-30"));
      const all = (await list("technology")).rows.filter((t) => t.eolDate && t.eolDate <= "2027-06-30");
      assert.equal((await list("technology", "eolDate%5Blte%5D=2027-06-30")).total, all.length);
      assert.ok((await list("initiative", "budget[gte]=1000000&budget[lt]=2000000")).rows.every((i) => Number(i.budget) >= 1e6 && Number(i.budget) < 2e6));
    });

    it("finds missing values", async () => {
      const all = (await list("application")).rows;
      const without = await list("application", "plannedEolDate[empty]=true");
      assert.equal(without.total, all.filter((a) => a.plannedEolDate === null).length);
      assert.equal((await list("application", "plannedEolDate[empty]=false")).total, all.length - without.total);
      const tech = await createRecord(db, "technology", { name: "Unversioned", category: "Middleware" }, SYSTEM);
      assert.deepEqual((await list("technology", "version[empty]=true&q=unversioned")).rows.map((t) => t.id), [tech.id], "an empty text counts as missing");
    });

    it("takes % and _ in a search literally", async () => {
      await createRecord(db, "application", { name: "100% Green_IT \\ Reports", businessDomain: "Corporate Services" }, SYSTEM);
      for (const [text, hits] of [["100%", 1], ["%", 1], ["n_i", 1], ["_", 1], ["\\", 1], ["green", 1], ["S_P", 0]] as const) {
        assert.equal((await list("application", `q=${encodeURIComponent(text)}`)).total, hits, text);
      }
      assert.equal((await list("application", "q=")).total, 32);
    });

    it("filters by id, revision and time, with a date standing for the whole day", async () => {
      const [app, other] = (await list("application", "sort=name&limit=2")).rows;
      assert.deepEqual((await list("application", `id=${app.id}`)).rows, [app]);
      assert.equal((await list("application", "revision[gt]=1")).total, 0);
      // Stored with microseconds, returned with milliseconds.
      const at = (time: string, id: unknown) => db.update(schema.applications).set({ updatedAt: sql`${time}::timestamptz` }).where(eq(schema.applications.id, String(id)));
      await at("2031-03-05 23:59:59.123456Z", app.id);
      await at("2031-03-06 00:00:00.000001Z", other.id);
      const found = async (query: string) => (await list("application", `sort=updatedAt&${query}`)).rows.map((row) => row.id);
      assert.deepEqual(await found("updatedAt=2031-03-05"), [app.id]);
      assert.deepEqual(await found("updatedAt[gte]=2031-03-05"), [app.id, other.id]);
      assert.deepEqual(await found("updatedAt[gt]=2031-03-05"), [other.id]);
      assert.equal((await list("application", "updatedAt[lte]=2031-03-05")).total, 31);
      assert.equal((await list("application", "updatedAt[lt]=2031-03-05")).total, 30);
      assert.deepEqual(await found("updatedAt=2031-03-05T23:59:59.123Z"), [app.id], "the value of the response finds the record");
      assert.deepEqual(await found("updatedAt[gt]=2031-03-05T23:59:59.123Z"), [other.id], "and leads past it");
      assert.deepEqual(await found("updatedAt[gte]=2031-03-06T01:00:00%2B01:00"), [other.id]);
      assert.equal((await list("application", "updatedAt[lte]=9999-12-31")).total, 32);
    });
  });

  it("names unknown parameters and values that cannot be right", async () => {
    const [unknown] = await refuses("application", "lifecyclestatus=Active", "lifecyclestatus");
    assert.match(unknown, /^Unknown parameter.*\blifecycleStatus\b/);
    await refuses("application", "criticality=Tier%209&limit=0&nme=x&sort=age", "criticality", "limit", "nme", "sort");
    await refuses("application", "constructor=1&toString=1", "constructor", "toString");
    await refuses("applicationTechnology", "q=java", "q");
    for (const query of ["limit=ten", "limit=-1", "limit=1.5", "limit=", "limit=5&limit=6", "limit=99999999999"]) await refuses("application", query, "limit");
    for (const query of ["offset=-1", "offset=1e3"]) await refuses("application", query, "offset");
    for (const query of ["sort=", "sort=name,", "sort=--name", "sort=a%0Ab"]) await refuses("application", query, "sort");
    for (const query of ["owner=", "criticality=%20"]) assert.match((await refuses("application", query, query.split("=")[0]))[0], /\[empty\]=true/);
    for (const query of ["id=1", "createdAt=yesterday", "createdAt=2027-02-30", "createdAt=2027-02-01T10:00:00", "revision=x", "goLiveDate=2027-13-01", "name=%00"])
      await refuses("application", query, query.split("=")[0]);
    await refuses("application", "goLiveDate[lte]=soon", "goLiveDate[lte]");
    await refuses("application", "goLiveDate[before]=2027-01-01", "goLiveDate[before]");
    await refuses("application", "goLiveDate[]=2027-01-01", "goLiveDate[]");
    await refuses("application", "goLiveDate[gt]=2027-01-01&goLiveDate[gt]=2028-01-01", "goLiveDate[gt]");
    await refuses("application", "name[lte]=M", "name[lte]");
    await refuses("application", "owner[empty]=maybe", "owner[empty]");
    await refuses("interface", "sourceApplicationId=SAP", "sourceApplicationId");
  });
});
