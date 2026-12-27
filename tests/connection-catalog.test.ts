import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { buildCatalog, loadCatalog, type Product } from "../src/lib/connections/catalog";
import { parseFile } from "../src/lib/connections/components";
import { imageComponent, osComponent } from "../src/lib/connections/images";
import type { Component } from "../src/lib/connections/types";

const release = (name: string, eolFrom: string | null = null, over: object = {}) => ({ name, label: name, codename: null, releaseDate: "2024-01-01", isEol: false, eolFrom, ...over });
const product = (name: string, label: string, category: string, purls: string[], releases: Product["releases"], aliases: string[] = []): Product => ({
  name,
  label,
  category,
  aliases,
  identifiers: [{ type: "cpe", id: `cpe:/a:${name}` }, ...purls.map((id) => ({ type: "purl", id }))],
  releases,
});
/** An extract of https://endoflife.date/api/v1/products/full (schema 1.2.1, December 2026). */
const INDEX: Product[] = [
  product("debian", "Debian", "os", [], [release("13", "2030-06-30", { label: "13 (Trixie)", codename: "Trixie" }), release("12", "2028-06-30", { label: "12 (Bookworm)", codename: "Bookworm", eoesFrom: "2033-06-30" })]),
  product("ubuntu", "Ubuntu", "os", [], [release("24.04", "2029-05-31", { label: "24.04 'Noble Numbat' (LTS)", codename: "Noble Numbat", releaseDate: "2024-04-25", eoesFrom: "2034-04-25" }), release("22.04", "2027-04-21")], ["ubuntu-linux"]),
  product("alpine-linux", "Alpine Linux", "os", ["pkg:swid/alpine?tag_id=alpine"], [release("3.20", "2026-04-01")], ["alpine", "alpinelinux"]),
  product("rocky-linux", "Rocky Linux", "os", [], [release("9", "2032-05-31")], ["rocky", "rockylinux"]),
  product("almalinux", "AlmaLinux OS", "os", [], [release("9", "2032-05-31")], ["alma"]),
  product("fedora", "Fedora Linux", "os", [], [release("45", "2027-12-08")]),
  product("grafana", "Grafana", "server-app", ["pkg:github/grafana/grafana", "pkg:golang/github.com/grafana/grafana"], [release("11.2", "2025-05-27")]),
  product("horizon", "VMware Horizon", "app", [], [release("8")]),
  product("keda", "KEDA", "server-app", ["pkg:oci/keda?repository_url=ghcr.io/kedacore"], [release("2.16")]),
  product("nestjs", "NestJS", "framework", ["pkg:npm/%40nestjs/core"], [release("11")]),
  product("nextjs", "Next.js", "framework", ["pkg:npm/next", "pkg:github/vercel/next.js"], [release("16", "2027-10-22", { label: "16 (LTS)", releaseDate: "2025-10-22" }), release("15", "2027-01-31")]),
  product("nodejs", "Node.js", "framework", ["pkg:generic/node", "pkg:docker/library/node"], [release("24", "2028-04-30"), release("22", "2027-04-30", { eoesFrom: "2027-04-30" }), release("20", "2026-04-30")], ["node"]),
  product("php", "PHP", "lang", ["pkg:generic/php"], [release("8.4", "2028-12-31"), release("8.3", "2027-12-31")]),
  product("postgresql", "PostgreSQL", "database", ["pkg:docker/library/postgres"], [release("17", "2029-11-08"), release("16", "2028-11-09")], ["postgres"]),
  product("react", "React", "framework", ["pkg:npm/react"], [release("19"), release("18")]),
  product("redis", "Redis", "database", ["pkg:docker/library/redis"], [release("7.4", "2029-12-01"), release("7.2", "2029-12-01")]),
  product("sonarqube-community", "SonarQube Community Build", "server-app", [], [release("10", "2024-12-02")], ["sonarqube"]),
  product("sonarqube-server", "SonarQube Server", "server-app", [], [release("2025.4", "2027-01-30"), release("10", "2025-03-26")]),
  product("varnish", "Varnish", "server-app", ["pkg:docker/library/varnish"], [release("9.1")]),
  product("vinyl-cache", "Vinyl Cache", "server-app", ["pkg:docker/library/varnish"], [release("9.1"), release("7.6")]),
];
const catalog = buildCatalog(INDEX);

const images = (...references: string[]) => catalog.resolve(references.map((reference) => imageComponent(reference, "Docker image")!));
/** "product cycle", or "? reason" */
const only = (reference: string) => {
  const { technologies, unresolved } = images(reference);
  assert.equal(technologies.length + unresolved.length, 1, reference);
  return technologies[0] ? `${technologies[0].product} ${technologies[0].cycle}` : `? ${unresolved[0].reason}`;
};
const npm = (name: string, version: string | null, source = "package.json"): Component => ({ purl: `pkg:npm/${name}`, name, version, source });

describe("products and releases of components", () => {
  it("finds a package with its dates", () => {
    assert.deepEqual(catalog.resolve([npm("next", "16.4.6")]), {
      technologies: [{ product: "nextjs", name: "Next.js", category: "Framework", cycle: "16", version: "16.4.6", releaseDate: "2025-10-22", eolDate: "2027-10-22", extendedSupportEndDate: null, sources: ["package.json"] }],
      unresolved: [],
    });
    assert.equal(catalog.resolve([npm("%40nestjs/core", "11.0.1")]).technologies[0].product, "nestjs");
  });

  it("lists a product once per release, with everything that uses it", () => {
    const { technologies } = catalog.resolve([npm("react", "19.3.1", "a/package.json"), npm("react", "18.3.1", "b/package.json"), npm("react", "19", "c/package.json"), npm("react", "19.3.1", "a/package.json")]);
    assert.deepEqual(technologies.map((t) => [t.cycle, t.version, t.sources]), [["19", "19.3.1", ["a/package.json", "c/package.json"]], ["18", "18.3.1", ["b/package.json"]]]);
  });

  it("does not mention packages without lifecycle data, but images", () => {
    const { technologies, unresolved } = catalog.resolve([npm("left-pad", "1.3.0"), npm("left-pad", null), imageComponent("ghcr.io/acme/shop:1.0", "Dockerfile")!]);
    assert.deepEqual([technologies, unresolved], [[], [{ name: "ghcr.io/acme/shop", version: "1.0", source: "Dockerfile", reason: "endoflife.date does not list it" }]]);
  });

  it("explains what it cannot decide instead of guessing", () => {
    assert.equal(only("postgres:latest"), "? The image tag does not fix the version");
    assert.equal(only("debian:stable-slim"), "? The image tag does not fix the version");
    assert.equal(only("redis:7-alpine"), "? Version 7 can be one of several releases: 7.4, 7.2");
    assert.equal(only("postgres:42"), "? endoflife.date has no release 42");
    assert.deepEqual(catalog.resolve([npm("next", null)]).unresolved, [{ name: "next", version: null, source: "package.json", reason: "The version is not fixed" }]);
    assert.equal(images("postgres:latest", "postgres:latest").unresolved.length, 1);
  });

  it("does not take the oldest release of a range for the one in use", () => {
    const [symfony, react] = [product("symfony", "Symfony", "framework", [], [release("7.4", "2029-11-30"), release("7.0", "2024-07-31")]), INDEX.find((p) => p.name === "react")!];
    const { technologies, unresolved } = buildCatalog([symfony, react]).resolve([...parseFile("composer.json", '{"require":{"symfony/framework-bundle":"^7.0"}}'), ...parseFile("package.json", '{"dependencies":{"react":"^18.2.0"}}')]);
    assert.deepEqual([technologies.map((t) => [t.product, t.cycle, t.version]), unresolved.map((u) => u.reason)], [[["react", "18", null]], ["Version 7 can be one of several releases: 7.4, 7.0"]]);
  });

  it("does not repeat a requirement when something else names the version", () => {
    const both = [...parseFile("package.json", '{"engines":{"node":">=20.9"}}'), ...parseFile("Dockerfile", "FROM node:22-alpine")];
    const { technologies, unresolved } = catalog.resolve(both);
    assert.deepEqual([technologies.map((t) => `${t.product} ${t.cycle}`), unresolved], [["nodejs 22"], []]);
    assert.equal(images("postgres:17", "postgres:latest").unresolved.length, 1, "two images are two databases");
  });

  it("has the names of thousands of unknown things looked up in no time", () => {
    const many = buildCatalog(Array.from({ length: 500 }, (_, i) => product(`product-${i}`, `Product ${i}`, "app", [], [release("1")], [`p${i}`, `the-product-${i}`])));
    const components = parseFile(".tool-versions", Array.from({ length: 20_000 }, (_, i) => `tool${i} 1\n`).join(""));
    const start = performance.now();
    assert.deepEqual(many.resolve([...components, ...parseFile(".tool-versions", "the-product-7 1")]).technologies.map((t) => t.product), ["product-7"]);
    assert.ok(performance.now() - start < 1000);
  });

  it("does not take a name in another script for everything unknown", () => {
    const odd = buildCatalog([product("harmonyos", "HarmonyOS", "os", [], [release("4")], ["鸿蒙"])]);
    assert.deepEqual(odd.resolve([...parseFile("package.json", '{"dependencies":{"left-pad":"4.0.0"}}'), ...parseFile("Dockerfile", "FROM acme/base:4")]).technologies, []);
    assert.deepEqual(odd.resolve(parseFile("Dockerfile", "FROM harmonyos:4")).technologies.map((t) => t.product), ["harmonyos"]);
  });

  it("finds images the index lacks", () => {
    for (const [reference, expected] of [
      ["grafana/grafana:11.2.0", "grafana 11.2"], // like the repository on GitHub
      ["ghcr.io/kedacore/keda:2.16.1", "keda 2.16"], // listed with its registry
      ["php:8.3-fpm-alpine", "php 8.3"], // official images are called like the product
      ["alpine:3.20", "alpine-linux 3.20"],
      ["bitnami/postgresql:16.4.0", "postgresql 16"],
      ["pgvector/pgvector:0.8.0-pg17", "postgresql 17"],
      ["postgis/postgis:16-3.4", "postgresql 16"],
      ["timescale/timescaledb:2.17.2-pg16", "postgresql 16"],
      ["debian:bookworm-slim", "debian 12"],
      ["varnish:7.6", "vinyl-cache 7.6"], // listed for two products
      ["varnish:9.1", "varnish 9.1"],
      ["sonarqube:10-community", "sonarqube-community 10"],
      ["sonarqube:2025.4-developer", "sonarqube-server 2025.4"], // the index lists it as a product of its own
      ["registry.example.com/horizon:8", "? endoflife.date does not list it"], // somebody's own image
      ["acme/grafana:11.2", "? endoflife.date does not list it"],
    ]) assert.equal(only(reference), expected, reference);
  });

  it("applies the date rules of the EOL lookup", () => {
    const [node] = images("node:22").technologies;
    assert.deepEqual([node.eolDate, node.extendedSupportEndDate, node.version], ["2027-04-30", null, null], "extended support that ends with standard support is none");
    const [debian] = images("debian:12").technologies;
    assert.deepEqual([debian.eolDate, debian.extendedSupportEndDate, debian.category], ["2028-06-30", "2033-06-30", "Operating System"]);
  });

  it("sorts products into the categories of the repository", () => {
    const { technologies } = images("php:8.3", "node:22", "postgres:17", "alpine:3.20", "grafana/grafana:11.2");
    assert.deepEqual(technologies.map((t) => t.category), ["Language", "Framework", "Database", "Operating System", "Middleware"]);
    const other = buildCatalog([product("claude", "Claude", "service", ["pkg:npm/claude"], [release("1")])]);
    assert.equal(other.resolve([npm("claude", "1.0")]).technologies[0].category, "Infrastructure");
  });

  it("resolves operating systems", () => {
    const os = (text: string) => {
      const found = catalog.resolveOs(osComponent(text, "Server"));
      return "reason" in found ? `? ${found.reason}` : `${found.name} ${found.cycle}`;
    };
    for (const [text, expected] of [
      ["Ubuntu 24.04.5 LTS", "Ubuntu 24.04"],
      ["Debian GNU/Linux 12 (bookworm)", "Debian 12"],
      ["Raspbian GNU/Linux 12 (bookworm)", "Debian 12"],
      ["Alpine Linux v3.20", "Alpine Linux 3.20"],
      ["Rocky Linux 9.4 (Blue Onyx)", "Rocky Linux 9"],
      ["AlmaLinux 9.4 (Seafoam Ocelot)", "AlmaLinux OS 9"],
      ["Fedora Linux 45 (Server Edition)", "Fedora Linux 45"],
      ["Arch Linux", "? endoflife.date does not list it"],
      ["Ubuntu", "? The version is not fixed"],
    ]) assert.equal(os(text), expected);
  });
});

describe("the index", () => {
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  let asked: string[] = [];
  const answerWith = (respond: () => Response | Promise<Response>) => {
    asked = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(String(url));
      return respond();
    }) as typeof fetch;
  };
  afterEach(() => {
    globalThis.fetch = realFetch;
    Date.now = realNow;
    delete process.env.EOL_LOOKUP;
  });

  it("is loaded once for everybody and kept for twelve hours, but not when it failed", async () => {
    answerWith(() => new Response("", { status: 503 }));
    const failed = await Promise.allSettled([loadCatalog(), loadCatalog()]);
    assert.deepEqual(failed.map((r) => r.status === "rejected" && r.reason.message), Array(2).fill("endoflife.date answered with status 503"));
    assert.equal(asked.length, 1);

    answerWith(() => Response.json({ result: INDEX }));
    const [first, second] = await Promise.all([loadCatalog(), loadCatalog()]);
    assert.equal(first, second);
    Date.now = () => realNow() + 11.9 * 3_600_000;
    assert.equal(await loadCatalog(), first);
    assert.deepEqual(asked, ["https://endoflife.date/api/v1/products/full"]);
    Date.now = () => realNow() + 12.1 * 3_600_000;
    assert.notEqual(await loadCatalog(), first);
    assert.equal(asked.length, 2);
  });

  it("is not asked when the lookup is switched off", async () => {
    answerWith(() => Response.json({ result: INDEX }));
    process.env.EOL_LOOKUP = "false";
    await assert.rejects(loadCatalog(), /switched off on this instance \(EOL_LOOKUP=false\)/);
    assert.equal(asked.length, 0);
  });
});
