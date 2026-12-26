import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";

/**
 * Makes sure that only one process opens the embedded database. PGlite itself
 * does not check: a second process would work on its own copy of the files, and
 * whoever writes last silently discards the changes of the other one.
 *
 * The lock is a file next to the database folder, or in it when the parent folder
 * is not writable, e.g. because the folder is a mounted volume. Its owner touches
 * it every two seconds. A process id alone proves nothing: containers reuse them,
 * and do not see the ones of each other. So a lock counts as abandoned when nobody
 * touches it for a while. It stays in use while its process exists, even when that
 * one is suspended, and a short while is enough when the process is gone.
 */
const HEARTBEAT_MS = 2_000;
const ABANDONED_MS = 10_000;

interface Owner {
  token: string;
  pid: number;
  /** When the process started, to tell it from a later one with the same id. */
  started?: string;
  host: string;
}

/** Runs as a worker. Touches the lock as long as it is ours, and reports when it is not. */
const HEARTBEAT = `
  const { existsSync, readFileSync, utimesSync } = require("node:fs");
  const { parentPort, workerData: { file, folder, token, interval } } = require("node:worker_threads");
  const timer = setInterval(() => {
    let owner;
    try {
      owner = JSON.parse(readFileSync(file, "utf8")).token;
    } catch (error) {
      // Gone together with the folder: somebody cleans up. Unreadable: it is just being written.
      if (error.code !== "ENOENT" || !existsSync(folder)) return;
    }
    if (owner === token) {
      try { utimesSync(file, new Date(), new Date()); } catch {}
    } else {
      clearInterval(timer);
      parentPort.postMessage("lost");
    }
  }, interval);
`;

/** Folders this process has open. */
const held = new Set<string>();

function read(file: string): { owner: Owner; touched: number } | null {
  try {
    return { owner: JSON.parse(readFileSync(file, "utf8")) as Owner, touched: statSync(file).mtimeMs };
  } catch {
    return null; // released in the meantime, or damaged
  }
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"; // exists, but belongs to another user
  }
}

/** Start time of a process in whatever form the system has; undefined when it does not tell. */
function startOf(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]; // the name in brackets may contain spaces
    }
    if (process.platform !== "win32") return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim() || undefined;
  } catch {
    // no such process, or no permission
  }
  return undefined;
}

/** Whether the owner still uses the database. Waits for a sign of life when that is not obvious. */
async function isInUse(file: string): Promise<boolean> {
  const first = read(file);
  if (!first) return false;
  const { pid, started, host } = first.owner;
  const fresh = Date.now() - first.touched < HEARTBEAT_MS * 2;
  let patience = ABANDONED_MS;
  if (host === hostname()) {
    const now = started && pid !== process.pid ? startOf(pid) : undefined;
    if (now && now === started) return true;
    // Our own id on a lock we do not hold was left by a predecessor, e.g. process 1 of a restarted container.
    const gone = pid === process.pid || !isRunning(pid) || !!now;
    if (gone && !fresh) return false;
    if (!gone && fresh) return true;
    if (gone) patience = HEARTBEAT_MS * 1.5;
  }
  for (const until = Date.now() + patience; Date.now() < until; await sleep(250)) {
    const now = read(file);
    if (!now) return false;
    if (now.touched !== first.touched || now.owner.token !== first.owner.token) return true;
  }
  return false;
}

const inUse = (dataDir: string) =>
  new Error(
    `The embedded database in ${dataDir} is already open in another process. It can only be used by one at a time: stop the other process, e.g. "npm run dev", or use the running app instead.`,
  );

/** Writes the lock file; false when the folder it belongs in is not writable. */
async function take(file: string, owner: Owner, dataDir: string): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(file, JSON.stringify(owner), { flag: "wx" });
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "EACCES" || code === "EPERM" || code === "EROFS") return false;
      if (code !== "EEXIST") throw error;
      if (attempt > 2 || (await isInUse(file))) throw inUse(dataDir);
      remove(file);
      continue;
    }
    // Two processes may have taken over an abandoned lock at the same moment; the later one wins.
    await sleep(50);
    if (read(file)?.owner.token === owner.token) return true;
  }
}

function remove(file: string) {
  try {
    unlinkSync(file);
  } catch {
    // someone else removed it first
  }
}

/** Locks the database folder and returns the function that releases it. Throws when it is in use. */
export async function lockDataDir(dataDir: string): Promise<() => void> {
  const folder = path.resolve(dataDir);
  const [beside, inside] = [`${folder}.lock`, path.join(folder, "horizon.lock")];
  if (held.has(folder)) throw inUse(dataDir);
  held.add(folder);
  const owner: Owner = { token: randomUUID(), pid: process.pid, started: startOf(process.pid), host: hostname() };
  let file = beside;
  try {
    if (!(await take(beside, owner, dataDir))) {
      file = inside;
      if (existsSync(beside) && (await isInUse(beside))) throw inUse(dataDir);
      if (!(await take(inside, owner, dataDir))) throw new Error(`The embedded database in ${dataDir} cannot be opened: the folder is not writable for this process.`);
    } else if (existsSync(inside) && (await isInUse(inside))) {
      // Its owner may have fewer rights than we have, so it could not write next to the folder.
      remove(beside);
      throw inUse(dataDir);
    }
  } catch (error) {
    held.delete(folder);
    throw error;
  }

  // In a thread of its own: a large import keeps the main one busy for longer than others would wait.
  let released = false;
  const heartbeat = new Worker(HEARTBEAT, { eval: true, execArgv: [], env: {}, workerData: { file, folder, token: owner.token, interval: HEARTBEAT_MS } });
  heartbeat.unref();
  heartbeat.on("message", () => {
    if (released) return;
    console.error(`[horizon-ea] Another process has taken over the embedded database in ${dataDir}. Stopping, because both would overwrite each other's changes.`);
    process.exit(1);
  });
  heartbeat.on("error", (error) => console.error("[horizon-ea] The lock of the embedded database is no longer renewed:", error));

  const release = () => {
    released = true;
    void heartbeat.terminate();
    process.off("exit", release);
    held.delete(folder);
    if (read(file)?.owner.token === owner.token) remove(file);
  };
  process.on("exit", release);
  return release;
}
