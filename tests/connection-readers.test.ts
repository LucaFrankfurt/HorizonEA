import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { getJson, getText, inParallel } from "../src/lib/connections/http";
import { formatDate, todayISO } from "../src/lib/dates";
import { readSource } from "../src/lib/connections/read";
import { readCoolify } from "../src/lib/connections/coolify";
import { readGitHub } from "../src/lib/connections/github";
import { readGrafana } from "../src/lib/connections/grafana";

const TOKEN = "1|token-that-must-not-leak";
type Answer = unknown | ((req: http.IncomingMessage, res: http.ServerResponse) => void);

/** Answers per path, with or without its query: JSON, or a function that answers itself. 404 when not set. */
let answers: Record<string, Answer> = {};
let received: { path: string; headers: http.IncomingHttpHeaders }[] = [];
let base: string;
const status = (code: number, headers: Record<string, string> = {}, body = "") => (_req: http.IncomingMessage, res: http.ServerResponse) => void res.writeHead(code, headers).end(body);
const source = http.createServer((req, res) => {
  received.push({ path: req.url!, headers: req.headers });
  const answer = answers[req.url!] ?? answers[req.url!.split("?")[0]];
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

const env = (values: Record<string, unknown>) => Object.entries(values).map(([key, value]) => ({ uuid: "v", key, value, real_value: value, is_preview: false, is_literal: false }));

describe("Addresses from Coolify", () => {
  const ID = "xk4sggw0gw8cs0ocoowwks0g";
  const read = () => readCoolify({ url: base, token: TOKEN, repositories: [], readAddresses: true });
  /** The variables of the applications and services in `coolify()`, none by default. */
  const withVariables = (variables: Record<string, Answer>) => {
    answers = { ...coolify(), ...Object.fromEntries(["applications/app-1", "applications/app-2", "applications/app-3", "services/svc-1"].map((path) => [`/api/v1/${path}/envs`, variables[path.split("/")[1]] ?? []])) };
  };
  const hosts = ({ items }: { items: { kind: string; externalId: string; name: string; facts: Record<string, string> }[] }) => items.filter((i) => i.kind === "host");

  it("lists the hosts that are configured, and who is", async () => {
    withVariables({
      "app-1": env({
        PAYMENT_URL: "https://api.pay.example/v1", PAYMENT_HOOK: "https://api.pay.example:8443/hook", LEDGER: '{"db":{"url":"postgres:\\/\\/u:p@ledger.cloud.example:5432\\/x"}}', EMPTY: "", NOTHING: null,
      }),
      "app-2": env({ PAY: "https://api.pay.example", TAX: "http://192.0.2.40:8080/tax", METRICS: "http://192.0.2.40/metrics" }),
      "svc-1": env({ SMTP: "smtp://mail.pay.example" }),
    });
    const found = await read();
    assert.deepEqual(found.problems, []);
    assert.deepEqual(hosts(found).map((i) => [i.externalId, i.name, i.facts]).sort(), [
      ["host:192.0.2.40:80", "192.0.2.40:80", { "Used by": "search", "Found in": "METRICS" }],
      ["host:192.0.2.40:8080", "192.0.2.40:8080", { "Used by": "search", Port: "8080", "Found in": "TAX" }],
      ["host:api.pay.example", "api.pay.example", { "Used by": "search, shop-web", Port: "8443", "Found in": "PAY, PAYMENT_HOOK, PAYMENT_URL" }],
      ["host:ledger.cloud.example", "ledger.cloud.example", { "Used by": "shop-web", Port: "5432", "Found in": "LEDGER" }],
      ["host:mail.pay.example", "mail.pay.example", { "Used by": "monitoring", "Found in": "SMTP" }],
    ]);
    assert.deepEqual(found.flows!.find((f) => f.from === "app-1" && f.to === "host:api.pay.example"), { from: "app-1", to: "host:api.pay.example", evidence: "configuration", protocol: "https", detail: "PAYMENT_HOOK, PAYMENT_URL" });
    assert.equal(found.flows!.length, 6);
    assert.equal(found.items.length, 7 + 5);
  });

  it("knows the resources of the same Coolify under their addresses, and leaves out their own", async () => {
    withVariables({
      "app-1": env({
        APP_URL: "https://www.example.com", STACK: "https://stack.example.com/api", DATABASE_URL: "postgres://u:p@db-1:5432/x", ME: "http://app-1:3000", SELF: "http://shop-web:3000",
        MINIO: "http://minio:9000", LOCAL: "http://localhost:3000", BY_NAME: "http://shop-db:5432",
      }),
      "svc-1": env({ GF_SERVER_ROOT_URL: "https://grafana.example.com" }),
    });
    const found = await read();
    assert.deepEqual(found.flows!.map((f) => `${f.from} ${f.to} ${f.detail}`).sort(), ["app-1 app-3 STACK", "app-1 db-1 DATABASE_URL", "app-1 host:shop-db BY_NAME"], "a mere name is no proof, so a person decides about it");
    assert.deepEqual(hosts(found).map((i) => i.name), ["shop-db"]);
  });

  it("points out addresses of resources that Coolify no longer has", async () => {
    const other = "0ldssggw0gw8cs0ocoowwks0";
    withVariables({
      "app-1": env({ A: `http://${other}.192.0.2.7.sslip.io`, B: `postgres://u:p@${other}:5432/x`, C: `https://${other}.apps.example.org`, D: `https://${other}.pay.example`, E: `http://web-${ID}:80`, F: `http://${ID}.192.0.2.7.sslip.io` }),
    });
    (answers["/api/v1/servers"] as { settings?: object }[])[0].settings = { wildcard_domain: "https://apps.example.org", sentinel_token: "SECRET" };
    (answers["/api/v1/databases"] as { data: { uuid: string }[] }).data[0].uuid = ID;
    const found = await read();
    const notes = Object.fromEntries(hosts(found).map((i) => [i.name, i.facts.Note]));
    const gone = "Coolify has no resource with this address any more";
    assert.deepEqual(notes, { [`${other}.192.0.2.7.sslip.io`]: gone, [other]: gone, [`${other}.apps.example.org`]: gone, [`${other}.pay.example`]: undefined }, "elsewhere such a name can mean anything");
    assert.deepEqual(found.flows!.filter((f) => f.to === ID).map((f) => f.detail), ["E, F"]);
  });

  it("leaves out the copies for pull requests, and takes the resolved value", async () => {
    withVariables({ "app-1": [{ key: "A", value: "https://preview.pay.example", real_value: "https://preview.pay.example", is_preview: true }, { key: "B", value: "{{team.PAY}}", real_value: "https://api.pay.example", is_preview: false }] });
    assert.deepEqual(hosts(await read()).map((i) => i.name), ["api.pay.example"]);
  });

  it("asks for variables only when it is told to", async () => {
    withVariables({ "app-1": env({ A: "https://api.pay.example" }) });
    const { flows, items } = await readCoolify({ url: base, token: TOKEN, repositories: [] });
    assert.deepEqual([flows, items.length, received.filter((r) => r.path.endsWith("/envs")).length], [undefined, 7, 0]);
    await read();
    assert.equal(received.filter((r) => r.path.endsWith("/envs")).length, 4, "applications and services");
  });

  it("explains once which permission is missing, and reads everything else as usual", async () => {
    const hidden = [{ uuid: "v", key: "A", is_preview: false }, { uuid: "w", key: "B", is_preview: false }];
    withVariables({ "app-1": hidden, "app-2": hidden, "app-3": status(403), "svc-1": env({ PAY: "https://api.pay.example" }) });
    const { items, flows, unread, problems } = await read();
    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /permission "read:sensitive"/);
    assert.ok(problems[0].message.length <= 300, "longer ones are cut off");
    assert.deepEqual([items.length, flows!.length, unread!.sort()], [8, 1, ["app-1", "app-2", "app-3"]]);
  });

  it("tells locked variables from a missing permission", async () => {
    const locked = (key: string) => ({ uuid: "v", key, is_preview: false, is_shown_once: true });
    const PAY = env({ PAY: "https://api.pay.example" });
    const cases: [string, unknown[], { problems: RegExp[]; locked: Record<string, string[]>; unread: string[]; flows: number }][] = [
      ["all locked", [locked("A"), locked("B")], { problems: [/^2 environment variables are locked in Coolify/], locked: { "app-1": ["A", "B"] }, unread: [], flows: 0 }],
      ["one of two locked", [locked("A"), ...PAY], { problems: [/^1 environment variable is locked in Coolify/], locked: { "app-1": ["A"] }, unread: [], flows: 1 }],
      ["one that is null", [{ uuid: "v", key: "A", value: null, real_value: null }], { problems: [], locked: {}, unread: [], flows: 0 }],
      ["locked, and no permission for the other one", [locked("A"), { uuid: "w", key: "B" }], { problems: [/permission "read:sensitive"/], locked: {}, unread: ["app-1"], flows: 0 }],
    ];
    for (const [name, variables, expected] of cases) {
      withVariables({ "app-1": variables });
      const { problems, locked, unread, flows } = await read();
      assert.deepEqual([locked, unread, flows!.length, problems.length], [expected.locked, expected.unread, expected.flows, expected.problems.length], name);
      expected.problems.forEach((message, i) => assert.match(problems[i].message, message, name));
    }
  });

  it("goes on when the variables of some cannot be read", async () => {
    withVariables({ "app-1": status(500), "app-2": status(500), "app-3": { message: "private-answer" }, "svc-1": env({ PAY: "https://api.pay.example" }) });
    const { flows, unread, problems } = await read();
    assert.deepEqual(problems.map((p) => p.message).sort(), [
      'The environment variables of "shop-web" and 1 more cannot be read. The source answered with HTTP 500',
      'The environment variables of "stack" cannot be read. Unexpected answer',
    ]);
    assert.deepEqual([flows!.length, unread!.sort()], [1, ["app-1", "app-2", "app-3"]]);
  });

  it("lets no password, path, query or other value through, neither here nor into the log", async () => {
    const values = {
      A: "postgres://SECRETuser:SECRET@db.pay.example:5432/SECRETdb?password=SECRET", B: "https://api.pay.example/SECRET/path?key=SECRET#SECRET", C: "SECRET", D: '{"key":"SECRET","url":"https://SECRET@j.pay.example/SECRET"}',
      E: "postgres://user.main:12/SECRET.word@db.pay.example/x", F: "tcp://db.pay.example;password=x@SECRET.word", G: "https://hooks.pay.example/services/SECRET", H: 42, I: { url: "https://SECRET" }, J: ["SECRET"],
      "SECRET with a space": "https://k.pay.example",
    };
    const logged: unknown[] = [];
    const { log, info, warn, error } = console;
    console.log = console.info = console.warn = console.error = (...args: unknown[]) => void logged.push(args);
    try {
      withVariables({ "app-1": env(values), "app-2": { SECRET: "SECRET" }, "app-3": status(500, {}, "SECRET"), "svc-1": (_req: unknown, res: http.ServerResponse) => res.end("SECRET") });
      const found = await read();
      assert.equal(hosts(found).length, 5);
      assert.doesNotMatch(JSON.stringify(found), /SECRET|token-that-must-not-leak/i);
    } finally {
      Object.assign(console, { log, info, warn, error });
    }
    assert.deepEqual(logged, []);
  });
});

/** An answer of Tempo 2.x to a TraceQL metrics query: attribute values → calls per hour. The value of an hour without calls is missing. */
const series = (attributes: string[], rows: [string[], (number | null)[]][]) => ({
  series: rows.map(([values, calls]) => ({
    labels: attributes.map((key, i) => ({ key, value: { stringValue: values[i] } })),
    samples: calls.map((value, hour) => ({ timestampMs: String(1798714800000 + hour * 3_600_000), ...(value !== null && { value }) })),
    exemplars: [{ labels: [{ key: "trace:id", value: { stringValue: "private-answer" } }], value: 1, timestampMs: "1798714800000" }],
  })),
  metrics: { inspectedBytes: "1" },
});

describe("Grafana", () => {
  const read = (path = "") => readGrafana({ url: base + path, token: TOKEN, repositories: [] });
  const SERVICE = "resource.service.name";
  const query = (uid: string, q: string) => `/api/datasources/proxy/uid/${uid}/api/metrics/query_range?q=${encodeURIComponent(q)}&since=24h&step=1h`;
  const byAddress = (attribute: string) => `{ kind = client && ${attribute} != nil } | count_over_time() by (${SERVICE}, ${attribute})`;
  type Rows = [string[], (number | null)[]][];
  /** What one Tempo answers: its services, and calls by the older and the newer attribute. */
  const tempo = (uid: string, services: string[], older: Rows = [], newer: Rows = []) => {
    answers[query(uid, `{ } | count_over_time() by (${SERVICE})`)] = series([SERVICE], services.map((name) => [[name], [1]]));
    answers[query(uid, byAddress("span.net.peer.name"))] = series([SERVICE, "span.net.peer.name"], older);
    answers[query(uid, byAddress("span.server.address"))] = series([SERVICE, "span.server.address"], newer);
  };
  const sources = (...uids: string[]) => (answers["/api/datasources"] = [{ uid: "loki", type: "loki", name: "Loki" }, ...uids.map((uid) => ({ id: 1, uid, type: "tempo", name: `Tempo ${uid}`, url: "http://tempo:3200" }))]);
  const today = () => formatDate(todayISO());

  it("lists the services that send traces, the hosts they call and how often", async () => {
    sources("t1");
    tempo("t1", ["shop-web", "billing-staging"], [[["shop-web", "API.pay.example"], [4, null, 1200]], [["shop-web", "tiles.example.org:8443"], [1]], [["billing-staging", "api.pay.example"], [6]]]);
    const { items, flows, problems } = await read();
    assert.deepEqual(problems, []);
    assert.deepEqual(items.map((i) => [i.kind, i.externalId, i.name, i.facts]), [
      ["telemetry", "service:shop-web", "shop-web", { "Calls to others": `1,205 within 24 hours (${today()})` }],
      ["telemetry", "service:billing-staging", "billing-staging", { "Calls to others": `6 within 24 hours (${today()})`, Environment: "Staging" }],
      ["host", "host:api.pay.example", "api.pay.example", { Calls: `1,210 within 24 hours (${today()})`, "Called by": "billing-staging, shop-web" }],
      ["host", "host:tiles.example.org", "tiles.example.org", { Calls: `1 within 24 hours (${today()})`, "Called by": "shop-web" }],
    ]);
    assert.deepEqual(flows, [
      { from: "service:shop-web", to: "host:api.pay.example", evidence: "traces", calls: 1204 },
      { from: "service:shop-web", to: "host:tiles.example.org", evidence: "traces", calls: 1 },
      { from: "service:billing-staging", to: "host:api.pay.example", evidence: "traces", calls: 6 },
    ]);
    assert.ok(received.every((r) => r.headers.authorization === `Bearer ${TOKEN}`));
    assert.doesNotMatch(JSON.stringify(items), /private-answer/);
  });

  it("prefers the newer attribute, and counts no call twice", async () => {
    sources("t1");
    tempo("t1", ["shop"], [[["shop", "both.example.org"], [14]], [["shop", "old.example.org"], [3]]], [[["shop", "both.example.org"], [10]], [["shop", "new.example.org"], [2]]]);
    const { flows } = await read();
    assert.deepEqual(Object.fromEntries(flows!.map((f) => [f.to, f.calls])), { "host:both.example.org": 10, "host:old.example.org": 3, "host:new.example.org": 2 });
  });

  it("knows services without calls, and leaves out this machine and what has no name", async () => {
    sources("t1");
    tempo("t1", ["cron", "nil", ""], [[["cron", "localhost"], [5]], [["cron", "127.0.0.1"], [5]], [["cron", "::1"], [5]], [["cron", ""], [5]], [["cron", "nil"], [5]], [["cron", "zero.example.org"], [null]], [["cron", "10.1.2.3:x"], [5]], [["nil", "a.example.org"], [5]]]);
    const { items, flows } = await read();
    assert.deepEqual([items.map((i) => [i.name, i.facts["Calls to others"]]), flows], [[["cron", `None within 24 hours (${today()})`]], []]);
  });

  it("finds Tempo in the settings of the page when the list of data sources is refused", async () => {
    answers["/api/datasources"] = status(403);
    answers["/api/frontend/settings"] = { buildInfo: {}, datasources: { "-- Grafana --": { type: "grafana" }, Traces: { uid: "t 1", type: "tempo", meta: {} }, Logs: { uid: "l", type: "loki" } } };
    tempo("t 1".replace(" ", "%20"), ["shop"]);
    assert.deepEqual((await read()).items.map((i) => i.name), ["shop"]);
    answers["/api/datasources"] = status(401);
    assert.match(await messageOf(read()), /token was refused/);
  });

  it("reads every Tempo, and goes on when one of them fails", async () => {
    sources("t1", "t2", "t3");
    tempo("t1", ["shop"], [[["shop", "a.example.org"], [1]]]);
    tempo("t2", ["shop", "billing"], [[["shop", "a.example.org"], [2]]]);
    const { items, flows, problems } = await read();
    assert.deepEqual([items.map((i) => i.name), flows!.map((f) => f.calls)], [["shop", "billing", "a.example.org"], [3]]);
    assert.deepEqual(problems.map((p) => p.message), ['The traces in "Tempo t3" cannot be read. Not found, or the token may not see it (HTTP 404). Counting calls needs Tempo 2.4 or later']);
    sources("t3");
    assert.match(await messageOf(read()), /The traces in "Tempo t3" cannot be read/);
  });

  /**
   * A Tempo that counts spans itself and refuses longer ranges than `maxHours`.
   * Up to 2.9 a number belongs to the hour that begins at its time, and the last
   * one knows only a piece of its hour. 2.10 names the end of the hour, and adds
   * the hour before the range.
   */
  const countingTempo = (uid: string, version: "2.6" | "2.10", maxHours: number, spans: { service: string; address: string; at: number }[]) => {
    const HOUR = 3_600_000;
    answers[`/api/datasources/proxy/uid/${uid}/api/metrics/query_range`] = (req: http.IncomingMessage, res: http.ServerResponse) => {
      const asked = new URL(req.url!, base).searchParams;
      const since = asked.get("since");
      const [start, end] = since ? [Date.now() - parseInt(since) * HOUR, Date.now()] : [Number(asked.get("start")) * 1000, Number(asked.get("end")) * 1000];
      if (end - start > maxHours * HOUR) return status(400, {}, "private-answer")(req, res);
      const keys = /by \((.*)\)/.exec(asked.get("q")!)![1].split(", ");
      const [first, last] = [Math.floor(start / HOUR) * HOUR, Math.ceil(end / HOUR) * HOUR];
      const rows = new Map<string, Map<number, number>>();
      for (const { service, address, at } of spans) {
        if (keys.includes("span.server.address") || (version === "2.6" ? at < first || at > last : at <= first - HOUR || at > last)) continue;
        const hour = (version === "2.6" ? Math.floor : Math.ceil)(at / HOUR) * HOUR;
        const row = JSON.stringify([service, address].slice(0, keys.length));
        rows.set(row, (rows.get(row) ?? new Map()).set(hour, (rows.get(row)?.get(hour) ?? 0) + 1));
      }
      const series = [...rows].map(([row, hours]) => ({ labels: (JSON.parse(row) as string[]).map((stringValue, i) => ({ key: keys[i], value: { stringValue } })), samples: [...hours].map(([hour, value]) => ({ timestampMs: String(hour), value })) }));
      res.end(JSON.stringify({ series }));
    };
  };

  it("asks for the day in parts when Tempo refuses 24 hours at once, and counts every call once", async () => {
    sources("t1");
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    // Three calls in each of 22 hours, one of them on the hour, where two parts meet.
    const spans = Array.from({ length: 22 }, (_, i) => hour - i * 3_600_000).flatMap((at) => [at, at - 60_000, at - 1_800_000].map((time) => ({ service: "shop", address: "api.pay.example", at: time })));
    for (const version of ["2.6", "2.10"] as const) {
      countingTempo("t1", version, 3, [...spans, { service: "cron", address: "localhost", at: hour }]);
      received = [];
      const { items, flows, problems } = await read();
      assert.deepEqual([flows!.map((f) => [f.from, f.calls]), items.map((i) => i.name), problems], [[["service:shop", 66]], ["shop", "cron", "api.pay.example"], []], version);
      const ranges = received.map((r) => new URL(r.path, base).searchParams).filter((asked) => asked.has("start") && asked.get("q")!.startsWith("{ }")).map((asked) => [Number(asked.get("start")), Number(asked.get("end"))]);
      assert.deepEqual([ranges.length, ranges.every(([start, end]) => end - start === 3 * 3600 && start % 3600 === 0), ranges.at(-1)![1] - ranges[0][0]], [8, true, 24 * 3600], version);
    }
    countingTempo("t1", "2.10", 1, spans);
    assert.equal(await messageOf(read()), 'The traces in "Tempo t1" cannot be read. The source answered with HTTP 400. Tempo must allow a range of 3 hours or more: query_frontend.metrics.max_duration in its configuration');
  });

  it("rounds and limits what the database could not store, and leaves out names that are none", async () => {
    sources("t1", "t2");
    const long = "x".repeat(501);
    tempo("t1", ["shop", "a\u0000b", long], [[["shop", "half.example.org"], [1.2, 1.3]], [["shop", "many.example.org"], [3e9]], [["shop", "wrong.example.org"], [-5]], [["a\u0000b", "a.example.org"], [5]], [[long, "b.example.org"], [5]]]);
    tempo("t2", ["shop"], [[["shop", "sum.example.org:80"], [2e9]], [["shop", "sum.example.org"], [2e9]]]);
    const { items, flows, problems } = await read();
    assert.deepEqual(Object.fromEntries(flows!.map((f) => [f.to, f.calls])), { "host:half.example.org": 3, "host:many.example.org": 2_147_483_647, "host:sum.example.org": 2_147_483_647 });
    assert.deepEqual(items.map((i) => i.name).sort(), ["half.example.org", "many.example.org", "shop", "sum.example.org"]);
    assert.deepEqual(problems.map((p) => p.message), ['2 services in "Tempo t1" were left out: the name is longer than 500 characters or contains control characters']);
  });

  it("says so when Tempo delivers only a part", async () => {
    sources("t1");
    tempo("t1", ["shop"], [[["shop", "a.example.org"], [1]]]);
    Object.assign(answers[query("t1", byAddress("span.net.peer.name"))] as object, { status: "PARTIAL", message: "private-answer" });
    const { flows, problems } = await read();
    assert.equal(flows!.length, 1, "what it has delivered counts");
    assert.deepEqual(problems.map((p) => p.message), ['Tempo has delivered only a part of the calls in "Tempo t1", because there are more than its limit max_response_series allows. Interfaces can therefore appear as not seen']);
    assert.ok(problems[0].message.length <= 300, "longer ones are cut off");
  });

  it("explains what is missing", async () => {
    sources();
    assert.match(await messageOf(read()), /no data source of the type Tempo/);
    sources("t1");
    tempo("t1", []);
    assert.match(await messageOf(read()), /no traces from the last 24 hours/);
    answers["/api/datasources"] = { message: "private-answer" };
    assert.match(await messageOf(read()), /Check whether the address is that of a Grafana/);
    answers["/api/datasources"] = (_req: unknown, res: http.ServerResponse) => res.end("<html>private-answer</html>");
    assert.match(await messageOf(read()), /not JSON/);
  });

  it("takes the 200 most called hosts and says so", async () => {
    sources("t1");
    tempo("t1", ["hooks"], Array.from({ length: 205 }, (_, i): [string[], number[]] => [["hooks", `h${i}.example.org`], [i + 1]]));
    const { items, flows, problems } = await read();
    const hosts = items.filter((i) => i.kind === "host").map((i) => i.name);
    assert.deepEqual([hosts.length, flows!.length, hosts[0], hosts.includes("h4.example.org"), hosts.includes("h5.example.org")], [200, 200, "h204.example.org", false, true]);
    assert.deepEqual(problems.map((p) => p.message), ["Only the 200 most called of 205 addresses were taken"]);
  });

  it("finds a Grafana below a path that looks like one of its pages, and asks nothing else on that host", async () => {
    sources("t1");
    tempo("t1", ["shop"]);
    const grafana = answers;
    for (const [folder, pages] of [["/dashboards", ["", "/d/abc/requests", "/explore"]], ["/api/grafana", ["", "/login", "/d/abc/login"]], ["/d", ["", "/dashboards"]]] as const) {
      answers = Object.fromEntries(Object.entries(grafana).map(([path, answer]) => [folder + path, answer]));
      for (const page of pages) {
        received = [];
        assert.equal((await read(folder + page)).items.length, 1, folder + page);
        assert.deepEqual(received.filter((r) => !r.path.startsWith(folder)), [], folder + page);
      }
      for (const [code, message] of [[401, /token was refused/], [403, /lacks the permission.*HTTP 403/], [429, /Too many requests/], [503, /answered with HTTP 503/]] as const) {
        received = [];
        answers[`${folder}/api/datasources`] = status(code);
        assert.match(await messageOf(read(folder)), message, "not that there is nothing further up");
        assert.deepEqual(received.filter((r) => !r.path.startsWith(folder)), [], `${folder} ${code}`);
        // A sign-in in front of the pages only answers like this below them.
        if (code < 429 && folder !== "/api/grafana") assert.match(await messageOf(read(folder)), /enter only that of Grafana itself, such as http:\/\/127\.0\.0\.1:\d+$/);
      }
      delete answers[`${folder}/api/datasources`];
    }
    answers = grafana;
    // Grafana answers everything below its pages with a page, or with the way to the login.
    for (const page of [(_req: unknown, res: http.ServerResponse) => res.end("<html>private-answer</html>"), status(302, { location: "/login" })]) {
      answers["/d/abc/requests/api/datasources"] = page;
      assert.equal((await read("/d/abc/requests")).items.length, 1);
    }
    sources();
    assert.match(await messageOf(read("/dashboards")), /no data source of the type Tempo/);
  });

  it("accepts the address of any page, and works without endoflife.date", async () => {
    sources("t1");
    tempo("t1", ["shop"]);
    for (const path of ["/", "/login", "/explore", "/d/abc/requests", "/api/"]) assert.equal((await read(path)).items.length, 1, path);
    process.env.EOL_LOOKUP = "false";
    try {
      const { items, flows } = await readSource("grafana", { url: base, token: TOKEN, repositories: [] });
      assert.deepEqual([items.map((i) => [i.name, i.technologies, i.unresolved]), flows], [[["shop", [], []]], []]);
      await assert.rejects(readSource("coolify", { url: base, token: TOKEN, repositories: [] }), /EOL_LOOKUP=false/);
    } finally {
      delete process.env.EOL_LOOKUP;
    }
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
