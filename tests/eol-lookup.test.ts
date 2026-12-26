import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
delete process.env.DATABASE_URL;
delete process.env.EOL_LOOKUP;

const { getDb } = await import("../src/lib/db/client");
const { createRecord, listRecords, updateRecord } = await import("../src/lib/api/records");
const { findRelease } = await import("../src/lib/eol-lookup");
const { assessTechnology } = await import("../src/lib/risk");
const { PATCH, POST } = await import("../src/app/api/technologies/eol-lookup/route");
const { SYSTEM } = await import("../src/lib/auth/principal");
import type { EolProposal } from "../src/lib/eol-lookup";
import type { Technology } from "../src/lib/db/schema";

const release = (name: string, over: object = {}) => ({ name, label: name, releaseDate: null, isEol: false, eolFrom: null, ...over });
/** Shortened answers of the real API (schema 1.2.1, December 2026). */
const ANSWERS: Record<string, unknown> = {
  "/": [
    { name: "apache-kafka", label: "Apache Kafka", aliases: ["kafka"] },
    { name: "postgresql", label: "PostgreSQL", aliases: ["postgres"] },
    { name: "windows-server", label: "Microsoft Windows Server", aliases: ["windowsserver"] },
    { name: "dotnet", label: "Microsoft .NET", aliases: ["dotnetcore"] },
  ],
  "/apache-kafka/": {
    releases: [
      release("4.4", { releaseDate: "2026-10-13", eoesFrom: "2028-10-27" }),
      release("3.9", { releaseDate: "2024-11-06", isEol: true, eolFrom: "2026-07-03", eoesFrom: "2027-02-19" }),
    ],
  },
  "/postgresql/": { releases: [release("18", { releaseDate: "2025-09-25", eolFrom: "2030-11-14" }), release("17", { releaseDate: "2024-09-26", eolFrom: "2029-11-08" })] },
  "/windows-server/": { releases: [release("2012-r2", { label: "2012 R2", releaseDate: "2013-11-25", isEol: true, eolFrom: "2023-10-10", eoesFrom: "2026-10-13" })] },
};
const realFetch = globalThis.fetch;
const asked: string[] = [];
function answerWith(respond: (path: string) => Response | Promise<Response>) {
  globalThis.fetch = (async (url: string) => {
    const path = String(url).replace("https://endoflife.date/api/v1/products", "");
    asked.push(path);
    return respond(path);
  }) as typeof fetch;
}
const recorded = (path: string) => (ANSWERS[path] ? Response.json({ result: ANSWERS[path] }) : new Response("Not found", { status: 404 }));

const send = async (handler: (req: Request) => Promise<Response>, method: string, body: unknown) => {
  const res = await handler(new Request("http://localhost/api/technologies/eol-lookup", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const lookup = async (ids?: string[]) => (await send(POST, "POST", ids ? { ids } : {})).body.proposals as EolProposal[];
const accept = (proposals: EolProposal[]) =>
  send(PATCH, "PATCH", { accept: proposals.map((p) => ({ id: p.id, revision: p.revision, product: p.product, cycle: p.cycle, ...p.proposed })) });

describe("EOL lookup", () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  const add = async (name: string, version: string, over: object = {}) =>
    (await createRecord(db, "technology", { name, version, category: "Middleware", ...over }, SYSTEM)) as unknown as Technology;
  const stored = async (id: string) => ((await listRecords(db, "technology")) as unknown as Technology[]).find((t) => t.id === id)!;

  before(async () => {
    db = await getDb();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    asked.length = 0;
    delete process.env.EOL_LOOKUP;
  });
  after(async () => {
    await (await globalThis.__horizonDb)?.close();
  });

  it("proposes dates for a linked technology and stores them only when accepted", async () => {
    answerWith(recorded);
    const kafka = await add("Apache Kafka", "3.9", { eolProduct: "apache-kafka", eolCycle: "3.9" });
    const [proposal] = await lookup([kafka.id]);
    assert.deepEqual([proposal.status, proposal.guessed], ["changed", false]);
    assert.deepEqual(proposal.proposed, { releaseDate: "2024-11-06", eolDate: "2026-07-03", extendedSupportEndDate: "2027-02-19" });
    assert.equal((await stored(kafka.id)).eolDate, null, "the lookup stores nothing");
    assert.deepEqual(asked, ["/apache-kafka/"], "linked technologies need no product list");

    assert.deepEqual(await accept([proposal]), { status: 200, body: { updated: 1 } });
    const after = await stored(kafka.id);
    assert.deepEqual([after.eolDate, after.extendedSupportEndDate, after.eolCheckedAt instanceof Date], ["2026-07-03", "2027-02-19", true]);
    assert.equal((await lookup([kafka.id]))[0].status, "same");
  });

  it("suggests the product and cycle from name, alias, vendor and version", async () => {
    answerWith(recorded);
    const rows = [
      [await add("Postgres", "17.2"), "postgresql", "17"],
      [await add("Windows Server", "2012 R2", { vendor: "Microsoft" }), "windows-server", "2012-r2"],
    ] as const;
    const proposals = await lookup(rows.map(([t]) => t.id));
    for (const [tech, product, cycle] of rows) {
      const p = proposals.find((x) => x.id === tech.id)!;
      assert.deepEqual([p.product, p.cycle, p.guessed, p.status], [product, cycle, true, "changed"], tech.name);
    }
  });

  it("never replaces a stored date with nothing", async () => {
    answerWith(recorded);
    const kafka = await add("Kafka", "4.4", { eolProduct: "apache-kafka", eolDate: "2029-01-01" });
    const [p] = await lookup([kafka.id]);
    assert.deepEqual([p.proposed.eolDate, p.message], ["2029-01-01", "No end of life announced yet"]);
  });

  it("reports problems per technology and keeps their dates", async () => {
    const odd = await add("Inhouse Tool", "1");
    const wrong = await add("PostgreSQL", "42", { eolProduct: "postgresql" });
    const gone = await add("Gone", "1", { eolProduct: "gone", eolDate: "2030-01-01" });
    const broken = await add("Broken", "1", { eolProduct: "windows-server" });
    answerWith((path) => (path === "/windows-server/" ? new Response("", { status: 503 }) : recorded(path)));
    const proposals = await lookup([odd.id, wrong.id, gone.id, broken.id]);
    const of = (t: Technology) => proposals.find((p) => p.id === t.id)!;
    assert.equal(of(odd).status, "unlinked");
    assert.match(of(wrong).message!, /no release cycle "42"\. Enter one of these as release cycle: 18, 17/);
    assert.match(of(gone).message!, /no product "gone"/);
    assert.match(of(broken).message!, /status 503/);
    assert.equal((await stored(gone.id)).eolDate, "2030-01-01");

    answerWith(() => Promise.reject(Object.assign(new Error("late"), { name: "TimeoutError" })));
    assert.match((await lookup([gone.id]))[0].message!, /did not answer in time/);
    const all = await send(POST, "POST", {});
    assert.deepEqual([all.status, all.body.error], [502, "endoflife.date did not answer in time"], "without the product list nothing can be suggested");
  });

  it("stores all accepted dates or none", async () => {
    answerWith(recorded);
    const first = await add("PostgreSQL", "18", { eolProduct: "postgresql" });
    const second = await add("PostgreSQL", "17", { eolProduct: "postgresql" });
    const proposals = await lookup([first.id, second.id]);
    await updateRecord(db, "technology", second.id, { notes: "edited meanwhile" }, SYSTEM);
    assert.equal((await accept(proposals)).status, 412);
    assert.equal((await stored(first.id)).eolDate, null);
    const invalid = await send(PATCH, "PATCH", { accept: [{ id: first.id, revision: 1, product: "postgresql", cycle: "18", releaseDate: "2025-02-31", eolDate: null, extendedSupportEndDate: null }] });
    assert.deepEqual([invalid.status, invalid.body.issues], [422, { releaseDate: "This date does not exist" }]);
  });

  it("can be switched off", async () => {
    answerWith(recorded);
    process.env.EOL_LOOKUP = "false";
    assert.equal((await send(POST, "POST", {})).status, 403);
    assert.deepEqual(asked, []);
  });

  it("picks the longest matching cycle", () => {
    const releases = ["3", "3.1", "3.11"].map((name) => release(name));
    assert.equal(findRelease(releases, "3.11.4")?.name, "3.11");
    assert.equal(findRelease(releases, "3.1.9")?.name, "3.1");
    assert.equal(findRelease(releases, "31"), undefined);
    assert.equal(findRelease(releases, ""), undefined);
    const service = [release("13.0-sp3", { label: "2016 SP3" }), release("13.0", { label: "2016" }), release("16.0", { label: "2022" })];
    assert.equal(findRelease(service, "2016"), undefined, "the first of several service packs would be wrong");
    assert.equal(findRelease(service, "2016 SP3")?.name, "13.0-sp3");
    assert.equal(findRelease(service, "2022")?.name, "16.0");
  });

  it("flags a missing EOL date as a low risk", () => {
    const tech = { name: "Kafka", version: "3.9", eolDate: null, extendedSupportEndDate: null, standardizationStatus: "Approved" } as Technology;
    assert.deepEqual(assessTechnology(tech, "2026-12-26").map((f) => f.severity), ["low"]);
  });
});
