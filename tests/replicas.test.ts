import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chownSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

/** Folder of the PostgreSQL server programs, on Debian and Ubuntu or in the PATH. */
function postgresPrograms(): string | undefined {
  const debian = "/usr/lib/postgresql";
  const folders = [...(existsSync(debian) ? readdirSync(debian).map((version) => `${debian}/${version}/bin`) : []), ...(process.env.PATH ?? "").split(":")];
  return folders.find((folder) => existsSync(`${folder}/initdb`));
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** A throwaway PostgreSQL server; it refuses to run as root, so it runs as "postgres" then. */
async function startPostgres(programs: string) {
  const folder = mkdtempSync(path.join(tmpdir(), "horizon-pg-"));
  const root = process.getuid?.() === 0;
  const id = (flag: string) => Number(execFileSync("id", [flag, "postgres"]).toString());
  const as = { cwd: folder, ...(root ? { uid: id("-u"), gid: id("-g") } : {}) };
  if (root) chownSync(folder, as.uid!, as.gid!);
  const data = path.join(folder, "data");
  execFileSync(`${programs}/initdb`, ["-D", data, "-U", "horizon", "-A", "trust", "--no-sync"], { ...as, stdio: "ignore" });
  const port = await freePort();
  const control = (...args: string[]) => execFileSync(`${programs}/pg_ctl`, ["-D", data, "-w", "-l", path.join(folder, "log"), "-o", `-p ${port} -k ${folder} -c listen_addresses=127.0.0.1 -c fsync=off`, ...args], { ...as, stdio: "ignore" });
  control("start");
  return {
    url: `postgres://horizon@127.0.0.1:${port}/postgres`,
    restart: () => control("-m", "immediate", "restart"),
    stop: () => {
      control("-m", "immediate", "stop");
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

/** One instance of the app: reports the changes it hears of and writes on request. */
const REPLICA = `
  const { onDataChange } = await import("./src/lib/events");
  const { createRecord, deleteRecord, updateRecord } = await import("./src/lib/api/records");
  const { withChanges } = await import("./src/lib/changes");
  const { notifyClients } = await import("./src/lib/mcp/resources");
  const { SYSTEM } = await import("./src/lib/auth/principal");
  const { getDb } = await import("./src/lib/db/client");
  const db = await getDb();
  onDataChange("test", (change) => {
    const uris = [];
    let listChanged = false;
    notifyClients(change, { listChanged: () => (listChanged = true), updated: (uri) => uris.push(uri) });
    process.send({ heard: change && change.map(({ key, id }) => key + " " + id), listChanged, uris });
  });
  const actions = {
    create: ([key, input]) => createRecord(db, key, input, SYSTEM),
    update: ([key, id, input]) => updateRecord(db, key, id, input, SYSTEM),
    delete: ([key, id]) => deleteRecord(db, key, id, SYSTEM),
    fail: () => withChanges(db, SYSTEM, async (tx, changes) => { changes.push({ action: "clear", key: null, counts: {} }); await tx.execute("select 1/0"); }).catch(() => ({})),
    bulk: ([names]) => withChanges(db, SYSTEM, async (tx, changes) => {
      const { applications } = await import("./src/lib/db/schema");
      for (const after of await tx.insert(applications).values(names.map((name) => ({ name, businessDomain: "X" }))).returning()) changes.push({ action: "create", key: "application", after });
      return {};
    }),
    // The connection waits for other replicas once it shows up in the server's list.
    ready: async () => ({ listening: (await db.execute("select 1 from pg_stat_activity where query like 'LISTEN%'")).rows.length }),
  };
  process.on("message", async ([action, ...args]) => process.send({ done: await actions[action](args).catch((error) => ({ error: String(error) })) }));
  process.send({ done: {} });
`;

interface Heard {
  heard: string[] | null;
  listChanged: boolean;
  uris: string[];
}

class Replica {
  heard: Heard[] = [];
  private answers: ((value: Record<string, unknown>) => void)[] = [];
  private constructor(private child: ChildProcess) {
    child.on("message", (message: Heard | { done: Record<string, unknown> }) => ("done" in message ? this.answers.shift()?.(message.done) : this.heard.push(message)));
  }
  static async start(url: string) {
    const env = { ...process.env, DATABASE_URL: url, SEED_DEMO_DATA: "false" };
    const child = spawn(process.execPath, ["--conditions=react-server", "--import", "tsx", "--input-type=module", "-e", REPLICA], { env, stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const replica = new Replica(child);
    await new Promise<unknown>((resolve) => replica.answers.push(resolve));
    return replica;
  }
  async call(action: string, ...args: unknown[]) {
    const answer = await new Promise<Record<string, unknown>>((resolve) => {
      this.answers.push(resolve);
      this.child.send([action, ...args]);
    });
    assert.equal(answer.error, undefined, action);
    return answer;
  }
  /** Waits for the next notification and returns it. */
  async next(what: string): Promise<Heard> {
    for (let i = 0; i < 1000 && !this.heard.length; i++) await sleep(10);
    assert.ok(this.heard.length, `heard nothing about: ${what}`);
    return this.heard.shift()!;
  }
  stop = () => this.child.kill();
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const programs = postgresPrograms();

describe("change notifications between replicas", { skip: programs ? false : "needs the PostgreSQL server programs" }, () => {
  let postgres: Awaited<ReturnType<typeof startPostgres>>;
  let a: Replica;
  let b: Replica;
  before(async () => {
    postgres = await startPostgres(programs!);
    a = await Replica.start(postgres.url); // one after the other: the first one creates the tables
    b = await Replica.start(postgres.url);
    while ((await a.call("ready")).listening !== 2) await sleep(20);
  });
  after(() => {
    a?.stop();
    b?.stop();
    postgres?.stop();
  });

  /** What a change told the clients: the same on both replicas, although the other one hears of it through the database. */
  const heardByBoth = async (what: string) => {
    const [first, second] = [await a.next(`${what} on a`), await b.next(`${what} on b`)];
    assert.deepEqual(first, second, what);
    return first;
  };
  const uri = (record: unknown) => `horizon://applications/${encodeURIComponent(String(record))}`;

  it("reach the clients of every replica, once and with everything they need", async () => {
    const crm = await a.call("create", "application", { name: "CRM", businessDomain: "Sales", description: "x".repeat(3900) });
    const created = await heardByBoth("CRM");
    assert.deepEqual([created.heard, created.listChanged], [[`application ${crm.id}`], true]);
    assert.ok(created.uris.includes(uri("CRM")) && created.uris.includes(uri(crm.id)));

    const erp = await b.call("create", "application", { name: "ERP", businessDomain: "Finance" });
    await heardByBoth("ERP");
    const orders = await b.call("create", "interface", { name: "Orders", sourceApplicationId: crm.id, targetApplicationId: erp.id });
    const flow = await heardByBoth("Orders");
    assert.deepEqual([flow.listChanged, flow.uris.includes(uri(crm.id)), flow.uris.includes(uri(erp.id))], [false, true, true], "both ends of the interface");
    const order = await a.call("create", "dataObject", { name: "Order" });
    await heardByBoth("Order");
    await a.call("create", "interfaceDataObject", { interfaceId: orders.id, dataObjectId: order.id });
    const linked = await heardByBoth("the data object of an interface");
    assert.ok([crm, erp].every(({ id }) => linked.uris.includes(uri(id))), "the link names neither of them, but both show it");
    await b.call("delete", "dataObject", order.id);
    const unlinked = await heardByBoth("the data object is gone");
    assert.ok([crm, erp].every(({ id }) => unlinked.uris.includes(uri(id))));

    await b.call("update", "application", crm.id, { owner: "Ana" });
    assert.equal((await heardByBoth("owner")).listChanged, false);
    await a.call("update", "application", crm.id, { description: "x".repeat(3901) });
    assert.equal((await heardByBoth("description")).listChanged, true, "the description is part of the list");
    await b.call("update", "application", crm.id, { name: "Customer Hub" });
    const renamed = await heardByBoth("name");
    assert.ok(renamed.uris.includes(uri("CRM")) && renamed.uris.includes(uri("Customer Hub")));
    await a.call("delete", "application", crm.id);
    assert.equal((await heardByBoth("delete")).heard?.length, 2, "with the interface that went along");
    await sleep(200);
    assert.deepEqual([a.heard.length, b.heard.length], [0, 0], "nothing arrives twice");
  });

  it("say nothing about a change that was rolled back", async () => {
    await a.call("fail");
    await sleep(200);
    assert.deepEqual([a.heard.length, b.heard.length], [0, 0]);
  });

  it("ask for a reload when the change is too large for a notification", async () => {
    await a.call("bulk", Array.from({ length: 300 }, (_, i) => `Bulk ${i} ä`));
    assert.equal((await a.next("bulk on a")).heard?.length, 300);
    const other = await b.next("bulk on b");
    assert.deepEqual([other.heard, other.listChanged], [null, true]);
  });

  it("come back after the connection was lost, with a reload for what was missed", async () => {
    postgres.restart();
    for (const replica of [a, b]) assert.equal((await replica.next("reload after the restart")).heard, null);
    const app = await a.call("create", "application", { name: "After the restart", businessDomain: "X" });
    assert.deepEqual((await b.next("after the restart")).heard, [`application ${app.id}`]);
    assert.equal((await a.next("own change")).heard?.length, 1);
  });
});
