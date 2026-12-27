import { imageComponent } from "./images";
import { isLockfile, readLock } from "./lockfiles";
import type { Component } from "./types";
import { fixedVersion, leadingNumber } from "./versions";

/**
 * Finds out what a repository is built with, from the text of its files. The
 * parsers look only for names and versions: what they do not understand yields
 * nothing and never stops the others.
 */

/** Null = the lock file does not know the package, or there is none. */
type InstalledVersion = (name: string, range: string) => string | null;
type Parser = (text: string, source: string, installed: InstalledVersion) => Component[];

const runtime = (name: string, version: string | null, source: string): Component => ({ purl: `pkg:generic/${name}`, name, version, source });

function packageJson(text: string, source: string, installed: InstalledVersion): Component[] {
  const { dependencies, engines } = JSON.parse(text) as { dependencies?: Record<string, unknown>; engines?: { node?: unknown } };
  const packages = Object.entries(dependencies ?? {}).flatMap(([key, value]) => {
    const [, name = key, range] = String(value).match(/^(?:npm:(@?[^@]+)@)?(.*)$/) ?? [];
    // Workspaces, files and Git: nothing that has releases. "catalog:" stands for a range kept elsewhere.
    if (/[:/]/.test(range) && !range.startsWith("catalog:")) return [];
    return [{ purl: `pkg:npm/${name.replace("@", "%40")}`, name, version: installed(key, range) ?? fixedVersion(range), source }];
  });
  return [...(typeof engines?.node === "string" ? [runtime("node", fixedVersion(engines.node), source)] : []), ...packages];
}

function composerJson(text: string, source: string): Component[] {
  const { require = {} } = JSON.parse(text) as { require?: Record<string, unknown> };
  return Object.entries(require).flatMap(([name, value]) => {
    const range = String(value).replaceAll("~", "~="); // "~8.1" allows 8.4 here, as "~=8.1" does in Python
    if (name === "php") return [runtime("php", fixedVersion(range, 2), source)];
    return name.includes("/") ? [{ purl: `pkg:composer/${name}`, name, version: fixedVersion(range), source }] : [];
  });
}

/** One line of requirements.txt, or one entry of pyproject.toml: `django[argon2] >=4.2,<5 ; python_version > "3.8"`. */
function pythonPackage(requirement: string, source: string): Component[] {
  const [, name, range = ""] = requirement.match(/^\s*([a-z0-9][\w.-]*)\s*(?:\[[^\]]*\]\s*)?([<>=!~][^;#\\]*)?(?:[;#\\].*)?$/i) ?? [];
  return name ? [{ purl: `pkg:pypi/${name.toLowerCase().replace(/[-_.]+/g, "-")}`, name, version: fixedVersion(range), source }] : [];
}

const requirementsTxt: Parser = (text, source) => text.split(/\r?\n/).flatMap((line) => pythonPackage(line.split("--hash=")[0], source));

function pyprojectToml(text: string, source: string): Component[] {
  const section = (name: string) => text.split(/^(?=\[)/m).find((part) => part.startsWith(`[${name}]`)) ?? "";
  const project = section("project");
  const python = (range: string | undefined) => (range ? [runtime("python", fixedVersion(range, 2), source)] : []);

  const strings: string[] = [];
  const list = project.split(/^dependencies\s*=\s*\[/m)[1] ?? "";
  for (const [token, , entry] of list.matchAll(/(["'])(.*?)\1|\]|#.*/g)) {
    if (token === "]") break;
    if (entry) strings.push(entry);
  }
  const poetry = [...section("tool.poetry.dependencies").matchAll(/^([\w.-]+)\s*=\s*(?:\{.*?\bversion\s*=\s*)?"([^"]*)"/gm)];
  return [
    ...python(project.match(/^requires-python\s*=\s*["'](.*?)["']/m)?.[1] ?? poetry.find(([, name]) => name === "python")?.[2]),
    ...strings.flatMap((entry) => pythonPackage(entry, source)),
    ...poetry.filter(([, name]) => name !== "python").flatMap(([, name, range]) => pythonPackage(name, source).map((found) => ({ ...found, version: fixedVersion(range) }))),
  ];
}

function goMod(text: string, source: string): Component[] {
  const modules = [...text.matchAll(/^[ \t]*(?:require\s+)?([\w-]+\.[\w.-]+\/\S+)\s+(v\d\S*)\s*(?:\/\/(?! indirect).*)?$/gm)];
  return [
    // The lines "go" and "toolchain" name the oldest version that works. A newer one that is installed is used instead.
    ...(/^go\s/m.test(text) ? [runtime("go", null, source)] : []),
    ...modules.map(([, name, version]) => ({ purl: `pkg:golang/${name}`, name, version: leadingNumber(version), source })),
  ];
}

/** Fills in $NAME, ${NAME} and ${NAME:-default}. What is unknown becomes empty. */
function fillIn(text: string, values = new Map<string, string>()): string {
  if (text.length > 1000) return ""; // longer than any image. Arguments made of each other could double it until the memory is full.
  const filled = text.replace(/\$(?:(\w+)|\{(\w+)(?::?-([^${}]*))?[^${}]*\})/g, (_, plain, name, fallback) => values.get(plain ?? name) || fallback || "");
  return filled === text ? text : fillIn(filled, values);
}

/** The images the stages start from, also those that are only needed to build. */
function dockerfile(text: string, source: string): Component[] {
  const values = new Map<string, string>();
  const stages = new Set(["scratch"]);
  const found: Component[] = [];
  let started = false;
  const lines = text.replace(/^[ \t]*#.*$/gm, "").replace(/\\\r?\n/g, " ").split(/\r?\n/);
  for (const line of lines) {
    // Only arguments in front of the first stage apply to FROM.
    const [, argument, value = ""] = (!started && line.match(/^\s*ARG\s+(\w+)(?:=("[^"]*"|'[^']*'|\S+))?/i)) || [];
    if (argument) values.set(argument, fillIn(value.replace(/^(["'])(.*)\1$/, "$2"), values));
    const [, reference, stage] = line.match(/^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?\s*$/i) ?? [];
    if (!reference) continue;
    started = true;
    const base = fillIn(reference, values);
    const image = stages.has(base.toLowerCase()) ? undefined : imageComponent(base, source);
    if (image) found.push(image);
    if (stage) stages.add(stage.toLowerCase());
  }
  return found;
}

/** The `image:` lines. Next to `build:` they only name the result. */
function compose(text: string, source: string): Component[] {
  const found: Component[] = [];
  /** The entries around the current line, one per indentation. */
  const blocks: { indent: number; image?: string; build?: boolean }[] = [];
  const closeBelow = (indent: number) => {
    while (blocks.length && blocks.at(-1)!.indent > indent) {
      const { image, build } = blocks.pop()!;
      const component = image && !build ? imageComponent(fillIn(image), source) : undefined;
      if (component) found.push(component);
    }
  };
  for (const line of text.split(/\r?\n/)) {
    const [, { length: indent } = "", entry] = line.match(/^(\s*)([^\s#].*)$/) ?? [];
    if (!entry) continue;
    closeBelow(indent);
    if (blocks.at(-1)?.indent !== indent) blocks.push({ indent });
    const block = blocks.at(-1)!;
    block.image = entry.match(/^image:\s*["']?([^\s"']+)/)?.[1] ?? block.image;
    block.build ||= entry.startsWith("build:");
  }
  closeBelow(-1);
  return found;
}

const versionFile = (name: string): Parser => (text, source) => {
  const line = text.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith("#"));
  return line ? [runtime(name, leadingNumber(line), source)] : [];
};

const toolVersions: Parser = (text, source) => [...text.matchAll(/^([\w-]+)[ \t]+(\S+)/gm)].map(([, name, version]) => runtime(name, leadingNumber(version), source));

/** Manifests make a folder an item of its own; the others only add to one. */
const FORMATS: { file: RegExp; manifest: boolean; parse: Parser }[] = [
  { file: /^package\.json$/, manifest: true, parse: packageJson },
  { file: /^composer\.json$/, manifest: true, parse: composerJson },
  { file: /^requirements\.txt$/, manifest: true, parse: requirementsTxt },
  { file: /^pyproject\.toml$/, manifest: true, parse: pyprojectToml },
  { file: /^go\.mod$/, manifest: true, parse: goMod },
  { file: /^(dockerfile(\.(?!dockerignore$)[\w.-]+)?|[\w.-]+\.dockerfile)$/i, manifest: true, parse: dockerfile },
  { file: /^(docker-)?compose([.-][\w.-]+)?\.ya?ml$/i, manifest: true, parse: compose },
  { file: /^\.(nvmrc|node-version)$/, manifest: false, parse: versionFile("node") },
  { file: /^\.python-version$/, manifest: false, parse: versionFile("python") },
  { file: /^\.tool-versions$/, manifest: false, parse: toolVersions },
];

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** "" for the root. */
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const formatOf = (path: string) => FORMATS.find(({ file }) => file.test(fileName(path)));

export const isManifest = (path: string) => !!formatOf(path)?.manifest;
/** Worth reading at all. */
export const isRelevant = (path: string) => !!formatOf(path) || isLockfile(path);

export function parseFile(path: string, text: string, installed: InstalledVersion = () => null): Component[] {
  try {
    return formatOf(path)?.parse(text, path, installed) ?? [];
  } catch {
    return [];
  }
}

/** Components per folder. Lock files count for their folder and everything below it. */
export function readFolders(files: { path: string; text: string }[]): Map<string, Component[]> {
  const locks = files
    .filter(({ path }) => isLockfile(path))
    .map(({ path, text }) => ({ folder: folderOf(path), version: readLock(fileName(path), text) }))
    .sort((a, b) => b.folder.length - a.folder.length); // the nearest one first
  const folders = new Map<string, Component[]>();
  for (const { path, text } of files) {
    if (!formatOf(path)) continue;
    const folder = folderOf(path);
    const above = locks
      .filter((lock) => !lock.folder || `${folder}/`.startsWith(`${lock.folder}/`))
      .map(({ folder: around, version }) => ({ version, within: around ? folder.slice(around.length + 1) : folder }));
    const installed: InstalledVersion = (name, range) => {
      for (const { version, within } of above) {
        const found = version(within, name, range);
        if (found) return found;
      }
      return null;
    };
    folders.set(folder, [...(folders.get(folder) ?? []), ...parseFile(path, text, installed)]);
  }
  return folders;
}
