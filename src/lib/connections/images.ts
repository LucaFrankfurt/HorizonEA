import type { Component } from "./types";
import { leadingNumber } from "./versions";

/** PostgreSQL with an extension, tagged with the version of the extension first: "2.17.2-pg16". */
const EXTENSION_FIRST = new Set([
  "pgvector/pgvector",
  "ankane/pgvector",
  "timescale/timescaledb",
  "timescale/timescaledb-ha",
  "tensorchord/pgvecto-rs",
  "tensorchord/vchord-postgres",
  "paradedb/paradedb",
]);
/** The commercial editions of SonarQube are a product of their own, with other dates. */
const SONARQUBE_SERVER = /developer|enterprise|datacenter/;
/** These name their releases: "bookworm-slim". */
const CODENAMED = new Set(["library/debian", "library/ubuntu"]);

function versionOf(path: string, tag: string): string | null {
  if (EXTENSION_FIRST.has(path)) return tag.match(/pg(\d+(?:\.\d+)*)/i)?.[1] ?? null;
  // A tag like "3b5f2c1" is a commit and no version.
  const number = tag.match(/^v?(\d+(?:\.\d+)*)(?![0-9a-z])/i)?.[1];
  if (number || !CODENAMED.has(path)) return number ?? null;
  return tag.match(/^(?!latest)[a-z]+/)?.[0] ?? null;
}

/**
 * A Docker image, e.g. "postgres:17-alpine" or "ghcr.io/acme/base:1.2@sha256:…".
 * The registry is left out of the purl, because many of them mirror images of
 * Docker Hub; the last two parts of the path tell what it is. Undefined when the
 * text is no reference to an image.
 */
export function imageComponent(reference: string, source: string): Component | undefined {
  const [, name, tag = ""] = reference.trim().replace(/@.*$/, "").match(/^((?:[\w.-]+(?::\d+)?\/)?[\w.-]+(?:\/[\w.-]+)*)(?::([\w.-]*))?$/) ?? [];
  // Docker allows no "-" there: it is left over from a variable without a value, e.g. "build-$TARGETARCH".
  if (!name || /(^|\/)-|-(\/|$)/.test(name)) return undefined;
  const parts = name.split("/");
  const registry = parts.length > 1 && /[.:]|^localhost$/.test(parts[0]) ? parts.shift()! : "docker.io";
  const hub = /(^|\.)docker\.io$/.test(registry);
  if (hub && parts.length === 1) parts.unshift("library");
  const image = parts.slice(-2).join("/").toLowerCase();
  const path = image === "library/sonarqube" && SONARQUBE_SERVER.test(tag) ? `${image}-server` : image;
  return { purl: `pkg:docker/${path}`, name: hub ? parts.join("/").replace(/^library\//, "") : name, version: versionOf(path, tag), source };
}

/** Systems that call themselves something else than the rest of the world does. Raspbian has the releases of Debian. */
const SYSTEMS: Record<string, string> = {
  "Debian GNU/Linux": "debian",
  "Raspbian GNU/Linux": "debian",
  "Fedora Linux": "fedora",
  "CentOS Linux": "centos",
  "Oracle Linux Server": "oracle-linux",
};

/** An operating system as it introduces itself in /etc/os-release, e.g. "Debian GNU/Linux 12 (bookworm)". */
export function osComponent(text: string, source: string): Component {
  const [, system, version] = text.trim().match(/^(.*?)(?: v?(\d.*))?$/s)!;
  return { purl: `pkg:generic/${SYSTEMS[system] ?? encodeURIComponent(system.toLowerCase())}`, name: text.trim(), version: leadingNumber(version ?? ""), source };
}
