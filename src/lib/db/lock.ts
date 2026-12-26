import { randomUUID } from "node:crypto";
import { readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Makes sure that only one process opens the embedded database. PGlite itself
 * does not check: a second process would work on its own copy of the files, and
 * whoever writes last silently discards the changes of the other one.
 *
 * The lock is a file next to the database folder. Its owner touches it every two
 * seconds. A process id alone proves nothing, because containers reuse them, so a
 * lock counts as abandoned when nobody touches it for a while.
 */
const HEARTBEAT_MS = 2_000;
const ABANDONED_MS = 10_000;

interface Owner {
  token: string;
  pid: number;
  host: string;
}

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

/** Whether the owner still uses the database. Waits for a sign of life when that is not obvious. */
async function isInUse(file: string): Promise<boolean> {
  const first = read(file);
  if (!first) return false;
  const { pid, host } = first.owner;
  if (host === hostname()) {
    // Our own id on a lock we do not hold was left by a predecessor, e.g. process 1 of a restarted container.
    if (pid === process.pid || !isRunning(pid)) return false;
    if (Date.now() - first.touched < HEARTBEAT_MS * 2) return true;
  }
  for (const until = Date.now() + ABANDONED_MS; Date.now() < until; await sleep(250)) {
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

/** Locks the database folder and returns the function that releases it. Throws when it is in use. */
export async function lockDataDir(dataDir: string): Promise<() => void> {
  const file = `${path.resolve(dataDir)}.lock`;
  if (held.has(file)) throw inUse(dataDir);
  held.add(file);
  const owner: Owner = { token: randomUUID(), pid: process.pid, host: hostname() };
  const isOurs = () => read(file)?.owner.token === owner.token;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        writeFileSync(file, JSON.stringify(owner), { flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (attempt > 2 || (await isInUse(file))) throw inUse(dataDir);
        try {
          unlinkSync(file);
        } catch {
          // someone else removed it first
        }
        continue;
      }
      // Two processes may have taken over an abandoned lock at the same moment; the later one wins.
      await sleep(50);
      if (isOurs()) break;
    }
  } catch (error) {
    held.delete(file);
    throw error;
  }

  const heartbeat = setInterval(() => {
    try {
      utimesSync(file, new Date(), new Date());
    } catch {
      // the folder was deleted while the app runs
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const release = () => {
    clearInterval(heartbeat);
    process.off("exit", release);
    held.delete(file);
    if (isOurs()) unlinkSync(file);
  };
  process.on("exit", release);
  return release;
}
