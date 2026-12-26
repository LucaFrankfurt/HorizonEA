import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { lockDataDir } from "../src/lib/db/lock";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const folder = mkdtempSync(path.join(tmpdir(), "horizon-lock-"));
const dir = path.join(folder, "db");
const file = `${dir}.lock`;
const children: ChildProcess[] = [];

/** Runs a script of the project from a foreign folder, as an MCP host or a cron job would. */
function script(name: string, args: string[], env: Record<string, string>) {
  const inherited = { ...process.env };
  delete inherited.DATABASE_URL;
  delete inherited.PGLITE_DATA_DIR;
  const child = spawn(path.join(root, "node_modules/.bin/tsx"), [path.join(root, "scripts", name), ...args], { cwd: tmpdir(), env: { ...inherited, ...env } });
  children.push(child);
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  return new Promise<{ code: number | null; output: string }>((resolve) => child.on("exit", (code) => resolve({ code, output })));
}

describe("embedded database lock", () => {
  afterEach(() => rmSync(file, { force: true }));
  after(() => {
    children.forEach((child) => child.kill("SIGKILL"));
    rmSync(folder, { recursive: true, force: true });
  });

  it("refuses a second opener while the first one lives, and frees the folder on release", async () => {
    const release = await lockDataDir(dir);
    await assert.rejects(lockDataDir(dir), /already open/, "not even twice in one process");
    const second = await script("seed.ts", ["--reset"], { PGLITE_DATA_DIR: dir });
    assert.equal(second.code, 1);
    assert.match(second.output, /Using the embedded database in .*\n.*already open in another process.*npm run dev/s);
    assert.ok(!existsSync(dir) || !existsSync(path.join(dir, "PG_VERSION")), "the database was not touched");
    release();
    assert.ok(!existsSync(file));
    (await lockDataDir(dir))();
  });

  it("takes over locks nobody uses any more", async () => {
    const foreign = (pid: number, host: string) => writeFileSync(file, JSON.stringify({ token: "old", pid, host }));
    const old = new Date(Date.now() - 60_000);

    for (const pid of [process.pid, 2 ** 22 + 1]) {
      // The same process id after a container restart, and a process that no longer runs.
      foreign(pid, hostname());
      utimesSync(file, old, old);
      const started = Date.now();
      (await lockDataDir(dir))();
      assert.ok(Date.now() - started < 1_000, "at once");
      foreign(pid, hostname()); // it has just crashed
      (await lockDataDir(dir))();
    }
    writeFileSync(file, ""); // damaged
    utimesSync(file, old, old);
    (await lockDataDir(dir))();
  });

  it("leaves the lock to a process that is only suspended", async () => {
    const child = spawn("sleep", ["60"]);
    children.push(child);
    const stat = existsSync("/proc/self/stat") ? readFileSync(`/proc/${child.pid}/stat`, "utf8") : undefined;
    if (!stat) return; // the start time is looked up in another way there
    const old = new Date(Date.now() - 60_000);
    const owner = (started: string) => {
      writeFileSync(file, JSON.stringify({ token: "other", pid: child.pid, started, host: hostname() }));
      utimesSync(file, old, old);
    };
    owner(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    await assert.rejects(lockDataDir(dir), /already open/);
    owner("1"); // the same id, but another process
    (await lockDataDir(dir))();
  });

  it("uses a file in the folder when the parent is not writable, and finds the one of others", { skip: process.getuid?.() !== 0 && "needs to switch users" }, async () => {
    const volume = mkdtempSync(path.join(tmpdir(), "horizon-volume-"));
    const data = path.join(volume, "data");
    mkdirSync(data);
    chownSync(data, 65534, 65534);
    chmodSync(volume, 0o755);
    const code = `const { lockDataDir } = await import(${JSON.stringify(path.join(root, "src/lib/db/lock.ts"))}); process.setgid(65534); process.setuid(65534); await lockDataDir(${JSON.stringify(data)}); console.log("locked"); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: root });
    children.push(child);
    let output = "";
    child.stderr.on("data", (chunk) => (output += chunk));
    await new Promise<void>((resolve) => {
      child.stdout.on("data", (chunk) => String(chunk).includes("locked") && resolve());
      child.on("exit", () => resolve());
    });
    assert.ok(existsSync(path.join(data, "horizon.lock")), output);
    await assert.rejects(lockDataDir(data), /already open/, "also for somebody who could write next to it");
    assert.ok(!existsSync(`${data}.lock`));
    child.kill("SIGKILL");
    rmSync(volume, { recursive: true, force: true });
  });

  it("believes a heartbeat rather than a process id it cannot see", { timeout: 30_000 }, async () => {
    // Two containers with the same host name do not see each other's processes.
    writeFileSync(file, JSON.stringify({ token: "neighbour", pid: 2 ** 22 + 1, host: hostname() }));
    const beat = setTimeout(() => utimesSync(file, new Date(Date.now() + 5_000), new Date(Date.now() + 5_000)), 1_500);
    await assert.rejects(lockDataDir(dir), /already open/);
    clearTimeout(beat);
  });

  it("keeps the heartbeat going while the process is busy", { timeout: 30_000 }, async () => {
    const release = await lockDataDir(dir);
    const before = statSync(file).mtimeMs;
    for (const until = Date.now() + 5_000; Date.now() < until; ); // like the import of a large file
    assert.ok(statSync(file).mtimeMs - before > 3_000);
    release();
  });

  it("stops a process whose lock was taken over", { timeout: 30_000 }, async () => {
    const holder = `const { lockDataDir } = await import(${JSON.stringify(path.join(root, "src/lib/db/lock.ts"))}); await lockDataDir(${JSON.stringify(dir)}); console.log("locked"); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", holder], { cwd: root });
    children.push(child);
    await new Promise<void>((resolve) => child.stdout.on("data", (chunk) => String(chunk).includes("locked") && resolve()));
    writeFileSync(file, JSON.stringify({ token: "other", pid: process.pid, host: hostname() }));
    let output = "";
    child.stderr.on("data", (chunk) => (output += chunk));
    assert.equal(await new Promise((resolve) => child.on("exit", resolve)), 1);
    assert.match(output, /Another process has taken over the embedded database/);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).token, "other", "the lock of the new owner stays");
  });

  it("waits for a sign of life when the owner is on another host", { timeout: 30_000 }, async () => {
    writeFileSync(file, JSON.stringify({ token: "old", pid: 1, host: "replaced-container" }));
    const started = Date.now();
    const beat = setTimeout(() => utimesSync(file, new Date(Date.now() + 5_000), new Date(Date.now() + 5_000)), 1_000);
    await assert.rejects(lockDataDir(dir), /already open/);
    clearTimeout(beat);
    assert.ok(Date.now() - started < 5_000, "a heartbeat ends the wait");

    const release = await lockDataDir(dir); // no heartbeat any more: abandoned
    assert.equal(JSON.parse(readFileSync(file, "utf8")).host, hostname());
    release();
  });
});

describe("database scripts", () => {
  after(() => children.forEach((child) => child.kill("SIGKILL")));

  it("say which database they use and never show its password", async () => {
    const { code, output } = await script("migrate.ts", [], { DATABASE_URL: "postgres://horizon:s3cret@127.0.0.1:1/ea" });
    assert.equal(code, 1);
    assert.match(output, /Using the PostgreSQL database "ea" on 127\.0\.0\.1:1/);
    assert.doesNotMatch(output, /s3cret/);
  });

  it("read .env from the project folder like the app does", () => {
    // `loadEnvConfig` is Next's own loader; this pins that the scripts call it for the project root before anything else.
    for (const name of ["migrate.ts", "seed.ts"]) {
      const source = readFileSync(path.join(root, "scripts", name), "utf8");
      assert.match(source, /^import "\.\/env";$/m, name);
      assert.ok(source.indexOf('import "./env"') < source.indexOf("import {"), `${name} loads it first`);
    }
    assert.match(readFileSync(path.join(root, "scripts/env.ts"), "utf8"), /loadEnvConfig\(root/);
  });
});
