import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { asc, eq } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
for (const name of ["DATABASE_URL", "ALLOW_DEMO_RESET", "ALLOW_REPLACE_IMPORT", "BASIC_AUTH_PASSWORD"]) delete process.env[name];

const { getDb } = await import("../src/lib/db/client");
const { clearDatabase } = await import("../src/lib/db/collections");
const { seedDatabase } = await import("../src/lib/db/seed");
const { seedInitiatives } = await import("../src/lib/db/seed-data");
const { RESOURCES } = await import("../src/lib/api/resources");
const { createRecord, updateRecord } = await import("../src/lib/api/records");
const { hasUniqueKey } = await import("../src/lib/import-plan");
const { exportRows, exportSnapshot, importData, readCollections, readCsv, toCsv } = await import("../src/lib/import-export");
const { parseCsv } = await import("../src/lib/csv");
const { demoResetAllowed, envSwitch, replaceImportAllowed } = await import("../src/lib/env");
const { MAX_IMPORT_BYTES } = await import("../src/lib/import-limit");
const { SYSTEM } = await import("../src/lib/auth/principal");
const schema = await import("../src/lib/db/schema");
const { POST: importRoute } = await import("../src/app/api/import/route");
const { POST: demoRoute } = await import("../src/app/api/demo-data/route");
const nextConfig = (await import("../next.config")).default;
import type { ResourceKey } from "../src/lib/api/resources";
import type { ImportFile } from "../src/lib/import-plan";

type Json = Record<string, unknown>;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const app = (name: string, more: Json = {}) => ({ name, businessDomain: "Sales", ...more });

let db: Awaited<ReturnType<typeof getDb>>;
before(async () => {
  db = await getDb();
});
after(async () => {
  await (await globalThis.__horizonDb)?.close();
});

/** Checks the promise of the dry run: what it says is what the import does. */
async function run(file: ImportFile, mode: "merge" | "replace" = "merge") {
  const dry = await importData(db, file, { mode, dryRun: true }, SYSTEM);
  const real = await importData(db, file, { mode, confirmDelete: dry.deletes }, SYSTEM);
  assert.deepEqual({ ...real, dryRun: true, applied: false }, dry);
  assert.equal(real.applied, !real.errors.length);
  return real;
}
const importRecords = (collections: Json, mode?: "merge" | "replace") => run(readCollections(JSON.parse(JSON.stringify(collections))), mode);
const importCsv = (key: ResourceKey, text: string) => run(readCsv(key, text));
const problems = (report: { errors: { row: number; issues: Json }[] }) => report.errors.map((e) => [e.row, e.issues]);
const rowsOf = async (key: ResourceKey) => (await exportRows(db, key)).rows;
const namesById = async (key: ResourceKey) => Object.fromEntries((await rowsOf(key)).map((row) => [row.id, row.name]));

describe("switches", () => {
  it("are on only for true, and off by default on a real database", () => {
    const value = process.env as Json;
    for (const [text, expected] of [["true", true], ["TRUE", true], [" True ", true], ["false", false], ["False", false], ["0", false], ["no", false], ["1", false], ["yes", false]] as const) {
      value.ALLOW_DEMO_RESET = value.ALLOW_REPLACE_IMPORT = text;
      assert.deepEqual([demoResetAllowed(), replaceImportAllowed()], [expected, expected], text);
    }
    for (const unset of [undefined, "", " "]) {
      if (unset === undefined) delete value.ALLOW_DEMO_RESET;
      else value.ALLOW_DEMO_RESET = unset;
      assert.equal(demoResetAllowed(), true, "embedded database");
      value.DATABASE_URL = "postgres://nowhere";
      assert.equal(demoResetAllowed(), false, "PostgreSQL");
      delete value.DATABASE_URL;
    }
    value.ALLOW_DEMO_RESET = "false";
    value.ALLOW_REPLACE_IMPORT = "true";
    assert.deepEqual([demoResetAllowed(), replaceImportAllowed()], [false, true], "each has its own");
    delete value.ALLOW_DEMO_RESET;
    delete value.ALLOW_REPLACE_IMPORT;
    assert.equal(envSwitch("NOT_SET", false), false);
  });
});

describe("POST /api/import", () => {
  const post = (body: BodyInit | ReadableStream, options: { query?: string; type?: string; headers?: Record<string, string> } = {}) =>
    importRoute(
      new NextRequest(`http://localhost/api/import${options.query ?? ""}`, {
        method: "POST",
        body: body as BodyInit,
        headers: { ...(options.type === "" ? {} : { "content-type": options.type ?? "application/json" }), ...options.headers },
        ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
      } as never),
    );
  const upload = (content: BlobPart, name: string, fields: Record<string, string> = {}, query = "") => {
    const form = new FormData();
    form.set("file", new File([content], name));
    for (const [field, value] of Object.entries(fields)) form.set(field, value);
    return post(form, { type: "", query });
  };
  const count = async () => (await db.select().from(schema.applications)).length;

  before(async () => {
    await clearDatabase(db);
    await createRecord(db, "application", app("Keep"), SYSTEM);
    await createRecord(db, "application", app("Me"), SYSTEM);
  });

  it("refuses a replace import without records", async () => {
    for (const body of ['{"applications":[]}', '{"applications":[],"technologies":[]}']) {
      for (const query of ["?mode=replace", "?mode=replace&confirmDelete=2", "?mode=replace&dryRun=true"]) {
        const res = await post(body, { query });
        assert.equal(res.status, 422, query);
        assert.match((await res.json()).error, /no records/);
      }
    }
    assert.equal((await upload("name,businessDomain\n\n", "applications.csv", { mode: "replace", resource: "applications", confirmDelete: "2" })).status, 422);
    assert.equal(await count(), 2);
  });

  it("replaces only when the caller names the number of records to delete", async () => {
    const body = JSON.stringify({ applications: [app("New")] });
    const dry = await (await post(body, { query: "?mode=replace&dryRun=true" })).json();
    assert.deepEqual([dry.deletes, dry.applied, dry.summary.application.created], [2, false, 1]);
    for (const [query, status] of [["", 409], ["&confirmDelete=", 409], ["&confirmDelete=1", 409], ["&confirmDelete=0", 409], ["&confirmDelete=yes", 400]] as const) {
      const res = await post(body, { query: `?mode=replace${query}` });
      assert.equal(res.status, status, query);
      const answer = await res.json();
      if (status === 409) assert.deepEqual([answer.deletes, /confirmDelete=2/.test(answer.error)], [2, true]);
    }
    assert.equal(await count(), 2);
    assert.equal((await (await post(body, { query: "?mode=replace&confirmDelete=2" })).json()).applied, true);
    assert.deepEqual((await rowsOf("application")).map((r) => r.name), ["New"]);
    await clearDatabase(db);
    assert.equal((await post(body, { query: "?mode=replace" })).status, 200, "nothing to delete, nothing to confirm");
  });

  it("has its own switch for replace imports", async () => {
    const body = JSON.stringify({ applications: [app("New")] });
    process.env.ALLOW_REPLACE_IMPORT = "no";
    for (const query of ["?mode=replace&confirmDelete=1", "?mode=replace&dryRun=true"]) assert.equal((await post(body, { query })).status, 403);
    assert.equal((await post(body)).status, 200, "merging stays possible");
    delete process.env.ALLOW_REPLACE_IMPORT;
  });

  it("does not take an unclear option for a real import", async () => {
    const body = JSON.stringify({ applications: [app("Unclear")] });
    for (const query of ["?dryRun=1", "?dryRun=yes", "?dryRun=", "?mode=Replace", "?mode="]) assert.equal((await post(body, { query })).status, 400, query);
    const res = await upload(body, "data.json", {}, "?dryRun=true");
    assert.deepEqual([res.status, (await res.json()).applied], [200, false], "options in the URL count for uploads as well");
    assert.equal(await count(), 1);
  });

  it("refuses more than 20 MB with 413, before and while reading", async () => {
    const tooLong = async (res: Response) => {
      assert.equal(res.status, 413);
      assert.match((await res.json()).error, /20 MB/);
    };
    let read = 0;
    const endless = () =>
      new ReadableStream({
        pull(controller) {
          read += 1024 * 1024;
          controller.enqueue(new Uint8Array(1024 * 1024).fill(32));
        },
      }, { highWaterMark: 0 });
    await tooLong(await post(endless(), { headers: { "content-length": String(MAX_IMPORT_BYTES + 1) } }));
    assert.ok(read <= 1024 * 1024, `read ${read} bytes of a body that announces its size`);
    read = 0;
    await tooLong(await post(endless()));
    assert.ok(read <= MAX_IMPORT_BYTES + 2 * 1024 * 1024, `stopped after ${read} bytes`);
    await tooLong(await post(endless(), { type: "multipart/form-data; boundary=x" }));
    await tooLong(await upload(new Uint8Array(MAX_IMPORT_BYTES + 1), "big.json"));

    const limit = /^(\d+)mb$/.exec(String(nextConfig.experimental?.proxyClientMaxBodySize))!;
    assert.ok(Number(limit[1]) * 1024 * 1024 > MAX_IMPORT_BYTES + 1024 * 1024, "Next.js must not cut off a body that this limit still accepts");
  });

  it("answers damaged uploads with 400", async () => {
    const boundary = "multipart/form-data; boundary=x";
    // The form parser of Node.js 20 reports this one a second time outside of the request, which ends a test run but not the server.
    const oldParser = Number(process.versions.node.split(".")[0]) < 22;
    const cases: [string, Promise<Response>][] = [
      ...(oldParser ? [] : [["cut off", post('--x\r\nContent-Disposition: form-data; name="file"; filename="a.json"\r\n\r\n{"applic', { type: boundary })] as [string, Promise<Response>]]),
      ["no boundary", post("--x--", { type: "multipart/form-data" })],
      ["empty", post("", { type: boundary })],
      ["no file", post('--x\r\nContent-Disposition: form-data; name="mode"\r\n\r\nmerge\r\n--x--\r\n', { type: boundary })],
      ["not JSON", upload("{", "a.json")],
      ["not UTF-8", upload(new Uint8Array([110, 97, 109, 101, 10, 252]), "a.csv", { resource: "applications" })],
      ["unknown collection", upload("name\nA", "a.csv", { resource: "nope" })],
      ["a list", post("[]")],
    ];
    for (const [name, response] of cases) {
      const res = await response;
      assert.equal(res.status, 400, name);
      assert.ok((await res.json()).error, name);
    }
    assert.equal((await post("a=1", { type: "application/x-www-form-urlencoded" })).status, 415);
  });

  it("imports a 15 MB file completely", { timeout: 60_000 }, async () => {
    await clearDatabase(db);
    const applications = Array.from({ length: 4200 }, (_, i) => ({ ...app(`Application ${i}`), description: `${i} ${"ä".repeat(1900)}` }));
    const file = JSON.stringify({ applications });
    assert.ok(Buffer.byteLength(file) > 15 * 1024 * 1024);
    const res = await upload(file, "backup.json");
    const report = await res.json();
    assert.deepEqual([res.status, report.summary.application.created], [200, 4200]);
    const last = (await db.select().from(schema.applications).where(eq(schema.applications.name, "Application 4199")))[0];
    assert.equal(last.description, applications[4199].description);
  });
});

describe("POST /api/demo-data", () => {
  const post = (query = "") => demoRoute(new Request(`http://localhost/api/demo-data${query}`, { method: "POST" }));
  const state = async () => (await exportSnapshot(db)).data;

  it("keeps the previous data when the seed fails halfway", async () => {
    await clearDatabase(db);
    await createRecord(db, "application", app("Precious"), SYSTEM);
    const previous = await state();
    const history = (await db.select().from(schema.auditLog)).length;
    seedInitiatives.push({ ...seedInitiatives[0], name: "Broken", apps: [["Does not exist", null]] });
    try {
      assert.equal((await post()).status, 500);
    } finally {
      seedInitiatives.pop();
    }
    assert.deepEqual(await state(), previous);
    assert.equal((await db.select().from(schema.auditLog)).length, history);
  });

  it("can be switched off", async () => {
    const previous = await state();
    for (const off of ["false", "False", "0", "no"]) {
      process.env.ALLOW_DEMO_RESET = off;
      for (const query of ["", "?empty=1"]) assert.equal((await post(query)).status, 403, off);
    }
    delete process.env.ALLOW_DEMO_RESET;
    assert.deepEqual(await state(), previous);
    assert.equal((await post()).status, 200);
    assert.equal((await post("?empty=1")).status, 200);
    assert.deepEqual(Object.values(await state()).flat(), []);
  });
});

describe("matching rows", () => {
  beforeEach(() => clearDatabase(db));

  it("uses natural keys that agree with the unique indexes", () => {
    for (const { key, table, naturalKey } of Object.values(RESOURCES)) {
      const unique = getTableConfig(table).indexes.filter((index) => index.config.unique);
      assert.equal(unique.length > 0, hasUniqueKey(key), key);
      const columns = unique.map((index) => ({ names: index.config.columns.map((c) => (c as { name: string }).name), whole: !index.config.where }));
      const names = naturalKey.map((field) => table[field].name);
      // A key that may be empty in one column takes two partial indexes: with that column, and without it.
      assert.deepEqual(columns.map((index) => index.names).sort((a, b) => b.length - a.length), !unique.length ? [] : columns.every((index) => index.whole) ? [names] : [names, names.slice(0, -1)], key);
    }
  });

  it("reports names that collide in the file or with a stored record, per row", async () => {
    await importRecords({ applications: [app("A", { id: id(1) }), app("B", { id: id(2) })] });
    assert.deepEqual(problems(await importRecords({ applications: [app("X"), app("Y"), app("x")] })), [[3, { name: "Same name as row 1" }]]);
    assert.deepEqual(problems(await importRecords({ applications: [app("X", { id: id(3) }), app("X", { id: id(4) })] })), [[2, { name: "Same name as row 1" }]]);
    assert.deepEqual(problems(await importRecords({ applications: [{ id: id(1), name: "B" }] })), [[1, { name: "Another record with the same name already exists" }]]);
    assert.deepEqual(problems(await importRecords({ applications: [app("A2", { id: id(1) }), app("A3", { id: id(1).toUpperCase() })] })), [[2, { id: "Same id as row 1" }]]);
    const link = { application: "A", technology: "T" };
    const linked = await importRecords({ technologies: [{ name: "T", category: "Database" }], "application-technologies": [link, link] });
    assert.deepEqual(problems(linked), [[2, { _: "Same application and technology as row 1" }]]);
    const csv = await importCsv("technology", "name,version,category\nJava,17,Language\n\nJava,21,Language\nJava,17,Language\n");
    assert.deepEqual(problems(csv), [[5, { name: "Same name and version as row 2" }]], "numbers of the rows in a spreadsheet");
  });

  it("swaps, rotates and hands over names in one import", async () => {
    await importRecords({ applications: [app("A", { id: id(1) }), app("B", { id: id(2) }), app("C", { id: id(3) })] });
    assert.equal((await importRecords({ applications: [{ id: id(1), name: "B" }, { id: id(2), name: "A" }] })).applied, true);
    assert.deepEqual(await namesById("application"), { [id(1)]: "B", [id(2)]: "A", [id(3)]: "C" });
    assert.equal((await importRecords({ applications: [{ id: id(1), name: "C" }, app("B", { id: id(4) }), { id: id(3), name: "D" }] })).applied, true);
    assert.deepEqual(await namesById("application"), { [id(1)]: "C", [id(2)]: "A", [id(3)]: "D", [id(4)]: "B" });
    const [swapped] = await db.select().from(schema.applications).where(eq(schema.applications.id, id(1)));
    assert.equal(swapped.revision, 3, "the temporary name is not a version of its own");
    const history = await db.select().from(schema.auditLog).where(eq(schema.auditLog.recordId, id(1))).orderBy(asc(schema.auditLog.id));
    assert.deepEqual(history.slice(-3).map((e) => [e.before?.name, e.after?.name]), [[undefined, "A"], ["A", "B"], ["B", "C"]]);
  });

  it("swaps the ends of two links", async () => {
    await importRecords({
      applications: [app("A")],
      technologies: [{ name: "T1", category: "Database" }, { name: "T2", category: "Database" }],
      "application-technologies": [{ id: id(1), application: "A", technology: "T1" }, { id: id(2), application: "A", technology: "T2" }],
    });
    const before = await db.select().from(schema.applicationTechnologies);
    const swap = [{ id: id(1), technology: "T2" }, { id: id(2), technology: "T1" }];
    assert.equal((await importRecords({ "application-technologies": swap })).applied, true);
    assert.deepEqual((await rowsOf("applicationTechnology")).map((r) => [r.id, r.technology]).sort(), [[id(1), "T2"], [id(2), "T1"]]);
    const after = await db.select().from(schema.applicationTechnologies);
    for (const link of after) assert.deepEqual([link.createdAt, link.revision], [before.find((l) => l.id === link.id)!.createdAt, 2]);
  });

  it("lets rows with an id choose first, wherever they are in the file", async () => {
    await importRecords({ applications: [app("A", { id: id(1) })] });
    assert.equal((await importRecords({ applications: [app("A", { owner: "new" }), { id: id(1), name: "Renamed" }] })).applied, true);
    const names = await namesById("application");
    assert.equal(names[id(1)], "Renamed");
    assert.deepEqual(Object.values(names).sort(), ["A", "Renamed"]);
  });

  it("follows ids of another instance to the record with the same name", async () => {
    await importRecords({ applications: [app("A", { id: id(1) }), app("B", { id: id(2) })] });
    const report = await importRecords({
      applications: [app("a", { id: id(8), owner: "Ann" })],
      interfaces: [{ name: "flow", sourceApplicationId: id(8).toUpperCase(), targetApplicationId: id(2) }],
    });
    assert.deepEqual([report.summary.application, report.summary.interface], [{ created: 0, updated: 1, unchanged: 0 }, { created: 1, updated: 0, unchanged: 0 }]);
    assert.deepEqual(await namesById("application"), { [id(1)]: "a", [id(2)]: "B" });
    assert.equal((await rowsOf("interface"))[0].sourceApplicationId, id(1));
  });

  it("asks for the id when several stored records match", async () => {
    await db.insert(schema.applications).values([app("crm"), app("Crm")]);
    assert.deepEqual(problems(await importRecords({ applications: [app("CRM")] })), [[1, { name: "2 existing records have the same name; add the id of the one to change" }]]);
    assert.equal((await importRecords({ applications: [app("Crm", { owner: "Ann" })] })).summary.application!.updated, 1, "the same letter case decides");
  });

  describe("application-asset links and their environment", () => {
    const links = async () => (await rowsOf("applicationAsset")).map((l) => [l.environment, l.role].join(" ")).sort();
    const importLinks = (...rows: Json[]) => importRecords({ "application-assets": rows.map((row) => ({ application: "Shop", asset: "srv", ...row })) });
    const store = async (...environments: (string | null)[]) => {
      await importRecords({ applications: [app("Shop")], assets: [{ name: "srv", assetType: "Server" }] });
      assert.equal((await importLinks(...environments.map((environment) => ({ environment, role: "old" })))).applied, true);
    };

    it("finds the only link when the file does not have the column", async () => {
      await store("Prod");
      const report = await importCsv("applicationAsset", "application,asset,role\nshop,SRV,new\n");
      assert.deepEqual([report.summary.applicationAsset, await links()], [{ created: 0, updated: 1, unchanged: 0 }, ["Prod new"]], "the environment stays");
      const exported = { ...(await exportSnapshot(db)).data["application-assets"][0], id: id(77) } as Json;
      for (const field of ["environment", "address", "entryApplicationId", "architectureState"]) delete exported[field];
      assert.deepEqual((await importRecords({ "application-assets": [exported] })).summary.applicationAsset, { created: 0, updated: 0, unchanged: 1 }, "an export of another instance from before there were environments");
    });

    it("takes the link without an environment when there are several", async () => {
      await store("Staging", null);
      await importLinks({ role: "new" });
      assert.deepEqual(await links(), [" new", "Staging old"]);
    });

    it("asks when it could be several", async () => {
      await store("Prod", "Staging");
      assert.deepEqual(problems(await importLinks({ role: "new" })), [[1, { _: "2 existing records have the same application and asset; add the environment or the id of the one to change" }]]);
      assert.equal((await importLinks({ role: "new", environment: "staging" })).applied, true);
      assert.deepEqual(await links(), ["Prod old", "Staging new"]);
    });

    it("adds a link for an environment that the file names", async () => {
      await store("Prod");
      await importLinks({ environment: "Dev", role: "new" });
      assert.deepEqual(await links(), ["Dev new", "Prod old"]);
    });

    it("takes no environment and that of the asset for the same", async () => {
      await store("Prod", "Dev");
      const csv = "application,asset,environment,role\nShop,srv,,as the asset\n";
      assert.deepEqual([(await importCsv("applicationAsset", csv)).summary.applicationAsset, await links()], [{ created: 0, updated: 1, unchanged: 0 }, [" as the asset", "Dev old"]]);
      assert.equal((await importCsv("applicationAsset", csv)).summary.applicationAsset!.unchanged, 1);
      await importLinks({ environment: "prod", role: "named" });
      assert.deepEqual(await links(), ["Dev old", "Prod named"]);
      // What counts is the environment the asset has after the import.
      await importRecords({ assets: [{ name: "srv", assetType: "Server", environment: "Staging" }], "application-assets": [{ application: "Shop", asset: "srv", environment: "", role: "staging" }] });
      assert.deepEqual(await links(), [" staging", "Dev old", "Prod named"]);
    });

    it("moves no link next to another one for the same place", async () => {
      await store("Dev", null);
      const [dev] = (await rowsOf("applicationAsset")).filter((l) => l.environment);
      assert.deepEqual(problems(await importRecords({ "application-assets": [{ id: dev.id, environment: "Prod" }] })), [[1, { _: "Another record with the same application, asset and environment already exists" }]]);
      assert.equal((await importRecords({ "application-assets": [{ id: dev.id, environment: "Staging" }] })).applied, true);
    });

    it("moves no link next to one that the same file leaves where it is, in any order", async () => {
      const taken = { _: "Same application, asset and environment as row 1" };
      for (const reverse of [false, true]) {
        await clearDatabase(db);
        await store(null, "Staging");
        const rows = (await rowsOf("applicationAsset")).sort((a, b) => Number(!!a.environment) - Number(!!b.environment)).map(({ id, environment, role }) => ({ id, environment, role }));
        const send = (...changed: Json[]) => importRecords({ "application-assets": reverse ? changed.reverse() : changed });
        assert.equal((await send(...rows)).summary.applicationAsset!.unchanged, 2);
        assert.deepEqual(problems(await send(rows[0], { ...rows[1], environment: "Prod" })), [[2, taken]], "both have their id");
        assert.deepEqual(problems(await send(rows[0], { id: id(78), application: "Shop", asset: "srv", environment: "Prod" })), [[2, taken]], "nor is one added there");
        assert.deepEqual(problems(await send({ ...rows[0], environment: "Dev" }, { ...rows[1], environment: "Dev" })), [[2, taken]]);
        assert.deepEqual(await links(), [" old", "Staging old"]);
        assert.equal((await send({ ...rows[0], environment: "Staging" }, { ...rows[1], environment: "Prod" })).applied, true, "they can change places");
      }
    });

    it("leaves the link of a connection alone, which stands for whatever was found", async () => {
      await importRecords({ applications: [app("Shop")], assets: [{ name: "srv", assetType: "Server" }] });
      await importLinks({ environment: null, role: "Runs here (staging)" });
      assert.equal((await importLinks({ environment: "Prod", role: "entered" })).summary.applicationAsset!.created, 1);
      assert.deepEqual(await links(), [" Runs here (staging)", "Prod entered"]);
      assert.equal((await importLinks({ environment: null, role: "Runs here (staging)" }, { environment: "Prod" })).summary.applicationAsset!.unchanged, 2);
      // Without its role the row means the environment of the asset, like the other one.
      assert.deepEqual(problems(await importLinks({ environment: null }, { environment: "Prod" })), [[2, { _: "Same application, asset and environment as row 1" }]]);
    });

    it("restores two entries that a change of the asset has made one place", async () => {
      await store(null, "Staging");
      await importRecords({ assets: [{ name: "srv", assetType: "Server", environment: "Staging" }] });
      const snapshot = await exportSnapshot(db);
      assert.deepEqual([(await importRecords(snapshot)).summary.applicationAsset, (await importRecords(snapshot, "replace")).applied], [{ created: 0, updated: 0, unchanged: 2 }, true]);
    });

    it("does not let two rows stand for one link, in any order", async () => {
      for (const reverse of [false, true]) {
        await clearDatabase(db);
        await store("Prod");
        const rows = [{ environment: "Prod", role: "named" }, { role: "unnamed" }];
        assert.deepEqual(problems(await importLinks(...(reverse ? rows.reverse() : rows))), [[2, { _: "Same application, asset and environment as row 1" }]], "both mean production");
        assert.deepEqual(await links(), ["Prod old"]);
      }
      await clearDatabase(db);
      await store("Prod");
      assert.deepEqual(problems(await importLinks({}, {})), [[2, { _: "Same application, asset and environment as row 1" }]]);
    });
  });

  it("repeats an import without changing or duplicating anything", async () => {
    const data = {
      technologies: [{ name: "Old", category: "Database" }, { name: "New", category: "Database" }],
      applications: [app("A"), app("B")],
      capabilities: [{ name: "Child", parent: "Parent" }, { name: "Parent" }],
      interfaces: [{ name: "flow", sourceApplication: "A", targetApplication: "B" }],
      "application-costs": [{ application: "A", category: "Licence", annualAmount: 5, validFrom: "1.2.2026" }, { application: "A", category: "Licence", annualAmount: 6 }],
      initiatives: [{ name: "Move", strategy: "Replace" }],
      "initiative-items": [
        { initiative: "Move", kind: "application", sourceApplication: "A", targetApplication: "B" },
        { initiative: "Move", kind: "Application", sourceApplication: "A" },
        { initiative: "Move", kind: "Technology", sourceTechnology: "Old", targetTechnology: "New", notes: "x" },
      ],
      "initiative-phases": [{ initiative: "Move", name: "Go" }],
    };
    assert.equal((await importRecords(data)).applied, true);
    const first = (await exportSnapshot(db)).data;
    const entries = (await db.select().from(schema.auditLog)).length;
    const again = await importRecords(data);
    for (const [key, summary] of Object.entries(again.summary)) assert.deepEqual([summary!.created, summary!.updated], [0, 0], key);
    assert.deepEqual((await exportSnapshot(db)).data, first);
    assert.equal((await db.select().from(schema.auditLog)).length, entries, "no change, no history");
    data["initiative-items"][0] = { ...data["initiative-items"][0], notes: "changed" } as never;
    assert.deepEqual((await importRecords(data)).summary.initiativeItem, { created: 0, updated: 1, unchanged: 2 });
    assert.deepEqual(problems(await importRecords({ "initiative-items": [data["initiative-items"][1], data["initiative-items"][1]] })).map(([row]) => row), [2]);
  });

  it("links capabilities in any order and reports circles on their rows", async () => {
    const chain = Array.from({ length: 1200 }, (_, i) => ({ name: `C${i}`, parent: i === 1199 ? null : `C${i + 1}` }));
    assert.equal((await importRecords({ capabilities: chain })).applied, true, "parents come last, in another batch");
    const byName = new Map((await rowsOf("capability")).map((r) => [r.name, r]));
    assert.equal(byName.get("C0")!.parentId, byName.get("C1")!.id);

    const circle = await importRecords({ capabilities: [{ name: "Leaf", parent: "X" }, { name: "X", parent: "Y" }, { name: "Y", parent: "X" }, { name: "Self", parent: "Self" }] });
    assert.deepEqual(problems(circle), [
      [2, { parent: "Goes round in a circle: X → Y → X" }],
      [3, { parent: "Goes round in a circle: Y → X → Y" }],
      [4, { parentId: "A capability cannot be its own parent" }],
    ]);
    const closing = await importRecords({ capabilities: [{ name: "C1199", parent: "C1197" }] });
    assert.deepEqual(problems(closing), [[1, { parent: "Goes round in a circle: C1199 → C1197 → C1198 → C1199" }]], "with stored records");
    const [[, longest]] = problems(await importRecords({ capabilities: [{ name: "C1199", parent: "C0" }] }));
    assert.deepEqual(longest, { parent: "Goes round in a circle: C1199 → C0 → C1 → C2 → C3 → … → C1199" });
    assert.deepEqual(problems(await importRecords({ capabilities: [{ name: "Z", parent: "Nowhere" }] })), [[1, { parent: 'Unknown capability "Nowhere"' }]]);
  });

  it("finds everything the database would refuse", async () => {
    const nul = await importRecords({ applications: [app("A\0B"), app("C", { owner: "x\ud800" })] });
    assert.deepEqual(problems(nul).map(([row, issues]) => [row, Object.keys(issues as Json)]), [[1, ["name"]], [2, ["owner"]]]);
    const wrong = await importRecords({ applications: [null, 7, [], app("Ok"), { name: "No domain" }], "application-costs": [{ application: "Ok", category: "Licence", annualAmount: 3e9 }, { application: "No domain", category: "Licence", annualAmount: 1 }] });
    assert.deepEqual(problems(wrong).map(([row]) => row), [1, 2, 3, 5, 1], "a row with a problem can still be referred to");
  });

  it("says when it ignores an id", async () => {
    const report = await importRecords({ applications: [app("A", { id: "APP-1" }), app("B", { id: "" })] });
    assert.deepEqual(report.warnings, [{ resource: "applications", row: 1, message: 'id "APP-1" is not a UUID and was ignored' }]);
  });

  it("says when it follows the id and not the name next to it", async () => {
    await importRecords({ applications: [app("A", { id: id(1) }), app("B", { id: id(2) })] });
    const csv = `name,sourceApplicationId,sourceApplication,targetApplicationId,targetApplication\nflow,${id(1)},B,${id(2)},B\n`;
    const report = await importCsv("interface", csv);
    assert.deepEqual(report.warnings, [{ resource: "interfaces", row: 2, message: 'sourceApplication "B" was ignored, because sourceApplicationId belongs to "A"' }]);
  });
});

describe("CSV files", () => {
  const read = (text: string) => readCsv("application", text);

  it("reports everything that is wrong with the file, with row numbers", async () => {
    await clearDatabase(db);
    const report = await importCsv(
      "application",
["name,businessDomain,Cost centre,", "A,Sales,1,", '"5" disk",Sales,2,', "", "C,Sales", '"B\nb",Sales,2,', "D,Sales,1,note,more", ",Sales,1,", 'E,"Sales,3,', "F,Sales,4,"].join("\n"),
    );
    assert.deepEqual(problems(report), [
      [3, { _: "Text follows a closing quote; write quotes inside a value twice" }],
      [5, { _: "Has 2 cells, but there are 3 columns" }],
      [7, { _: "Has 5 cells, but there are 3 columns" }],
      [8, { name: "Required" }],
      [9, { _: "A quote is opened but never closed" }],
    ]);
    const swallowing = await importCsv("application", 'name,businessDomain\n"A" x,Sales\nB,Sales\n"C",Sales\nD\n');
    assert.deepEqual(problems(swallowing).map(([row]) => row), [2, 5], "lines behind a broken cell count as rows");
    assert.deepEqual(report.warnings, [{ resource: "applications", row: 1, message: 'Column "Cost centre" is not known in Applications and was ignored' }]);
    assert.equal((await rowsOf("application")).length, 0);
    assert.deepEqual(problems(await importCsv("application", "\nname,businessDomain,name\nA,Sales,B\n")), [[2, { _: 'Column "name" appears more than once' }]]);
  });

  it("reads the separators and line ends of spreadsheets", () => {
    for (const separator of [",", ";", "\t", "|"]) {
      for (const end of ["\n", "\r\n", "\r"]) {
        const text = "\uFEFF" + [["name", "businessDomain", ""], ["A", '"x,y;z|1\n2"', ""], ["", "", ""], ["5\" rack", "Sales", ""]].map((r) => r.join(separator)).join(end) + end;
        const table = parseCsv(text);
        assert.deepEqual(table.errors, [], JSON.stringify([separator, end]));
        assert.deepEqual([table.rows, table.rowNumbers], [[{ name: "A", businessDomain: "x,y;z|1\n2" }, { name: '5" rack', businessDomain: "Sales" }], [2, 4]]);
      }
    }
    assert.deepEqual(read("name\nA\nB").collections.application, [{ name: "A" }, { name: "B" }], "a single column");
    assert.deepEqual(read("").collections.application, []);
    assert.match(read("name,\nA,x").warnings[0].message, /Column 2 has no name/);
  });

  it("disarms formulas and restores every value exactly", async () => {
    await clearDatabase(db);
    const values = ["=1+1", "+49 30 1234", "-", "@SUM(A1)", "=1\n+2", "'=1", "''=1", "'", "''", "'quoted'", "O'Neill", "it's =1", "＝1+1", 'say "=1"', "a;=1", "a;'=1", "b; -2|+3\t@x", 'a;"=1+1;"b', "a;'\"=1", "a; \"'=1", 'a; " =1', "a;'\" =1", "a\n\n  =1", "=1;=2", "line\r\n=1", "-5"];
    const names = values.map((owner, i) => app(`N${i}`, { owner, description: owner }));
    names.push(app("=cmd|' /C calc'!A0"));
    assert.equal((await importRecords({ applications: names })).applied, true);
    const { columns, rows } = await exportRows(db, "application");
    const csv = toCsv(columns, rows);
    const cells = parseRaw(csv).flat();
    assert.ok(cells.length > 150);
    for (const cell of cells) assert.doesNotMatch(cell, /^[=+\-@＝\t\r\n]/);
    // Excel with European settings splits at semicolons, whatever the quotes say.
    for (const cell of csv.split(/[;\t|\r\n]/)) assert.doesNotMatch(cell, /^[\s"]*[=+\-@＝]/, "no cell of its own either");

    const again = await importCsv("application", csv);
    assert.deepEqual(again.summary.application, { created: 0, updated: 0, unchanged: names.length });
    await clearDatabase(db);
    await importCsv("application", csv);
    assert.deepEqual((await exportRows(db, "application")).rows, rows);
    for (const text of ["\t=1", "\r=1", "\n=1", "'\t"]) {
      const out = toCsv(["name"], [{ name: text }]);
      assert.ok(parseRaw(out)[1][0].startsWith("'"));
      assert.deepEqual(parseCsv(out).rows, [{ name: text }]);
    }
    assert.match(toCsv(["sortOrder"], [{ sortOrder: -5 }]), /\n-5$/, "numbers are no text");
    const started = Date.now();
    for (const filler of ["\n", "\t", " ", ";", "; ", "'", '"']) {
      const text = `a;${filler.repeat(200_000)}b`;
      assert.deepEqual(parseCsv(toCsv(["name"], [{ name: text }])).rows, [{ name: text }]);
    }
    assert.ok(Date.now() - started < 3_000, "a long text does not block the server");
  });

  /** Cells as a spreadsheet sees them. */
  const parseRaw = (csv: string) => {
    const cells = [...csv.matchAll(/(?:^|,|\r\n)(?:"((?:[^"]|"")*)"|([^",\r\n]*))/g)].map((m) => m[1]?.replaceAll('""', '"') ?? m[2]);
    const width = csv.split("\r\n", 1)[0].split(",").length;
    return Array.from({ length: cells.length / width }, (_, i) => cells.slice(i * width, (i + 1) * width));
  };
});

describe("snapshots", () => {
  it("restores the same data, including times, order and records that share a name", async () => {
    await clearDatabase(db);
    await seedDatabase(db);
    const [ecc] = await db.select().from(schema.applications).where(eq(schema.applications.name, "SAP ECC 6.0"));
    await updateRecord(db, "application", ecc.id, { owner: "Ann" }, SYSTEM);
    await db.update(schema.technologies).set({ eolCheckedAt: new Date("2026-05-01T10:00:00.123Z") }).where(eq(schema.technologies.name, "Redis"));
    await db.insert(schema.applications).values([app("case"), app("Case")]);
    const [first, second] = await db.select().from(schema.applications).limit(2);
    const twin = { name: "twin", sourceApplicationId: first.id, targetApplicationId: second.id };
    await db.insert(schema.interfaces).values([twin, twin]);
    const [root] = await db.insert(schema.capabilities).values({ name: "Root", sortOrder: 9 }).returning();
    await db.insert(schema.capabilities).values({ name: "Leaf", parentId: root.id });

    const snapshot = JSON.parse(JSON.stringify(await exportSnapshot(db)));
    const report = await importRecords(snapshot, "replace");
    assert.deepEqual([report.errors, report.warnings], [[], []]);
    assert.equal(report.deletes, Object.values(snapshot.data as Record<string, unknown[]>).flat().length);
    const restored = JSON.parse(JSON.stringify(await exportSnapshot(db)));
    assert.deepEqual(restored.data, snapshot.data);

    const [stored] = await db.select().from(schema.applications).where(eq(schema.applications.id, ecc.id));
    assert.equal(stored.revision, 3, "an edit form opened before the restore must not pass as up to date");

    await clearDatabase(db);
    await db.insert(schema.applications).values(app("Something else"));
    await importRecords(snapshot, "replace");
    assert.deepEqual(JSON.parse(JSON.stringify(await exportSnapshot(db))).data, snapshot.data, "also over other data");
  });

  it("says when a snapshot knows nothing about the data of its interfaces", async () => {
    await clearDatabase(db);
    const data = {
      applications: [app("Shop"), app("Billing")],
      interfaces: [{ name: "Invoices", sourceApplication: "Shop", targetApplication: "Billing" }],
      "data-objects": [{ name: "Invoice" }],
      "interface-data-objects": [{ interface: "Invoices", dataObject: "Invoice" }],
    };
    assert.deepEqual((await importRecords(data, "replace")).warnings, []);
    assert.deepEqual((await importRecords(data, "replace")).warnings, [], "the links come along");
    const { applications, interfaces } = data;
    assert.deepEqual((await importRecords({ applications, interfaces })).warnings, [], "a merge keeps them");
    assert.equal((await rowsOf("interfaceDataObject")).length, 1);
    assert.deepEqual((await importRecords({ applications, interfaces }, "replace")).warnings, [
      { resource: "interface-data-objects", message: "The file does not say which data objects its interfaces carry. Importing it removes the only link between interfaces and data objects" },
    ]);
    assert.deepEqual((await importRecords({ applications, interfaces }, "replace")).warnings, [], "nothing to lose any more");
  });

  it("refuses versions it does not know, and impossible times", async () => {
    const data = { applications: [app("A")] };
    assert.throws(() => readCollections({ format: "horizon-ea", version: 2, data }), /version 2, but this instance reads version 1/);
    assert.throws(() => readCollections({ format: "horizon-ea", data }), /version none/);
    assert.throws(() => readCollections({ format: "horizon-ea", version: 1 }), /contains no data/);
    for (const [times, field] of [[{ createdAt: "yesterday" }, "createdAt"], [{ updatedAt: "99999-01-01" }, "updatedAt"]] as const) {
      const report = await importRecords({ applications: [app("A", times)] }, "replace");
      assert.deepEqual(report.errors.map((e) => Object.keys(e.issues)), [[field]]);
    }
    const merged = await importRecords({ applications: [app("Merged", { createdAt: "2001-01-01T00:00:00Z", revision: 9 })] });
    assert.deepEqual([merged.applied, merged.warnings], [true, []]);
    const [row] = await db.select().from(schema.applications).where(eq(schema.applications.name, "Merged"));
    assert.deepEqual([row.createdAt.getUTCFullYear() > 2001, row.revision], [true, 1], "a merge creates a record of today");
  });

  it("names unknown fields and collections", async () => {
    const report = await importRecords({ exportedAt: "x", aplications: [{}], applications: [app("Known"), app("Other", { domain: 1 }), app("Third", { domain: 1 })] });
    assert.deepEqual(report.warnings, [
      { resource: "aplications", message: "Unknown collection, its records were ignored" },
      { resource: "applications", row: 2, message: 'Field "domain" is not known and was ignored' },
    ]);
    assert.throws(() => readCollections({ constructor: [], toString: [] }), /No known collections/);
    assert.throws(() => readCollections({ applications: {} }), /must be an array/);
    assert.match((await importRecords({ applications: [] })).warnings[0].message, /no records/);
  });
});

describe("large imports", () => {
  it("refuses a file made of millions of tiny records", async () => {
    await assert.rejects(importData(db, readCollections({ applications: Array(500_001).fill(1) }), { mode: "merge", dryRun: true }, SYSTEM), /at most 500000/);
  });

  it("handles 5,000 applications with links quickly", { timeout: 60_000 }, async () => {
    await clearDatabase(db);
    const applications = Array.from({ length: 5000 }, (_, i) => app(`App ${i}`));
    const interfaces = applications.map((a, i) => ({ name: `Flow ${i}`, sourceApplication: a.name, targetApplication: applications[(i + 1) % 5000].name }));
    const timed = async (data: Json) => {
      const start = performance.now();
      const report = await importData(db, readCollections(data), { mode: "merge" }, SYSTEM);
      assert.equal(report.applied, true);
      return { report, seconds: (performance.now() - start) / 1000 };
    };
    const created = await timed({ applications, interfaces });
    const changed = await timed({ applications: applications.map((a, i) => ({ ...a, name: a.name, owner: `Owner ${i}` })), interfaces });
    assert.deepEqual([changed.report.summary.application, changed.report.summary.interface], [{ created: 0, updated: 5000, unchanged: 0 }, { created: 0, updated: 0, unchanged: 5000 }]);
    console.log(`created in ${created.seconds.toFixed(1)} s, updated in ${changed.seconds.toFixed(1)} s`);
    assert.ok(created.seconds < 20 && changed.seconds < 20);
  });
});
