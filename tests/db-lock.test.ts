import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

    foreign(process.pid, hostname()); // the same process id after a container restart
    (await lockDataDir(dir))();
    foreign(2 ** 22 + 1, hostname()); // a process that no longer runs
    (await lockDataDir(dir))();
    writeFileSync(file, ""); // damaged
    utimesSync(file, old, old);
    (await lockDataDir(dir))();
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
