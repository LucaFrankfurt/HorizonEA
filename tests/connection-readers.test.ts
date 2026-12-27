import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { getJson, getText, inParallel } from "../src/lib/connections/http";
import { readSource } from "../src/lib/connections/read";
import { readCoolify } from "../src/lib/connections/coolify";
import { readGitHub } from "../src/lib/connections/github";

const TOKEN = "1|token-that-must-not-leak";
type Answer = unknown | ((req: http.IncomingMessage, res: http.ServerResponse) => void);

/** Answers per path: JSON, or a function that answers itself. 404 when not set. */
let answers: Record<string, Answer> = {};
let received: { path: string; headers: http.IncomingHttpHeaders }[] = [];
let base: string;
const status = (code: number, headers: Record<string, string> = {}, body = "") => (_req: http.IncomingMessage, res: http.ServerResponse) => void res.writeHead(code, headers).end(body);
const source = http.createServer((req, res) => {
  received.push({ path: req.url!, headers: req.headers });
  const answer = answers[req.url!];
  if (typeof answer === "function") return answer(req, res);
  if (answer === undefined) return status(404)(req, res);
  res.setHeader("content-type", "application/json").end(JSON.stringify(answer));
});

before(async () => {
  await new Promise<void>((resolve) => source.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(source.address() as AddressInfo).port}`;
});
beforeEach(() => {
  process.env.CONNECTION_ALLOW_PRIVATE = "true";
  answers = {};
  received = [];
});
after(() => {
  source.closeAllConnections();
  source.close();
});

/** The message, which must never contain the token or the answer of the source. */
async function messageOf(attempt: Promise<unknown>): Promise<string> {
  const error = await attempt.then(() => assert.fail("should have failed"), (e: Error) => e);
  assert.doesNotMatch(JSON.stringify([error.message, error.stack, error]), /token-that-must-not-leak|private-answer/);
  return error.message;
}
const get = (path: string) => getText(base + path, { Authorization: `Bearer ${TOKEN}` });

describe("requests to a source", () => {
  it("explains refusals", async () => {
    const body = `{"message":"private-answer ${TOKEN}"}`;
    const reset = Math.floor(Date.UTC(2030, 0, 2, 14, 5) / 1000);
    answers = {
      "/401": status(401, {}, body),
      "/403": status(403, { "x-ratelimit-remaining": "17" }, body),
      "/limit": status(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) }, body),
      "/429": status(429, { "retry-after": "60" }, body),
      "/500": status(500, {}, body),
      "/text": (_req: unknown, res: http.ServerResponse) => res.end("<html>private-answer</html>"),
    };
    assert.match(await messageOf(get("/401")), /token was refused \(HTTP 401\)/);
    assert.match(await messageOf(get("/403")), /lacks the permission.*HTTP 403/);
    assert.match(await messageOf(get("/404")), /Not found, or the token may not see it \(HTTP 404\)/);
    assert.equal(await messageOf(get("/limit")), "Too many requests (HTTP 403). The limit ends at 02 Jan 2030, 14:05 UTC");
    assert.match(await messageOf(get("/429")), /Too many requests \(HTTP 429\)\. The limit ends at \d\d \w+ \d{4}/);
    assert.equal(await messageOf(get("/500")), "The source answered with HTTP 500");
    assert.match(await messageOf(getJson(`${base}/text`)), /not JSON/);
    assert.match(await messageOf(getText("http://127.0.0.1:1/")), /Connection refused/);
    assert.match(await messageOf(getText(base, { Authorization: `Bearer ${TOKEN}\n` })), /characters that cannot be sent/);
  });

  it("does not follow redirects, because the token would travel along", async () => {
    answers["/old"] = status(302, { location: `${base}/new?key=private-answer` });
    answers["/new"] = {};
    const message = await messageOf(get("/old"));
    assert.ok(message.includes(`The source points to ${base}/new`), message);
    assert.deepEqual(received.map((r) => r.path), ["/old"]);
  });

  it("gives up on answers that are too large, do not come or stop half-way", async () => {
    const chunk = Buffer.alloc(1024 * 1024, "x");
    let sent = 0;
    answers["/large"] = (_req: unknown, res: http.ServerResponse) => {
      const more = () => {
        while (sent < 60 && !res.destroyed && res.write(chunk)) sent++;
        if (sent < 60 && !res.destroyed) res.once("drain", () => (sent++, more()));
      };
      more();
    };
    assert.equal(await messageOf(get("/large")), "The answer is larger than 25 MB");
    assert.ok(sent < 60, "the rest is not read");

    const timeout = AbortSignal.timeout;
    const limits: number[] = [];
    AbortSignal.timeout = (ms) => (limits.push(ms), timeout.call(AbortSignal, 100));
    try {
      answers["/silent"] = () => {};
      answers["/slow"] = (_req: unknown, res: http.ServerResponse) => void res.write("{");
      for (const path of ["/silent", "/slow"]) assert.equal(await messageOf(get(path)), "No answer within 20 seconds", path);
    } finally {
      AbortSignal.timeout = timeout;
    }
    assert.deepEqual(limits, [20_000, 20_000]);

    answers["/cut"] = (_req: unknown, res: http.ServerResponse) => {
      res.writeHead(200, { "content-length": "100" }).write("{");
      setTimeout(() => res.destroy(), 20);
    };
    assert.match(await messageOf(get("/cut")), /closed the connection/);
  });

  it("does not call addresses in the local network unless that is allowed", async () => {
    delete process.env.CONNECTION_ALLOW_PRIVATE;
    process.env.WEBHOOK_ALLOW_PRIVATE = "true"; // a different permission
    const { port } = new URL(base);
    // localhost is a name: it is refused because of the address it resolves to.
    for (const url of [base, `http://localhost:${port}/`, `http://[::1]:${port}/`, "http://169.254.169.254/latest/meta-data"]) {
      assert.match(await messageOf(getText(url)), /not a public address\. Set CONNECTION_ALLOW_PRIVATE=true/, url);
    }
    assert.match(await messageOf(getText("file:///etc/passwd")), /must start with https/);
    assert.equal(received.length, 0);
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
  });

  it("works on several things at a time, in the given order", async () => {
    let running = 0;
    let most = 0;
    const results = await inParallel([30, 10, 20, 5], 2, async (ms) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, ms));
      running--;
      return ms;
    });
    assert.deepEqual([results, most], [[30, 10, 20, 5], 2]);
  });
});

/** Shaped like the answers of a Coolify 4.7 to a token that may see everything. */
const coolify = (): Record<string, Answer> => ({
  "/api/v1/servers": [
    { uuid: "srv-1", name: "main", is_reachable: true, ip: "192.0.2.7", settings: { sentinel_token: "SECRET" } },
    { uuid: "srv-2", name: "build", is_reachable: false },
  ],
  "/api/v1/servers/srv-1": { uuid: "srv-1", server_metadata: { os: "Ubuntu 24.04.5 LTS", arch: "x86_64", cpus: 4, memory_bytes: 8_210_120_704 }, detected_traefik_version: "3.8.3", proxy: { type: "TRAEFIK" } },
  "/api/v1/servers/srv-2": { uuid: "srv-2", server_metadata: null, proxy: null },
  "/api/v1/projects": [{ uuid: "prj-1", name: "Shop" }],
  "/api/v1/projects/prj-1": { uuid: "prj-1", environments: [{ id: 7, name: "production", uuid: "env-7" }, { id: 8, name: "staging" }] },
  "/api/v1/applications": [
    {
      uuid: "app-1", name: "shop-web", description: "The shop", fqdn: "https://shop.example.com:3000,HTTPS://u:SECRET@www.example.com:443/?key=SECRET", git_repository: "https://x-access-token:SECRET@github.com/acme/shop.git", git_branch: "main",
      build_pack: "nixpacks", docker_registry_image_name: "ghcr.io/acme/shop", status: "running:healthy", environment_id: 7, destination: { server: { uuid: "srv-1" } }, http_basic_auth_password: "SECRET",
      docker_compose: "SECRET", docker_compose_raw: "image: SECRET",
    },
    { uuid: "app-2", name: "search", fqdn: null, git_repository: "coollabsio/coolify", git_branch: "main", build_pack: "dockerimage", docker_registry_image_name: "grafana/loki", docker_registry_image_tag: "3.2.1", status: "exited:unhealthy", environment_id: 8, destination: { server: { uuid: "srv-1" } } },
    { uuid: "app-3", name: "stack", git_repository: "git@gitlab.example.com:acme/stack.git", build_pack: "dockercompose", docker_compose_domains: '{"web":{"domain":"https://u:SECRET@stack.example.com/@team#SECRET"},"db":null}' },
    { uuid: "app-4", name: "gone", deleted_at: "2026-01-01T00:00:00Z" },
    { name: "without an id" },
  ],
  "/api/v1/databases": { data: [{ uuid: "db-1", name: "shop-db", image: "postgres:16-alpine", database_type: "standalone-postgresql", environment_id: 7, destination: { server: { uuid: "srv-1" } }, postgres_password: "SECRET", internal_db_url: "postgres://u:SECRET@db" }] },
  "/api/v1/services": [
    {
      uuid: "svc-1", name: "monitoring", service_type: "grafana-with-postgresql", environment_id: 7, server: { uuid: "srv-1" }, docker_compose_raw: "SECRET",
      applications: [{ name: "grafana", image: "grafana/grafana:11.2.0@sha256:0a1b", fqdn: "https://u:SECRET@grafana.example.com" }],
      databases: [{ name: "postgresql", image: "postgres:latest" }],
    },
  ],
});

describe("Coolify", () => {
  const read = (path = "") => readCoolify({ url: base + path, token: TOKEN, repositories: [] });

  it("lists servers, applications, databases and services", async () => {
    answers = coolify();
    const { items, problems } = await read();
    assert.deepEqual(problems, []);
    assert.deepEqual(items.map((i) => [i.kind, i.externalId, i.name, i.runsOn]), [
      ["server", "srv-1", "main", []],
      ["server", "srv-2", "build", []],
      ["application", "app-1", "shop-web", ["srv-1"]],
      ["application", "app-2", "search", ["srv-1"]],
      ["application", "app-3", "stack", []],
      ["database", "db-1", "shop-db", ["srv-1"]],
      ["service", "svc-1", "monitoring", ["srv-1"]],
    ]);
    const facts = Object.fromEntries(items.map((i) => [i.externalId, i.facts]));
    assert.deepEqual(facts["srv-1"], { "CPU and memory": "4 cores, 8 GB, x86_64", Proxy: "Traefik 3.8.3" });
    assert.deepEqual(facts["srv-2"], { Status: "Not reachable" });
    assert.deepEqual(Object.entries(facts["app-1"]), [
      ["Project", "Shop / production"],
      ["Domains", "shop.example.com, www.example.com"],
      ["Repository", "acme/shop (main)"],
      ["Server", "main"],
      ["Status", "Running (healthy)"],
      ["Description", "The shop"],
    ]);
    assert.deepEqual(facts["app-2"], { Project: "Shop / staging", Image: "grafana/loki:3.2.1", Server: "main", Status: "Exited (unhealthy)" }, "the repository is a default without a meaning");
    assert.deepEqual(facts["app-3"], { Domains: "stack.example.com/@team", Repository: "gitlab.example.com/acme/stack" });
    assert.deepEqual(facts["svc-1"], { Project: "Shop / production", Domains: "grafana.example.com", Type: "grafana-with-postgresql", Image: "grafana/grafana:11.2.0, postgres:latest", Server: "main" });
    assert.deepEqual(items.map((i) => i.components.map((c) => `${c.name} ${c.version}`)), [[], [], [], ["grafana/loki 3.2.1"], [], ["postgres 16"], ["grafana/grafana 11.2.0", "postgres null"]], "an own build is no component");
    assert.deepEqual(items.map((i) => i.operatingSystem?.name), ["Ubuntu 24.04.5 LTS", ...Array(6).fill(undefined)]);
    assert.deepEqual([items[0].url, items[2].url, items[3].url], [`${base}/server/srv-1`, `${base}/project/prj-1/environment/env-7/application/app-1`, `${base}/project/prj-1`]);
  });

  it("lets nothing secret through, whatever the token may see", async () => {
    answers = coolify();
    assert.doesNotMatch(JSON.stringify(await read()), /SECRET|token-that-must-not-leak/);
    assert.ok(received.every((r) => r.headers.authorization === `Bearer ${TOKEN}`));
  });

  it("accepts the address in every form", async () => {
    answers = coolify();
    for (const path of ["/", "/api/v1", "/api/v1/"]) assert.equal((await read(path)).items.length, 7, path);
  });

  it("goes on when the details of one server or project cannot be read", async () => {
    answers = { ...coolify(), "/api/v1/servers/srv-2": status(500), "/api/v1/projects/prj-1": status(403) };
    const { items, problems } = await read();
    assert.deepEqual(problems.map((p) => p.externalId).sort(), ["prj-1", "srv-2"]);
    assert.match(problems.find((p) => p.externalId === "srv-2")!.message, /details of the server "build" cannot be read.*HTTP 500/);
    assert.equal(items.some((i) => i.externalId === "srv-2"), false, "half of it would replace what is known");
    assert.equal(items.find((i) => i.externalId === "app-1")!.facts.Project, undefined);
  });

  it("fails when a list is missing, so that nothing looks deleted", async () => {
    answers = { ...coolify(), "/api/v1/services": status(500) };
    assert.equal(await messageOf(read()), "The services cannot be read. The source answered with HTTP 500");
    answers = { ...coolify(), "/api/v1/databases": { message: "private-answer" } };
    assert.match(await messageOf(read()), /The databases cannot be read\. Unexpected answer/);
    answers = Object.fromEntries(["servers", "projects", "applications", "databases", "services"].map((name) => [`/api/v1/${name}`, []]));
    assert.match(await messageOf(read()), /shows nothing to this token/);
  });
});

/** Answers like the API of GitHub for repositories given as path → text. */
function github(repositories: Record<string, Record<string, string>>, prefix = "") {
  for (const [repository, files] of Object.entries(repositories)) {
    const at = `${prefix}/repos/${repository}`;
    answers[at] = { full_name: repository, default_branch: "release/2", html_url: `https://github.example.com/${repository}`, description: null, language: "TypeScript", archived: false };
    const tree = Object.entries(files).map(([path, text], i) => ({ path, type: "blob", sha: `sha${i}`, size: text.length }));
    answers[`${at}/git/trees/release%2F2?recursive=1`] = { tree: [{ path: "apps", type: "tree", sha: "t" }, ...tree], truncated: false };
    Object.values(files).forEach((text, i) => (answers[`${at}/git/blobs/sha${i}`] = (_req: unknown, res: http.ServerResponse) => res.end(text)));
  }
}
const manifest = (dependencies: Record<string, string>) => JSON.stringify({ dependencies });

describe("GitHub", () => {
  const read = (repositories: string[], path = "") => readGitHub({ url: base + path, token: TOKEN, repositories });
  const ids = (items: { externalId: string }[]) => items.map((i) => i.externalId);

  it("reads the files that matter, one item per folder with a manifest", async () => {
    github({
      "acme/shop": {
        "README.md": "# Shop",
        "package.json": manifest({}),
        "package-lock.json": JSON.stringify({ packages: { "apps/web": {}, "node_modules/next": { version: "16.4.6" } } }),
        ".nvmrc": "22",
        "apps/web/package.json": manifest({ next: "^16.0.0" }),
        "apps/web/src/index.ts": "",
        "docker/api/Dockerfile": "FROM postgres:17",
        "packages/config/package.json": manifest({}),
        ...Object.fromEntries(["node_modules/x", "vendor/x", "tests/x", "examples/x", "src/__fixtures__/x", ".github/x", ".devcontainer"].map((folder) => [`${folder}/Dockerfile`, "FROM mysql:5"])),
        ".docker/Dockerfile": "FROM redis:7.2",
      },
    });
    const { items, problems } = await read(["acme/shop"]);
    assert.deepEqual(problems, []);
    assert.deepEqual(items.map((i) => [i.externalId, i.name, i.components.map((c) => `${c.name} ${c.version} ${c.source}`)]), [
      ["acme/shop", "shop", ["node 22 .nvmrc"]],
      ["acme/shop#.docker", "shop/.docker", ["redis 7.2 .docker/Dockerfile"]],
      ["acme/shop#apps/web", "shop/apps/web", ["next 16.4.6 apps/web/package.json"]],
      ["acme/shop#docker/api", "shop/docker/api", ["postgres 17 docker/api/Dockerfile"]],
    ]);
    assert.deepEqual([items[0].kind, items[0].url, items[0].facts], ["repository", "https://github.example.com/acme/shop", { Repository: "acme/shop (release/2)", Language: "TypeScript" }]);
    assert.deepEqual([items[2].url, items[2].facts], ["https://github.example.com/acme/shop/tree/release/2/apps/web", { Repository: "acme/shop (release/2)", Folder: "apps/web" }]);
    assert.equal(received.filter((r) => r.path.includes("/blobs/")).length, 7, "nothing else is loaded");
  });

  it("leaves out a root without content, but never the only item", async () => {
    github({ "acme/mono": { "web/package.json": manifest({ next: "16" }), "yarn.lock": "" }, "acme/docs": { "README.md": "" } });
    assert.deepEqual(ids((await read(["acme/mono", "acme/docs"])).items), ["acme/mono#web", "acme/docs"]);
  });

  it("sends the headers GitHub asks for, also to an Enterprise server", async () => {
    github({ "acme/shop": { Dockerfile: "FROM node:22" } }, "/api/v3");
    assert.deepEqual(ids((await read(["acme/shop"], "/api/v3/")).items), ["acme/shop"]);
    for (const { path, headers } of received) {
      const accept = path.includes("/blobs/") ? "application/vnd.github.raw+json" : "application/vnd.github+json";
      assert.deepEqual([headers.accept, headers.authorization, headers["x-github-api-version"], headers["user-agent"]], [accept, `Bearer ${TOKEN}`, "2022-11-28", "HorizonEA"], path);
    }
  });

  it("recognises a repository however its name is written", async () => {
    github({ "Acme/Shop": { Dockerfile: "FROM node:22", "Web/Dockerfile": "FROM node:22" } });
    const { items, problems } = await read(["Acme/Shop", "Acme/Other"]);
    assert.deepEqual(items.map((i) => [i.externalId, i.name, i.facts.Repository]), [["acme/shop", "Shop", "Acme/Shop (release/2)"], ["acme/shop#Web", "Shop/Web", "Acme/Shop (release/2)"]]);
    assert.deepEqual(problems, [{ externalId: "acme/other", message: "Acme/Other: Not found, or the token may not see it (HTTP 404)" }]);
  });

  it("links only to web pages", async () => {
    github({ "acme/shop": { "web/Dockerfile": "FROM node:22" } });
    for (const [address, expected] of [["javascript:alert(1)", undefined], ["ms-msdt:/id x", undefined], ["http://git.example.com/acme/shop", "http://git.example.com/acme/shop/tree/release/2/web"]]) {
      (answers["/repos/acme/shop"] as { html_url: string }).html_url = address!;
      assert.equal((await read(["acme/shop"])).items[0].url, expected, address);
    }
  });

  it("goes on when one repository cannot be read, and fails when none can", async () => {
    github({ "acme/shop": { Dockerfile: "FROM node:22" }, "acme/half": { Dockerfile: "FROM node:22" } });
    answers["/repos/acme/half/git/blobs/sha0"] = status(500);
    const { items, problems } = await read(["acme/secret", "acme/shop", "acme/half"]);
    assert.deepEqual(ids(items), ["acme/shop"]);
    assert.deepEqual(problems, [
      { externalId: "acme/secret", message: "acme/secret: Not found, or the token may not see it (HTTP 404)" },
      { externalId: "acme/half", message: "acme/half: The source answered with HTTP 500" },
    ]);
    assert.equal(await messageOf(read(["acme/secret", "acme/other"])), "No repository can be read. acme/secret: Not found, or the token may not see it (HTTP 404)");
  });

  it("reports what a very large repository leaves out", async () => {
    const folders = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`apps/a${String(i).padStart(2, "0")}/Dockerfile`, "FROM node:22"]));
    const many = Object.fromEntries(Array.from({ length: 210 }, (_, i) => [`Dockerfile.${String(i).padStart(3, "0")}`, "FROM node:22"]));
    github({ "acme/wide": folders, "acme/deep": many, "acme/cut": { Dockerfile: "FROM node:22" } });
    (answers["/repos/acme/cut/git/trees/release%2F2?recursive=1"] as { truncated: boolean }).truncated = true;
    const { items, problems } = await read(["acme/wide", "acme/deep", "acme/cut"]);
    assert.equal(items.filter((i) => i.externalId.startsWith("acme/wide")).length, 39);
    assert.equal(items.find((i) => i.externalId === "acme/deep")!.components.length, 200);
    assert.deepEqual(problems.map((p) => p.message), [
      "acme/wide: Only 40 of 51 folders were read",
      "acme/deep: Only 200 of 210 files were read",
      "acme/cut: GitHub shortened the list of files because the repository is very large. Some folders may be missing",
    ]);
  });

  it("leaves out a folder that was read only in part, so that nothing in it looks removed", async () => {
    const many = Object.fromEntries(Array.from({ length: 199 }, (_, i) => [`api/Dockerfile.${String(i).padStart(3, "0")}`, "FROM node:22"]));
    github({ "acme/mono": { ...many, "web/Dockerfile": "FROM node:22", "web/package.json": manifest({ next: "16" }) } });
    const { items, problems } = await read(["acme/mono"]);
    assert.deepEqual(ids(items), ["acme/mono#api"]);
    assert.deepEqual(problems, [{ externalId: "acme/mono", message: "acme/mono: Only 200 of 201 files were read" }]);
  });

  it("does not load files that are too large, also not together", async () => {
    const sizes: Record<string, number> = {
      "yarn.lock": 9_000_000,
      "a/requirements.txt": 1_500_000,
      "b/compose.yml": 1_500_000,
      "b/Dockerfile": 100,
      "c/package.json": 1000,
      "d/yarn.lock": 20_000_000,
      "e/Dockerfile": 3_000_000,
      "f/Dockerfile": 3_000_000,
      "d/web/package.json": 1000,
    };
    github({ "acme/shop": Object.fromEntries(Object.keys(sizes).map((path) => [path, path.endsWith("package.json") ? manifest({ next: "16" }) : path.endsWith(".txt") ? "Django==5.2.1" : "FROM node:22"])) });
    for (const file of (answers["/repos/acme/shop/git/trees/release%2F2?recursive=1"] as { tree: { path: string; size?: number }[] }).tree) file.size = sizes[file.path];
    const { items, problems } = await read(["acme/shop"]);
    // What lies below a lock file that was not read would have other versions.
    assert.deepEqual(ids(items), ["acme/shop#a", "acme/shop#c"]);
    assert.deepEqual(problems.map((p) => p.message), ["acme/shop: Not read, because the files are too large: b/compose.yml, d/yarn.lock, e/Dockerfile and 1 more"]);
    assert.equal(received.filter((r) => r.path.includes("/blobs/")).length, 5);
  });
});

describe("a whole reading", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.EOL_LOOKUP;
  });
  const release = (name: string, eolFrom: string) => ({ name, label: name, releaseDate: "2024-01-01", isEol: false, eolFrom });
  const index = [
    { name: "postgresql", label: "PostgreSQL", aliases: [], category: "database", identifiers: [{ type: "purl", id: "pkg:docker/library/postgres" }], releases: [release("16", "2028-11-09")] },
    { name: "ubuntu", label: "Ubuntu", aliases: [], category: "os", identifiers: [], releases: [release("24.04", "2029-05-31")] },
  ];

  it("asks the source only when products can be looked up", async () => {
    answers = coolify();
    process.env.EOL_LOOKUP = "false";
    assert.match(await messageOf(readSource("coolify", { url: base, token: TOKEN, repositories: [] })), /EOL_LOOKUP=false/);
    assert.equal(received.length, 0);
  });

  it("joins the items with their products", async () => {
    globalThis.fetch = (async () => Response.json({ result: index })) as typeof fetch;
    answers = { ...coolify(), "/api/v1/servers/srv-2": { server_metadata: { os: "Arch Linux" } } };
    const { items, problems } = await readSource("coolify", { url: base, token: TOKEN, repositories: [] });
    assert.deepEqual(problems, []);
    const of = (id: string) => items.find((i) => i.externalId === id)!;
    assert.deepEqual([of("srv-1").operatingSystem?.product, of("srv-1").operatingSystem?.cycle, of("srv-1").operatingSystem?.version], ["ubuntu", "24.04", "24.04.5"]);
    assert.deepEqual([of("srv-2").operatingSystem, of("srv-2").unresolved], [undefined, [{ name: "Arch Linux", version: null, source: "Server", reason: "endoflife.date does not list it" }]]);
    assert.deepEqual(of("db-1").technologies.map((t) => [t.name, t.cycle, t.eolDate, t.sources]), [["PostgreSQL", "16", "2028-11-09", ["Docker image"]]]);
    assert.deepEqual(of("svc-1").unresolved.map((u) => u.name), ["grafana/grafana", "postgres"]);
    assert.deepEqual(Object.keys(of("db-1")).sort(), ["externalId", "facts", "kind", "name", "runsOn", "technologies", "unresolved", "url"], "only what is stored");

    received = [];
    github({ "acme/shop": { Dockerfile: "FROM postgres:16" } });
    const [repository] = (await readSource("github", { url: base, token: TOKEN, repositories: ["acme/shop"] })).items;
    assert.deepEqual([repository.externalId, repository.technologies.map((t) => t.product)], ["acme/shop", ["postgresql"]]);
  });

  it("keeps the items of a repository when somebody writes its name differently", async () => {
    Object.assign(process.env, { PGLITE_DATA_DIR: "memory://", SEED_DEMO_DATA: "false", ENCRYPTION_KEY: "a long random text for the tests" });
    delete process.env.DATABASE_URL;
    const { getDb } = await import("../src/lib/db/client");
    const { createConnection, updateConnection } = await import("../src/lib/connections/store");
    const { readConnection } = await import("../src/lib/connections/sync");
    const db = await getDb();
    try {
      globalThis.fetch = (async () => Response.json({ result: index })) as typeof fetch;
      github({ "acme/shop": { Dockerfile: "FROM postgres:16" }, "Acme/Shop": { Dockerfile: "FROM postgres:16" } });
      const { id } = await createConnection(db, { kind: "github", name: "Code", url: base, token: TOKEN, repositories: ["acme/shop", "acme/other"] });
      const before = await readConnection(db, id);
      await updateConnection(db, id, { repositories: ["Acme/Shop", "Acme/Other"] });
      const after = await readConnection(db, id);
      assert.deepEqual(after.items.map((i) => [i.id, i.name, i.missingSince]), [[before.items[0].id, "Shop", null]]);
      assert.deepEqual(after.connection.problems, ["Acme/Other: Not found, or the token may not see it (HTTP 404)"]);
    } finally {
      await (await globalThis.__horizonDb)?.close();
    }
  });
});
