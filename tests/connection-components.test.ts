import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isRelevant, parseFile, readFolders } from "../src/lib/connections/components";
import { imageComponent, osComponent } from "../src/lib/connections/images";
import type { Component } from "../src/lib/connections/types";
import { fixedVersion } from "../src/lib/connections/versions";

const short = (components: Component[]) => Object.fromEntries(components.map((c) => [c.purl.replace("pkg:", ""), c.version]));
const parse = (path: string, text: string) => short(parseFile(path, text));
/** [purl, version] */
const image = (reference: string) => {
  const found = imageComponent(reference, "Docker image");
  return found && [found.purl.replace("pkg:docker/", ""), found.version];
};

describe("versions", () => {
  it("takes what all versions of a range share, not the lowest one", () => {
    for (const [range, version] of [
      ["16.4.6", "16.4.6"], ["v1.2.3", "1.2.3"], ["1.x", "1"], ["==4.2.*", "4.2"], ["==2024.08.1", "2024.08.1"],
      ["^16.4.6", "16"], ["~4.2.1", "4.2"], ["~4.2", "4.2"], ["~=4.2.1", "4.2"], ["~=4.2", "4"], [">=4.2,<5.0", "4"], [">=4.2.1,<4.3", "4.2"], [">= 4.2 <= 4.9", "4"], ["^8.2 || ^8.3", "8"],
      ["^0.85.1", "0.85"], ["~0.85", "0.85"], ["^0.0.3", "0.0.3"], ["^0", "0"],
    ]) assert.equal(fixedVersion(range), version, range);
  });

  it("does not take a minimum for the version in use", () => {
    for (const range of [">=20.9", ">4", "*", "latest", "", "^17 || ^18 || ^19", "^10.0|^11.0", ">=18 <23", "dev-main", "<5", "18 - 22", "16.1 -  18.2"]) assert.equal(fixedVersion(range), null, range);
    assert.equal(fixedVersion("18.1 - 18.4"), "18");
  });

  it("wants the minor version where support depends on it", () => {
    for (const [range, version] of [["~8.2.0", "8.2"], ["8.3.*", "8.3"], ["==3.12.4", "3.12.4"], [">=3.11,<3.12", "3.11"], ["^8.1", null], ["~=8.1", null], ["8.1 - 8.3", null], [">=3.10,<3.13", null], ["3", null]] as const) {
      assert.equal(fixedVersion(range, 2), version, range);
    }
  });
});

describe("Docker images", () => {
  it("reads name and version", () => {
    assert.deepEqual(imageComponent("postgres:17-alpine", "Docker image"), { purl: "pkg:docker/library/postgres", name: "postgres", version: "17", source: "Docker image" });
    assert.deepEqual(image("grafana/otel-lgtm:0.44.0@sha256:0a1b2c"), ["grafana/otel-lgtm", "0.44.0"]);
    assert.deepEqual(image("traefik:v3.8"), ["library/traefik", "3.8"]);
    assert.deepEqual(image("mcr.microsoft.com/mssql/server:2022-latest"), ["mssql/server", "2022"]);
    assert.deepEqual(image("node:22.11.0-bookworm-slim"), ["library/node", "22.11.0"]);
  });

  it("recognises an image in any registry", () => {
    for (const reference of ["docker.io/library/postgres:17", "index.docker.io/postgres:17", "mirror.example.com:5000/hub/library/postgres:17"]) assert.deepEqual(image(reference), ["library/postgres", "17"], reference);
    assert.deepEqual(imageComponent("quay.io/keycloak/keycloak:26.0.7", "x"), { purl: "pkg:docker/keycloak/keycloak", name: "quay.io/keycloak/keycloak", version: "26.0.7", source: "x" });
    // Only Docker Hub calls its official images by a single name.
    assert.deepEqual(image("registry.example.com/horizon:1.2"), ["horizon", "1.2"]);
  });

  it("names no version when the tag has none", () => {
    for (const reference of ["nginx", "nginx:latest", "nginx:alpine", "nginx:stable-alpine", "nginx:3b5f2c1", "nginx@sha256:0a1b", "nginx:"]) assert.deepEqual(image(reference), ["library/nginx", null], reference);
    assert.deepEqual(image("debian:bookworm-slim"), ["library/debian", "bookworm"]);
    assert.deepEqual(image("debian:latest"), ["library/debian", null]);
  });

  it("finds the PostgreSQL version behind an extension", () => {
    for (const [reference, version] of [["pgvector/pgvector:pg17", "17"], ["pgvector/pgvector:0.8.0-pg16", "16"], ["timescale/timescaledb:2.17.2-pg16", "16"], ["timescale/timescaledb:2.17.2", null], ["postgis/postgis:16-3.4", "16"]] as const) {
      assert.equal(image(reference)?.[1], version, reference);
    }
  });

  it("tells the commercial editions of SonarQube from the free one", () => {
    for (const tag of ["10.7-enterprise", "10-developer", "10.7.0-datacenter-app"]) assert.equal(image(`sonarqube:${tag}`)?.[0], "library/sonarqube-server", tag);
    for (const tag of ["10.7-community", "25.1.0", "latest"]) assert.equal(image(`sonarqube:${tag}`)?.[0], "library/sonarqube", tag);
  });

  it("ignores what is no image", () => {
    for (const text of ["", ":17", "${IMAGE}", "a b", "acme/", "build-", "-build:1", "acme/-web"]) assert.equal(image(text), undefined, text);
  });
});

describe("operating systems", () => {
  it("reads how systems introduce themselves", () => {
    for (const [text, purl, version] of [
      ["Ubuntu 24.04.5 LTS", "ubuntu", "24.04.5"],
      ["Debian GNU/Linux 12 (bookworm)", "debian", "12"],
      ["Raspbian GNU/Linux 12 (bookworm)", "debian", "12"],
      ["Alpine Linux v3.20", "alpine%20linux", "3.20"],
      ["Arch Linux", "arch%20linux", null],
    ] as const) {
      assert.deepEqual(osComponent(text, "Server"), { purl: `pkg:generic/${purl}`, name: text, version, source: "Server" });
    }
  });
});

describe("files of a repository", () => {
  it("package.json", () => {
    const text = JSON.stringify({
      engines: { node: "22.x" },
      dependencies: { next: "^16.0.0", "@nestjs/core": "~11.1.0", old: "npm:react@^18.2.0", ui: "workspace:*", lib: "file:../lib", fork: "github:acme/fork", other: "acme/other", odd: "*" },
      devDependencies: { eslint: "^9.0.0" },
    });
    assert.deepEqual(parse("package.json", text), { "generic/node": "22", "npm/next": "16", "npm/%40nestjs/core": "11.1", "npm/react": "18", "npm/odd": null });
  });

  it("composer.json, requirements.txt, pyproject.toml and go.mod", () => {
    assert.deepEqual(parse("composer.json", JSON.stringify({ require: { php: "^8.2", "ext-json": "*", "laravel/framework": "^11.9" } })), { "generic/php": null, "composer/laravel/framework": "11" });
    // For Composer "~8.1" ends before 9, for npm and Poetry before 8.2.
    assert.deepEqual(parse("composer.json", JSON.stringify({ require: { php: "~8.1", "acme/a": "~6.3", "acme/b": "~6.3.1 || ~6.3.4" } })), { "generic/php": null, "composer/acme/a": "6", "composer/acme/b": "6.3" });
    assert.deepEqual(
      parse("requirements.txt", '# web\nDjango==4.2.7 \\\n    --hash=sha256:00\ncelery[redis]>=5.3,<6 ; python_version > "3.8"\nZope.Interface\n-r base.txt\nlib @ https://example.com/lib-1.0.zip\ngit+https://example.com/x.git\n'),
      { "pypi/django": "4.2.7", "pypi/celery": "5", "pypi/zope-interface": null },
    );
    assert.deepEqual(
      parse("pyproject.toml", '[project]\nname = "shop"\nrequires-python = ">=3.12,<3.13"\ndependencies = [\n  "django[argon2]>=5.2,<6", # web\n  \'numpy~=2.1\',\n]\n[project.optional-dependencies]\ndev = ["wagtail==6.0"]\n'),
      { "generic/python": "3.12", "pypi/django": "5", "pypi/numpy": "2" },
    );
    assert.deepEqual(
      parse("pyproject.toml", '[tool.poetry.dependencies]\npython = "~3.11.0"\ndjango = { extras = ["argon2"], version = "^4.2" }\nlib = { git = "https://example.com/x.git" }\n[tool.poetry.group.dev.dependencies]\nwagtail = "^6.0"\n'),
      { "generic/python": "3.11", "pypi/django": "4" },
    );
    assert.deepEqual(
      parse("go.mod", "module example.com/shop\n\ngo 1.24\n\ntoolchain go1.26.4\n\nrequire (\n\tgithub.com/gorilla/mux v1.8.1\n\tgolang.org/x/text v0.3.0 // indirect\n)\n"),
      { "generic/go": null, "golang/github.com/gorilla/mux": "1.8.1" },
    );
  });

  it("go.mod names the oldest version of Go that works, not the one in use", () => {
    for (const text of ["module x\n\ngo 1.21\n", "module x\n\ngo 1.22.0\n\ntoolchain go1.22.5\n"]) assert.deepEqual(parse("go.mod", text), { "generic/go": null }, text);
    assert.deepEqual(parse("go.mod", "module x\n"), {});
  });

  it("files that only fix a version", () => {
    assert.deepEqual([parse(".nvmrc", "v22.11.0\n"), parse(".node-version", "24"), parse(".nvmrc", "lts/*")], [{ "generic/node": "22.11.0" }, { "generic/node": "24" }, { "generic/node": null }]);
    assert.deepEqual(parse(".python-version", "# local\n3.12.4\n"), { "generic/python": "3.12.4" });
    assert.deepEqual(parse(".tool-versions", "nodejs 22.11.0\n# comment\npostgres 16.2\n"), { "generic/nodejs": "22.11.0", "generic/postgres": "16.2" });
  });

  it("Dockerfiles: arguments, stages and platforms", () => {
    const text = `# syntax=docker/dockerfile:1.7
ARG NODE_VERSION=22
ARG BASE="node:\${NODE_VERSION}-alpine"
ARG UNKNOWN
FROM --platform=$BUILDPLATFORM \${BASE} AS deps
ARG NODE_VERSION=18
RUN python3 <<EOF
from os import path
EOF
FROM deps AS build
FROM golang:\${GO:-1.27} as Tools
FROM build
FROM node:\${NODE_VERSION}-slim
FROM \${UNKNOWN}
FROM redis:\${UNKNOWN}
FROM scratch
FROM \\
  nginx:1.30@sha256:0a1b
`;
    assert.deepEqual(parse("Dockerfile", text), { "docker/library/node": "22", "docker/library/golang": "1.27", "docker/library/redis": null, "docker/library/nginx": "1.30" });
  });

  it("Dockerfiles: defaults of arguments without a value, and stages chosen by an argument", () => {
    assert.deepEqual(parse("Dockerfile", "ARG NODE_VERSION\nFROM node:${NODE_VERSION:-22}-alpine"), { "docker/library/node": "22" });
    assert.deepEqual(parse("Dockerfile", "ARG BASE=Prod\nFROM node:22 AS prod\nFROM debian:12 AS debian-build\nFROM ${BASE}\nFROM debian"), { "docker/library/node": "22", "docker/library/debian": null });
    // Only Docker knows the platform.
    assert.deepEqual(parse("Dockerfile", "ARG TARGETARCH\nFROM redis:7.2 AS build-amd64\nFROM build-${TARGETARCH}"), { "docker/library/redis": "7.2" });
  });

  it("compose files: images, but not the names of own builds", () => {
    const text = `services:
  db:
    image: "postgres:\${PG_VERSION:-17}-alpine" # pinned
    environment:
      - IMAGE=mysql:8
  # image: mariadb:11
  cache:
    image: redis:\${REDIS_VERSION}
  app:
    image: ghcr.io/acme/shop:1.0

    build:
      context: .
  worker:
    image: \${WORKER_IMAGE}
`;
    assert.deepEqual(parse("docker-compose.yml", text), { "docker/library/postgres": "17", "docker/library/redis": null });
  });

  it("knows which files matter", () => {
    for (const path of ["package.json", "apps/web/Dockerfile", "Dockerfile.prod", "api.Dockerfile", "compose.yaml", "docker-compose.prod.yml", "yarn.lock", ".nvmrc"]) assert.equal(isRelevant(path), true, path);
    for (const path of ["Dockerfile.dockerignore", "README.md", "src/package.json.ts", "compose.ts", "composer.lock"]) assert.equal(isRelevant(path), false, path);
  });

  it("a broken file yields nothing and does not stop the others", () => {
    const broken = ["package.json", "composer.json", "pyproject.toml", "go.mod", "Dockerfile", "compose.yml", ".nvmrc", "requirements.txt", ".tool-versions"].flatMap((path) => ["", "{", "null", "\0\u{1f600}\n: [", "[project]\ndependencies = ["].flatMap((text) => parseFile(path, text)));
    assert.deepEqual(broken.filter((c) => c.version), []);
    const folders = readFolders([{ path: "package.json", text: "{" }, { path: "package-lock.json", text: "[" }, { path: "web/package.json", text: '{"dependencies":{"next":"^16.0.0"}}' }]);
    assert.deepEqual(short(folders.get("web")!), { "npm/next": "16" });
  });

  it("no line can keep the server busy", () => {
    const spaces = " ".repeat(3000);
    const manySpaces = " ".repeat(100_000);
    for (const [path, text] of [["requirements.txt", `flask${spaces}x`], ["pyproject.toml", `[project]\ndependencies = ["flask${spaces}("]`], ["requirements.txt", `flask${manySpaces}x`], ["Dockerfile", `FROM \${${"a".repeat(100_000)}`]]) {
      const start = performance.now();
      parseFile(path, text);
      assert.ok(performance.now() - start < 1000, `${path}: ${text.slice(0, 40)}`);
    }
    const start = performance.now();
    readFolders([{ path: "pnpm-lock.yaml", text: `a:${manySpaces}\r` }]);
    assert.ok(performance.now() - start < 1000, "pnpm-lock.yaml");
  });

  it("arguments that double each other yield nothing", () => {
    const bomb = `ARG A0=xxxxxxxxxxxxxxxx\n${Array.from({ length: 20 }, (_, i) => `ARG A${i + 1}=$A${i}$A${i}\n`).join("")}FROM $A20`;
    assert.deepEqual(parse("Dockerfile", bomb), {});
  });
});

describe("lock files", () => {
  const manifest = (dependencies: Record<string, string>) => JSON.stringify({ dependencies });
  const web = { path: "apps/web/package.json", text: manifest({ next: "^16.0.0", react: "^18.0.0 || ^19.0.0" }) };

  it("package-lock.json: hoisted, and nested where a workspace needs another version", () => {
    const lock = { lockfileVersion: 3, packages: { "": {}, "node_modules/next": { version: "16.4.6" }, "node_modules/react": { version: "19.3.1" }, "apps/web/node_modules/react": { version: "18.3.1" }, "apps/web": {} } };
    const folders = readFolders([web, { path: "package.json", text: manifest({ react: "^19.0.0" }) }, { path: "package-lock.json", text: JSON.stringify(lock) }]);
    assert.deepEqual(short(folders.get("apps/web")!), { "npm/next": "16.4.6", "npm/react": "18.3.1" });
    assert.deepEqual(short(folders.get("")!), { "npm/react": "19.3.1" });
  });

  it("package-lock.json: says nothing about a folder that is no workspace", () => {
    const lock = JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "apps/web": {}, "node_modules/next": { version: "16.4.6" } } });
    const legacy = { path: "legacy/package.json", text: manifest({ next: "^12.3.0" }) };
    const old = { path: "legacy/package-lock.json", text: '{"lockfileVersion":1,"dependencies":{"next":{"version":"12.3.4"}}}' };
    for (const files of [[legacy], [legacy, old]]) {
      const folders = readFolders([web, ...files, { path: "package-lock.json", text: lock }]);
      assert.deepEqual([short(folders.get("legacy")!), short(folders.get("apps/web")!)["npm/next"]], [{ "npm/next": "12" }, "16.4.6"]);
    }
  });

  it("package-lock.json: a very deep folder does not keep the server busy", () => {
    const folder = Array(1000).fill("a").join("/");
    const text = manifest(Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`p${i}`, "^1.0.0"])));
    const lock = JSON.stringify({ packages: { [folder]: {}, "node_modules/p0": { version: "1.2.3" }, "a/a/node_modules/p0": { version: "1.4.5" }, "b/node_modules/p0": { version: "1.9.9" } } });
    const start = performance.now();
    const found = readFolders([{ path: `${folder}/package.json`, text }, { path: "package-lock.json", text: lock }]).get(folder)!;
    assert.ok(performance.now() - start < 1000);
    assert.deepEqual([found.length, found[0].version], [2000, "1.4.5"]);
  });

  it("the nearest lock file counts, and only for what is below it", () => {
    const lock = (version: string) => JSON.stringify({ packages: { "node_modules/next": { version } } });
    const folders = readFolders([web, { path: "package-lock.json", text: lock("16.0.1") }, { path: "apps/web/package-lock.json", text: lock("16.4.6") }, { path: "apps/we/package-lock.json", text: lock("1.0.0") }]);
    assert.equal(short(folders.get("apps/web")!)["npm/next"], "16.4.6");
  });

  it("pnpm-lock.yaml", () => {
    const text = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    devDependencies:
      next:
        specifier: ^15.0.0
        version: 15.0.0

  apps/web:
    dependencies:
      '@acme/ui':
        specifier: workspace:*
        version: link:../../packages/ui
      next:
        specifier: ^16.0.0
        version: 16.4.6(react-dom@19.3.1(react@19.3.1))(react@19.3.1)
      react:
        specifier: ^18.0.0 || ^19.0.0
        version: 19.3.1

packages:

  next@16.4.6:
    resolution: {integrity: sha512-x}
`;
    assert.deepEqual(short(readFolders([web, { path: "pnpm-lock.yaml", text }]).get("apps/web")!), { "npm/next": "16.4.6", "npm/react": "19.3.1" });
    const single = "lockfileVersion: '6.0'\n\ndependencies:\n  next:\n    specifier: ^16.0.0\n    version: 16.1.0(react@19.0.0)\n\ndevDependencies:\n  react:\n    specifier: ^19\n    version: 19.0.0\n";
    assert.deepEqual(short(readFolders([{ ...web, path: "package.json" }, { path: "pnpm-lock.yaml", text: single }]).get("")!), { "npm/next": "16.1.0", "npm/react": null });
  });

  it("yarn.lock, classic and Berry", () => {
    const classic = '# yarn lockfile v1\n\n\nnext@^15.0.0, next@^16.0.0:\n  version "16.4.6"\n  resolved "https://example.com"\n\n"react@^18.0.0 || ^19.0.0":\n  version "19.3.1"\n';
    const berry = '__metadata:\n  version: 8\n\n"next@npm:^16.0.0":\n  version: 16.4.6\n  resolution: "next@npm:16.4.6"\n\n"react@npm:^18.0.0 || ^19.0.0":\n  version: 19.3.1\n';
    for (const text of [classic, berry]) assert.deepEqual(short(readFolders([web, { path: "yarn.lock", text }]).get("apps/web")!), { "npm/next": "16.4.6", "npm/react": "19.3.1" });
  });
});

describe("this repository", () => {
  it("is read correctly", () => {
    const root = new URL("..", import.meta.url).pathname;
    const files = readdirSync(root).filter(isRelevant).map((path) => ({ path, text: readFileSync(root + path, "utf8") }));
    const found = readFolders(files).get("")!;
    const installed = JSON.parse(readFileSync(`${root}node_modules/next/package.json`, "utf8")).version;
    assert.equal(found.find((c) => c.purl === "pkg:npm/next")?.version, installed);
    const images = found.filter((c) => c.purl.startsWith("pkg:docker/"));
    assert.deepEqual(new Set(images.map((c) => `${c.name} in ${c.source}`)), new Set(["node in Dockerfile", "postgres in docker-compose.yml"]));
    assert.ok(images.every((c) => /^\d+/.test(c.version ?? "")));
  });
});
