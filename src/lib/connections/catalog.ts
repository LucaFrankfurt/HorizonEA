import { ApiError } from "../api/errors";
import type { TechCategory } from "../domain";
import { askEol, datesOfRelease, eolLookupEnabled, findRelease, type Product as ProductName, type Release } from "../eol-lookup";
import type { Component, FoundTechnology, Unresolved } from "./types";

/**
 * Finds the product and release cycle of components in the index of
 * https://endoflife.date. The whole index is read at once: a repository has
 * hundreds of dependencies, and only a few of them are listed there.
 */
const TIMEOUT_MS = 30_000;
const KEEP_MS = 12 * 60 * 60_000;

export interface Product extends ProductName {
  category: string;
  identifiers: { type: string; id: string }[];
  releases: Release[];
}

export interface Catalog {
  /** Packages that endoflife.date does not list are left out: there is nothing to say about them. */
  resolve(components: Component[]): { technologies: FoundTechnology[]; unresolved: Unresolved[] };
  resolveOs(system: Component): FoundTechnology | Unresolved;
}

const CATEGORIES: Record<string, TechCategory> = {
  lang: "Language",
  framework: "Framework",
  database: "Database",
  os: "Operating System",
  "server-app": "Middleware",
};

/** What the index lacks: purl → product. */
const ALIASES: Record<string, string> = {
  "pkg:composer/drupal/core-recommended": "drupal",
  "pkg:composer/symfony/framework-bundle": "symfony",
  "pkg:composer/typo3/cms-core": "typo3",
  "pkg:docker/ankane/pgvector": "postgresql",
  "pkg:docker/clickhouse/clickhouse-server": "clickhouse",
  "pkg:docker/dotnet/aspnet": "dotnet",
  "pkg:docker/dotnet/runtime": "dotnet",
  "pkg:docker/dotnet/sdk": "dotnet",
  "pkg:docker/elasticsearch/elasticsearch": "elasticsearch",
  "pkg:docker/gitlab/gitlab-ce": "gitlab",
  "pkg:docker/gitlab/gitlab-ee": "gitlab",
  "pkg:docker/goauthentik/server": "authentik",
  "pkg:docker/grafana/grafana-enterprise": "grafana",
  "pkg:docker/grafana/grafana-oss": "grafana",
  "pkg:docker/immich-app/postgres": "postgresql",
  "pkg:docker/jenkins/jenkins": "jenkins",
  "pkg:docker/kibana/kibana": "kibana",
  "pkg:docker/logstash/logstash": "logstash",
  "pkg:docker/mssql/server": "mssqlserver",
  "pkg:docker/nginxinc/nginx-unprivileged": "nginx",
  "pkg:docker/paradedb/paradedb": "postgresql",
  "pkg:docker/pgvector/pgvector": "postgresql",
  "pkg:docker/postgis/postgis": "postgresql",
  "pkg:docker/rockylinux/rockylinux": "rocky-linux",
  "pkg:docker/serversideup/php": "php",
  "pkg:docker/sonatype/nexus3": "nexus",
  "pkg:docker/supabase/postgres": "postgresql",
  "pkg:docker/tensorchord/pgvecto-rs": "postgresql",
  "pkg:docker/tensorchord/vchord-postgres": "postgresql",
  "pkg:docker/timescale/timescaledb": "postgresql",
  "pkg:docker/timescale/timescaledb-ha": "postgresql",
};
/** Collections in which an image is called like its product, e.g. the official images of Docker Hub. */
const NAMED_LIKE_PRODUCT = /^pkg:(?:generic|docker\/(?:library|bitnami|bitnamilegacy))\/(.+)$/;

/** One spelling for components and index: decoded and without qualifiers, images of other registries like those of Docker Hub. */
function normalPurl(purl: string): string {
  const [id, qualifiers = ""] = purl.replace(/%([0-9a-f]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16))).toLowerCase().split("?");
  if (!id.startsWith("pkg:oci/")) return id;
  const folders = new URLSearchParams(qualifiers).get("repository_url")?.split("/").slice(1) ?? [];
  return `pkg:docker/${[...folders.slice(-1), id.slice("pkg:oci/".length)].join("/")}`;
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const isImage = (component: Component) => component.purl.startsWith("pkg:docker/");

export function buildCatalog(index: Product[]): Catalog {
  // Only what is needed: the answer itself has several megabytes.
  const products = index.map(({ name, label, aliases, category, releases }) => ({
    ...{ name, label, aliases, category },
    releases: releases.map(({ name, label, codename, releaseDate, isEol, eolFrom, eoesFrom }) => ({ name, label, codename, releaseDate, isEol, eolFrom, eoesFrom })),
  }));
  type Known = (typeof products)[number];
  const byPurl = new Map<string, Known[]>();
  for (const [i, { identifiers }] of index.entries()) {
    for (const purl of identifiers.flatMap(({ type, id }) => (type === "purl" ? [normalPurl(id)] : []))) {
      byPurl.set(purl, [...(byPurl.get(purl) ?? []), products[i]]);
    }
  }

  /** For the same comparison as in `guessProduct`, but at once: a long file names thousands of things. */
  const byName = new Map<string, Known>();
  for (const product of products) {
    // Nothing is left of a name in another script. It would stand for everything that has no name here.
    for (const name of [product.name, product.label, ...product.aliases].map(squash)) if (name && !byName.has(name)) byName.set(name, product);
  }

  /** Usually one. Varnish is listed twice, before and after it was renamed. */
  function productsOf(purl: string): Known[] {
    const id = normalPurl(purl);
    const listed = byPurl.get(id);
    if (listed) return listed;
    const title = id.match(NAMED_LIKE_PRODUCT)?.[1];
    const named = byName.get(squash(ALIASES[id] ?? title?.replace(/\blts\b/, "") ?? ""));
    if (named) return [named];
    // Images are often called like their repository on GitHub, e.g. grafana/grafana.
    return byPurl.get(id.replace("pkg:docker/", "pkg:github/")) ?? [];
  }

  function releaseOf({ releases }: Known, version: string) {
    const within = releases.filter((r) => r.name.startsWith(`${version}.`));
    return findRelease(releases, version) ?? releases.find((r) => r.codename?.toLowerCase().split(" ")[0] === version) ?? (within.length === 1 ? within[0] : undefined);
  }

  function find(component: Component): FoundTechnology | { product: string | null; reason: string } {
    const { version } = component;
    const found = productsOf(component.purl);
    if (!found.length) return { product: null, reason: "endoflife.date does not list it" };
    const unknown = (reason: string) => ({ product: found[0].name, reason });
    for (const product of found) {
      const release = version && releaseOf(product, version);
      if (!release) continue;
      return {
        product: product.name,
        name: product.label,
        category: CATEGORIES[product.category] ?? "Infrastructure",
        cycle: release.name,
        version: version.startsWith(`${release.name}.`) ? version : null,
        ...datesOfRelease(release),
        sources: [component.source],
      };
    }
    if (!version || !/\d/.test(version)) return unknown(isImage(component) ? "The image tag does not fix the version" : "The version is not fixed");
    const cycles = found[0].releases.filter((r) => r.name.startsWith(`${version}.`)).map((r) => r.name);
    return unknown(cycles.length ? `Version ${version} can be one of several releases: ${cycles.slice(0, 5).join(", ")}` : `endoflife.date has no release ${version}`);
  }

  const unresolvedOf = ({ name, version, source }: Component, reason: string): Unresolved => ({ name, version, source, reason });

  return {
    resolve(components) {
      const technologies = new Map<string, FoundTechnology>();
      const open = new Map<string, { entry: Unresolved; product: string | null; image: boolean }>();
      for (const component of components) {
        const found = find(component);
        if ("reason" in found) {
          const entry = unresolvedOf(component, found.reason);
          if (found.product || isImage(component)) open.set(JSON.stringify(entry), { entry, product: found.product, image: isImage(component) });
          continue;
        }
        const key = `${found.product} ${found.cycle}`;
        const known = technologies.get(key);
        if (known) {
          known.version ??= found.version;
          known.sources = [...new Set([...known.sources, ...found.sources])];
        } else technologies.set(key, found);
      }
      // "node >=20" in package.json says nothing new when the Dockerfile names the version.
      const named = new Set<string | null>([...technologies.values()].map(({ product }) => product));
      const unresolved = [...open.values()].filter(({ product, image }) => image || !named.has(product));
      return { technologies: [...technologies.values()], unresolved: unresolved.map(({ entry }) => entry) };
    },
    resolveOs(system) {
      const found = find(system);
      return "reason" in found ? unresolvedOf(system, found.reason) : found;
    },
  };
}

let cached: { until: number; catalog: Promise<Catalog> } | undefined;

async function download(): Promise<Catalog> {
  const index = await askEol<Product[]>("/full", TIMEOUT_MS);
  if (!index) throw new ApiError(502, "endoflife.date does not offer its index any more");
  return buildCatalog(index);
}

/** The index, kept for 12 hours. Everybody who asks at the same time waits for the same answer. */
export async function loadCatalog(): Promise<Catalog> {
  if (!eolLookupEnabled()) throw new ApiError(403, "Connections need the lookup at endoflife.date, which is switched off on this instance (EOL_LOOKUP=false)");
  if (cached && Date.now() < cached.until) return cached.catalog;
  const entry = { until: Date.now() + KEEP_MS, catalog: download() };
  cached = entry;
  entry.catalog.catch(() => {
    if (cached === entry) cached = undefined;
  });
  return entry.catalog;
}
