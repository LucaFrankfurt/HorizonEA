import { leadingNumber } from "./versions";

/** The installed version of a package, for the package.json in `folder` (relative to the lock file, "" = next to it). */
type Lock = (folder: string, name: string, range: string) => string | undefined;

/** Lock file version 2 and 3. It lists every workspace. Their packages are usually hoisted: they are in a folder further up. */
function packageLock(text: string): Lock {
  const { packages = {} } = JSON.parse(text) as { packages?: Record<string, { version?: string } | undefined> };
  /** Per package the folders that have it. Looking into each folder further up would take minutes in a very deep one. */
  const places = new Map<string, { folder: string; version: string }[]>();
  for (const path in packages) {
    const version = packages[path]?.version;
    const end = path.lastIndexOf("node_modules/");
    if (!version || end < 0) continue;
    const name = path.slice(end + "node_modules/".length);
    if (!places.has(name)) places.set(name, []);
    places.get(name)!.push({ folder: path.slice(0, end), version });
  }
  return (folder, name) => {
    if (folder && !packages[folder]) return undefined; // a project of its own
    const above = places.get(name)?.filter((place) => `${folder}/`.startsWith(place.folder)) ?? [];
    return above.sort((a, b) => b.folder.length - a.folder.length)[0]?.version; // the nearest one
  };
}

const unquoted = (text: string) => text.trim().replace(/^(["'])(.*)\1$/, "$2");

/** From lock file version 6 on. The keys lead to "importers / apps/web / dependencies / next / version", or start with "dependencies". */
function pnpmLock(text: string): Lock {
  const versions = new Map<string, string>();
  const keys: string[] = [];
  for (const line of text.split("\n")) {
    const [, indent, key, value] = line.match(/^( *)('[^']+'|"[^"]+"|[^\s#'"][^:]*):(?: +(\S.*))?$/) ?? [];
    if (key === undefined) continue;
    keys.length = indent.length / 2;
    keys.push(unquoted(key));
    const [folder, section, name, field] = keys[0] === "importers" ? keys.slice(1) : [".", ...keys];
    if (section === "dependencies" && field === "version" && value) versions.set(`${folder === "." ? "" : folder}|${name}`, unquoted(value));
  }
  return (folder, name) => versions.get(`${folder}|${name}`);
}

/** Classic and Berry. The entries carry the ranges they answer: `"next@npm:^16.0.0, next@npm:^16.4.0":` */
function yarnLock(text: string): Lock {
  const versions = new Map<string, string>();
  for (const [, ranges, version] of text.matchAll(/^(\S.*):\r?\n +version:? "?([^"\s]+)/gm)) {
    for (const range of ranges.replace(/"/g, "").split(/, */)) versions.set(range.replace(/(.)@npm:/, "$1@"), version);
  }
  return (_folder, name, range) => versions.get(`${name}@${range}`);
}

const FORMATS: Record<string, (text: string) => Lock> = { "package-lock.json": packageLock, "pnpm-lock.yaml": pnpmLock, "yarn.lock": yarnLock };

export const isLockfile = (path: string) => Object.hasOwn(FORMATS, path.slice(path.lastIndexOf("/") + 1));

/** Null for a file that cannot be read, and for versions that are none, e.g. "link:../ui". */
export function readLock(fileName: string, text: string): (...args: Parameters<Lock>) => string | null {
  try {
    const lock = FORMATS[fileName](text);
    return (...args) => leadingNumber(lock(...args) ?? "");
  } catch {
    return () => null;
  }
}
