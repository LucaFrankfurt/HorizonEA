import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
const VARIABLES = ["NODE_ENV", "AUTH_DISABLED", "DATABASE_URL", "APP_URL", "BASIC_AUTH_USER", "BASIC_AUTH_PASSWORD", "ADMIN_EMAIL", "ADMIN_PASSWORD", "OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_DEFAULT_ROLE", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_ALLOWED_DOMAINS", "MCP_TOKEN", "MCP_READ_TOKEN"];
const reset = () => VARIABLES.forEach((name) => delete process.env[name]);
reset();

const { authSettings } = await import("../src/lib/auth/config");
const { authenticate } = await import("../src/lib/auth/request");
const { hashPassword, verifyPassword } = await import("../src/lib/auth/passwords");
const { clientAddress, countAttempt } = await import("../src/lib/auth/throttle");
const { createSession } = await import("../src/lib/auth/sessions");
const { createToken } = await import("../src/lib/auth/tokens");
const { createUser, updateUser } = await import("../src/lib/auth/users");
const { RESOURCES } = await import("../src/lib/api/resources");
const { publicOrigin } = await import("../src/lib/public-url");
const { handleMcpRequest } = await import("../src/lib/mcp/http");
const { getDb } = await import("../src/lib/db/client");
const { apiTokens, sessions, users } = await import("../src/lib/db/schema");
const { POST: login } = await import("../src/app/api/auth/login/route");
const { POST: logout } = await import("../src/app/api/auth/logout/route");
const usersApi = { ...(await import("../src/app/api/users/route")), ...(await import("../src/app/api/users/[id]/route")) };
const tokensApi = { ...(await import("../src/app/api/tokens/route")), ...(await import("../src/app/api/tokens/[id]/route")) };
const applicationsApi = await import("../src/app/api/applications/route");
import type { Principal } from "../src/lib/auth/principal";
import type { Role } from "../src/lib/domain";

const APP = "http://localhost:3000";
const ADMIN = { ADMIN_EMAIL: "root@example.com", ADMIN_PASSWORD: "correct horse" };
const OIDC = { OIDC_ISSUER: "https://id.example.com", OIDC_CLIENT_ID: "horizon", OIDC_CLIENT_SECRET: "secret" };
const GOOGLE = { GOOGLE_CLIENT_ID: "horizon.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "secret" };
const root: Principal = { id: null, name: "Root", role: "admin", source: "ui" };
const configure = (variables: Record<string, string>) => {
  reset();
  Object.assign(process.env, variables);
};
const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
const request = (path: string, { method = "GET", body, ...headers }: { method?: string; body?: unknown } & Record<string, unknown> = {}) =>
  new NextRequest(APP + path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(headers as Record<string, string>) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const at = (id: unknown) => ({ params: Promise.resolve({ id: String(id) }) });

let db: Awaited<ReturnType<typeof getDb>>;
before(async () => {
  db = await getDb();
});
after(async () => {
  await (await globalThis.__horizonDb)?.close();
});
afterEach(reset);

describe("which login protects the instance", () => {
  const mode = (variables: Record<string, string>) => {
    configure(variables);
    return authSettings().mode;
  };

  it("follows from the variables", () => {
    assert.equal(mode({}), "open", "development");
    assert.equal(mode({ NODE_ENV: "production" }), "setup");
    assert.equal(mode({ NODE_ENV: "production", AUTH_DISABLED: "false" }), "setup");
    assert.equal(mode({ NODE_ENV: "production", AUTH_DISABLED: "true" }), "open");
    assert.equal(mode({ NODE_ENV: "production", BASIC_AUTH_PASSWORD: "pw" }), "basic");
    assert.equal(mode({ NODE_ENV: "production", BASIC_AUTH_PASSWORD: "pw", ...ADMIN }), "accounts");
    assert.equal(mode({ ...OIDC }), "accounts");
    assert.equal(mode({ ...OIDC, ADMIN_EMAIL: "root@example.com" }), "accounts");
    assert.equal(mode({ ...ADMIN, AUTH_DISABLED: "true" }), "accounts", "a login that is set up always counts");
    assert.equal(mode({ NODE_ENV: "production", ADMIN_EMAIL: "", ADMIN_PASSWORD: "", OIDC_ISSUER: "", GOOGLE_CLIENT_ID: "", GOOGLE_ALLOWED_DOMAINS: " ", BASIC_AUTH_PASSWORD: "" }), "setup", "docker compose passes empty values");
    assert.equal(mode({ ...OIDC, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "", GOOGLE_ALLOWED_DOMAINS: "" }), "accounts");
    assert.equal(mode({ ...GOOGLE, OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "", ADMIN_EMAIL: "root@example.com" }), "accounts", "Google needs no password for the first admin");
  });

  it("reports an incomplete setup instead of ignoring it", () => {
    const problems: [Record<string, string>, RegExp][] = [
      [{ OIDC_ISSUER: OIDC.OIDC_ISSUER, BASIC_AUTH_PASSWORD: "pw" }, /Missing: OIDC_CLIENT_ID, OIDC_CLIENT_SECRET/],
      [{ ...OIDC, OIDC_ISSUER: "http://id.example.com" }, /https/],
      [{ ...OIDC, OIDC_ISSUER: "http://localhost.evil.example" }, /https/],
      [{ ...OIDC, OIDC_ISSUER: "id.example.com" }, /https/],
      [{ ...OIDC, OIDC_DEFAULT_ROLE: "owner" }, /viewer, editor, admin/],
      [{ GOOGLE_CLIENT_ID: "x" }, /Google.*Missing: GOOGLE_CLIENT_SECRET$/],
      [{ GOOGLE_CLIENT_SECRET: "x", ...ADMIN }, /Google.*Missing: GOOGLE_CLIENT_ID$/],
      [{ GOOGLE_ALLOWED_DOMAINS: "example.com", ...ADMIN }, /Google.*Missing: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET$/],
      [{ ...GOOGLE, ...OIDC }, /only one/],
      [{ ...GOOGLE, OIDC_CLIENT_ID: "left over" }, /only one/],
      [{ ...OIDC, GOOGLE_ALLOWED_DOMAINS: "example.com" }, /only one/],
      ...["ada@example.com", "@example.com", "https://example.com", "example.com/", "*.example.com", "example", "example.com example.org", "example.com; example.org"].map(
        (domains): [Record<string, string>, RegExp] => [{ ...GOOGLE, GOOGLE_ALLOWED_DOMAINS: `example.net, ${domains}` }, /GOOGLE_ALLOWED_DOMAINS must be/],
      ),
      [{ ...GOOGLE, OIDC_DEFAULT_ROLE: "owner" }, /viewer, editor, admin/],
      [{ ADMIN_EMAIL: "root@example.com" }, /ADMIN_PASSWORD is missing/],
      [{ ADMIN_PASSWORD: "correct horse" }, /ADMIN_EMAIL is missing/],
      [{ ADMIN_EMAIL: "root@example.com", ADMIN_PASSWORD: "short" }, /at least 8/],
      [{ ADMIN_EMAIL: "root", ADMIN_PASSWORD: "correct horse" }, /e-mail/],
      [{ APP_URL: "ea.example.com" }, /APP_URL/],
    ];
    for (const [variables, expected] of problems) {
      configure(variables);
      const settings = authSettings();
      assert.ok(settings.mode === "setup" && expected.test(settings.problem), JSON.stringify([variables, settings]));
    }
    for (const issuer of ["http://localhost:8080/realms/x", "http://127.0.0.1", "http://[::1]:9"]) assert.equal(mode({ ...OIDC, OIDC_ISSUER: issuer }), "accounts", issuer);
  });

  it("knows Google by its own variables and by its address", () => {
    const oidc = (variables: Record<string, string>) => {
      configure(variables);
      const settings = authSettings();
      assert.ok(settings.mode === "accounts" && settings.oidc, JSON.stringify(settings));
      return settings.oidc;
    };
    const google = oidc({ ...GOOGLE, GOOGLE_ALLOWED_DOMAINS: " Example.com,example.org , " });
    assert.deepEqual([google.issuer.href, google.clientId, google.clientSecret, google.scopes, google.defaultRole], ["https://accounts.google.com/", GOOGLE.GOOGLE_CLIENT_ID, "secret", "openid profile email", "viewer"]);
    assert.deepEqual(google.google, { allowedDomains: ["example.com", "example.org"] });
    assert.deepEqual(oidc(GOOGLE).google, { allowedDomains: [] }, "nobody but prepared accounts");
    for (const address of ["https://accounts.google.com", "https://accounts.google.com/", "https://Accounts.Google.com/.well-known/openid-configuration"]) {
      assert.deepEqual(oidc({ ...OIDC, OIDC_ISSUER: address }).google, { allowedDomains: [] }, address);
    }
    for (const address of [OIDC.OIDC_ISSUER, "https://accounts.google.com.evil.example"]) assert.equal(oidc({ ...OIDC, OIDC_ISSUER: address }).google, undefined, address);
  });

  it("explains itself on every page and answer until a login exists", async () => {
    configure({ NODE_ENV: "production" });
    const page = proxy(request("/applications"));
    assert.deepEqual([page.status, page.headers.get("content-type")], [503, "text/html; charset=utf-8"]);
    assert.match(await page.text(), /OIDC_ISSUER.*GOOGLE_CLIENT_ID.*ADMIN_EMAIL.*BASIC_AUTH_PASSWORD.*AUTH_DISABLED=true/s);
    for (const method of ["GET", "POST"]) {
      const api = proxy(request("/api/applications", { method }));
      assert.equal(api.status, 503);
      assert.match((await api.json()).error, /without a login/);
    }
    const handler = await applicationsApi.GET(request("/api/applications"));
    assert.deepEqual([handler.status, /without a login/.test((await handler.json()).error)], [503, true], "also without the proxy");
    const mcp = () => handleMcpRequest(new Request(`${APP}/api/mcp`, { method: "POST" }));
    assert.equal((await mcp()).status, 503);
  });

  it("takes the public address from APP_URL, else from the proxy", () => {
    const origin = (headers: Record<string, string>) => publicOrigin(new Request("http://0.0.0.0:3000/x", { headers }));
    assert.equal(origin({ host: "app:3000" }), "http://app:3000");
    assert.equal(origin({ host: "app:3000", "x-forwarded-host": "ea.example.com, inner", "x-forwarded-proto": "https,http" }), "https://ea.example.com");
    assert.equal(origin({ "x-forwarded-proto": "javascript" }), "http://0.0.0.0:3000");
    assert.equal(origin({ "x-forwarded-host": "a b" }), "http://0.0.0.0:3000");
    process.env.APP_URL = "https://ea.example.com/start";
    assert.equal(origin({ "x-forwarded-host": "evil.example" }), "https://ea.example.com");
  });
});

describe("proxy with accounts", () => {
  const passes = (res: Response) => res.headers.get("x-middleware-next") === "1";
  beforeEach(() => configure({ ...ADMIN, BASIC_AUTH_PASSWORD: "pw" }));

  it("sends browsers to the sign-in page and never opens the Basic dialog", async () => {
    const page = proxy(request("/applications?q=sap"));
    assert.deepEqual([page.status, page.headers.get("location")], [307, `${APP}/login?next=%2Fapplications%3Fq%3Dsap`]);
    assert.equal(proxy(request("/")).headers.get("location"), `${APP}/login`);
    const api = proxy(request("/api/applications"));
    assert.equal(api.status, 401);
    assert.match(api.headers.get("www-authenticate")!, /^Bearer/);
    for (const path of ["/login", "/api/auth/login", "/api/auth/oidc/callback", "/.well-known/oauth-protected-resource/api/mcp", "/api/mcp"]) assert.ok(passes(proxy(request(path))), path);
  });

  it("lets sessions, API tokens and scripts with the shared login pass", () => {
    const page = proxy(request("/assets?x=1", { cookie: "horizon_session=abc", "x-horizon-path": "/forged" }));
    assert.ok(passes(page));
    assert.equal(page.headers.get("x-middleware-request-x-horizon-path"), "/assets?x=1");
    const token = { authorization: "Bearer hea_abc" };
    assert.ok(passes(proxy(request("/api/applications", token))));
    assert.equal(proxy(request("/applications", token)).status, 307, "tokens are for the API");
    assert.equal(proxy(request("/api/applications", { authorization: "Bearer other" })).status, 401);
    const login = { authorization: basic("admin", "pw") };
    assert.ok(passes(proxy(request("/api/applications", login))));
    assert.ok(passes(proxy(request("/", login))));
    assert.equal(proxy(request("/", { ...login, "sec-fetch-site": "none" })).status, 307, "a login the browser remembers is not a person");
    configure({ BASIC_AUTH_PASSWORD: "pw" });
    assert.ok(passes(proxy(request("/api/applications", token))), "API tokens work next to the shared login");
  });

  it("refuses sign-ins that another website sends", () => {
    assert.equal(proxy(request("/api/auth/login", { method: "POST", "sec-fetch-site": "cross-site" })).status, 403);
  });
});

/** Signs a new user in and returns the headers of their browser. */
let count = 0;
async function browserOf(role: Role) {
  const [user] = await db
    .insert(users)
    .values({ email: `${role}${++count}@example.com`, name: `${role} ${count}`, role })
    .returning();
  return { user, headers: { cookie: `theme=dark; horizon_session=${await createSession(db, user.id)}` } };
}

describe("accounts and sessions", () => {
  const signIn = (email: string, password: string, headers: Record<string, string> = {}) => login(request("/api/auth/login", { method: "POST", body: { email, password }, ...headers }));
  const cookieOf = (res: Response) => /horizon_session=([\w-]*)/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? "";
  beforeEach(async () => {
    configure(ADMIN);
    await db.delete(users);
  });

  it("creates the first admin once and signs in with a cookie that scripts cannot read", async () => {
    const res = await signIn(" ROOT@example.com", ADMIN.ADMIN_PASSWORD);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("set-cookie")!, /^horizon_session=[\w-]{43}; .*Max-Age=\d+;.*HttpOnly; SameSite=lax$/);
    const secure = await signIn(ADMIN.ADMIN_EMAIL, ADMIN.ADMIN_PASSWORD, { "x-forwarded-proto": "https" });
    assert.match(secure.headers.get("set-cookie")!, /Secure/);

    const value = cookieOf(res);
    assert.ok(!JSON.stringify(await db.select().from(sessions)).includes(value), "only the hash is stored");
    const [admin] = await db.select().from(users);
    assert.match(admin.passwordHash!, /^scrypt\$32768\$8\$3\$/);
    assert.deepEqual(await authenticate(new Headers({ cookie: `horizon_session=${value}` })), { id: admin.id, name: "Admin", role: "admin", source: "api" });

    process.env.ADMIN_PASSWORD = "another password";
    assert.equal((await signIn(ADMIN.ADMIN_EMAIL, "another password")).status, 401, "the variables count for an empty instance only");
    assert.equal((await db.select().from(users)).length, 1);
  });

  it("verifies passwords with a salt of their own", async () => {
    const [a, b] = await Promise.all([hashPassword("same"), hashPassword("same")]);
    assert.notEqual(a, b);
    assert.deepEqual(await Promise.all([verifyPassword("same", a), verifyPassword("Same", a), verifyPassword("", null), verifyPassword("x", undefined)]), [true, false, false, false]);
  });

  it("does not reveal whether an account exists", async () => {
    await createUser(db, { email: "gone@example.com", name: "Gone", password: "long enough" });
    await db.update(users).set({ active: false });
    await createUser(db, { email: "ana@example.com", name: "Ana", password: "long enough" });
    const answer = async (email: string, password: string) => {
      const started = performance.now();
      const res = await signIn(email, password);
      return { status: res.status, text: await res.text(), ms: performance.now() - started };
    };
    const wrong = await answer("ana@example.com", "wrong");
    const unknown = await answer("nobody@example.com", "wrong");
    const inactive = await answer("gone@example.com", "long enough");
    for (const other of [unknown, inactive]) {
      assert.deepEqual([other.status, other.text], [401, wrong.text]);
      assert.ok(other.ms > 25, `hashes as well: ${other.ms} ms`);
    }
  });

  it("slows down guessing, also when the guesses arrive together", async () => {
    await createUser(db, { email: "target@example.com", name: "Target", password: "long enough" });
    const guesses = await Promise.all(Array.from({ length: 8 }, (_, i) => signIn("target@example.com", `guess ${i}`)));
    assert.deepEqual(guesses.map((res) => res.status).sort(), [401, 401, 401, 401, 401, 429, 429, 429]);
    const blocked = await signIn("Target@example.com ", "long enough");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 800);
    assert.equal((await signIn("root@example.com", "wrong")).status, 401, "other accounts are not affected");
    const elsewhere = { "x-forwarded-for": "198.51.100.7" };
    assert.equal((await signIn("target@example.com", "long enough", elsewhere)).status, 200, "a stranger cannot lock the owner out");
    for (let i = 0; i < 100; i++) countAttempt("account:target@example.com", 100);
    assert.equal((await signIn("target@example.com", "long enough", elsewhere)).status, 429, "guessing from many addresses is limited too");
  });

  it("takes the network address from the right proxy", () => {
    const address = (value: string, proxies?: string) => {
      if (proxies) process.env.TRUSTED_PROXIES = proxies;
      else delete process.env.TRUSTED_PROXIES;
      try {
        return clientAddress(new Headers(value ? { "x-forwarded-for": value } : {}));
      } finally {
        delete process.env.TRUSTED_PROXIES;
      }
    };
    assert.deepEqual(
      [address("6.6.6.6, 1.2.3.4"), address("6.6.6.6, 1.2.3.4, 172.70.1.1", "2"), address("1.2.3.4", "2"), address("1.2.3.4", "nonsense"), address("")],
      ["1.2.3.4", "1.2.3.4", "1.2.3.4", "1.2.3.4", "unknown"],
    );
  });

  it("reads only a small body from people who are not signed in", async () => {
    const nested = "[".repeat(20_000) + "]".repeat(20_000);
    const res = await login(new NextRequest("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: nested }));
    assert.equal(res.status, 413);
  });

  it("limits an address that tries many accounts, without blocking these accounts", async () => {
    const from = (address: string) => ({ "x-forwarded-for": `1.1.1.1, ${address}` });
    for (let i = 0; i < 49; i++) countAttempt("address:6.6.6.6", 50);
    assert.deepEqual([(await signIn("a@example.com", "guess", from("6.6.6.6"))).status, (await signIn("b@example.com", "guess", from("6.6.6.6"))).status], [401, 429]);
    for (let i = 0; i < 6; i++) await signIn("ana@example.com", "guess", from("6.6.6.6"));
    assert.equal((await signIn("ana@example.com", "guess", from("7.7.7.7"))).status, 401);
  });

  it("forgets failed attempts after a success", async () => {
    await createUser(db, { email: "typo@example.com", name: "Typo", password: "long enough" });
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) assert.equal((await signIn("typo@example.com", "oops")).status, 401);
      assert.equal((await signIn("typo@example.com", "long enough")).status, 200);
    }
  });

  it("refuses bodies without credentials, and exists only with accounts", async () => {
    assert.equal((await login(request("/api/auth/login", { method: "POST", body: { email: "x" } }))).status, 400);
    configure({ BASIC_AUTH_PASSWORD: "pw" });
    assert.equal((await signIn("root@example.com", "x")).status, 404);
  });

  it("prolongs a session that is used, but not forever", async () => {
    const { headers } = await browserOf("viewer");
    const day = 86_400_000;
    const age = async (createdDaysAgo: number, expiresInDays: number) => {
      await db.update(sessions).set({ createdAt: new Date(Date.now() - createdDaysAgo * day), expiresAt: new Date(Date.now() + expiresInDays * day) });
      await authenticate(new Headers(headers));
      return Math.round(((await db.select().from(sessions))[0].expiresAt.getTime() - Date.now()) / day);
    };
    assert.equal(await age(5, 2), 7);
    assert.equal(await age(28, 1), 2, "30 days after the sign-in it ends");
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1) });
    await assert.rejects(authenticate(new Headers(headers)), { status: 401 });
  });

  it("applies a new role, a deactivation and a new password to the next request", async () => {
    const { user, headers } = await browserOf("editor");
    const create = (name: string) => applicationsApi.POST(request("/api/applications", { method: "POST", body: { name, businessDomain: "X" }, ...headers }));
    assert.equal((await create("One")).status, 201);
    await updateUser(db, user.id, { role: "viewer" });
    assert.equal((await create("Two")).status, 403);
    assert.equal((await applicationsApi.GET(request("/api/applications", headers))).status, 200);
    await updateUser(db, user.id, { active: false });
    assert.equal((await applicationsApi.GET(request("/api/applications", headers))).status, 401);
    await updateUser(db, user.id, { active: true });
    assert.equal((await applicationsApi.GET(request("/api/applications", headers))).status, 401, "old sessions do not come back");

    const again = { cookie: `horizon_session=${await createSession(db, user.id)}` };
    await updateUser(db, user.id, { password: "a new password" });
    assert.equal((await applicationsApi.GET(request("/api/applications", again))).status, 401);
    assert.equal((await signIn(user.email, "a new password")).status, 200);
  });

  it("signs out on the server, not only in the browser", async () => {
    const { headers } = await browserOf("viewer");
    const res = await logout(request("/api/auth/logout", { method: "POST", ...headers }));
    assert.match(res.headers.get("set-cookie")!, /horizon_session=;.*Max-Age=0/);
    await assert.rejects(authenticate(new Headers(headers)), { status: 401 });
  });

  it("accepts the shared login from scripts only", async () => {
    process.env.BASIC_AUTH_PASSWORD = "pw";
    const authorization = basic("admin", "pw");
    assert.equal((await authenticate(new Headers({ authorization }))).role, "admin");
    await assert.rejects(authenticate(new Headers({ authorization, "sec-fetch-site": "none" })), { status: 401 });
    await assert.rejects(authenticate(new Headers({ authorization: basic("admin", "wrong") })), { status: 401 });
    const { headers, user } = await browserOf("viewer");
    assert.equal((await authenticate(new Headers({ ...headers, authorization }))).id, user.id, "the person comes first");
    configure({ BASIC_AUTH_PASSWORD: "pw" });
    await assert.rejects(authenticate(new Headers(headers)), { status: 401 }, "sessions end with the accounts");
  });
});

describe("managing users", () => {
  beforeEach(async () => {
    configure(ADMIN);
    await db.delete(users);
  });

  it("adds, changes and removes accounts without showing hashes", async () => {
    const { headers } = await browserOf("admin");
    const add = (body: unknown) => usersApi.POST(request("/api/users", { method: "POST", body, ...headers }));
    const created = await add({ email: "bo@example.com", name: "Bo", role: "editor", password: "long enough" });
    assert.equal(created.status, 201);
    const bo = await created.json();
    assert.deepEqual([bo.role, bo.hasPassword, bo.hasSso, "passwordHash" in bo], ["editor", true, false, false]);
    assert.equal((await add({ email: "BO@example.com", name: "Bo", password: "long enough" })).status, 409);
    assert.deepEqual(Object.keys((await (await add({ email: "nope", name: "", role: "owner", password: "short" })).json()).issues).sort(), ["email", "name", "password", "role"]);
    assert.equal((await add({ email: "sso@example.com", name: "Sso", password: null })).status, 422, "nobody could sign in without single sign-on");
    Object.assign(process.env, OIDC);
    assert.equal((await add({ email: "sso@example.com", name: "Sso", password: null })).status, 201);
    configure({ ...ADMIN, ...GOOGLE });
    assert.equal((await add({ email: "ada@gmail.com", name: "Ada" })).status, 201, "waits for a sign-in with Google");

    const patch = (body: unknown, id = bo.id) => usersApi.PATCH(request(`/api/users/${id}`, { method: "PATCH", body, ...headers }), at(id));
    assert.equal((await (await patch({ role: "viewer", name: "Bob" })).json()).name, "Bob");
    assert.equal((await patch({ passwordHash: "x" })).status, 422);
    assert.equal((await patch({ role: "viewer" }, "nope")).status, 404);
    assert.equal((await usersApi.DELETE(request(`/api/users/${bo.id}`, { method: "DELETE", ...headers }), at(bo.id))).status, 204);
    assert.ok(!(await (await usersApi.GET(request("/api/users", headers))).text()).includes("scrypt"));
  });

  it("always keeps an active admin", async () => {
    const { user: first, headers } = await browserOf("admin");
    const { user: second } = await browserOf("admin");
    const change = async (body: unknown, id: string) => (await usersApi.PATCH(request("/api/users/x", { method: "PATCH", body, ...headers }), at(id))).status;
    assert.equal(await change({ active: false }, second.id), 200);
    for (const body of [{ role: "editor" }, { active: false }]) assert.equal(await change(body, first.id), 409);
    assert.equal((await usersApi.DELETE(request("/api/users/x", { method: "DELETE", ...headers }), at(first.id))).status, 409);
    assert.equal(await change({ name: "Still here" }, first.id), 200);
    assert.equal((await authenticate(new Headers(headers))).role, "admin", "a refused change signs nobody out");
    assert.equal(await change({ active: true }, second.id), 200);
    const results = await Promise.allSettled([updateUser(db, first.id, { role: "viewer" }), updateUser(db, second.id, { role: "viewer" })]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  });

  it("needs accounts to be switched on", async () => {
    configure({});
    await assert.rejects(createUser(db, { email: "a@example.com", name: "A", password: "long enough" }), { status: 409 });
  });
});

describe("API tokens", () => {
  beforeEach(() => configure({ BASIC_AUTH_PASSWORD: "pw" }));
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const list = (token: string) => applicationsApi.GET(request("/api/applications", bearer(token)));
  const create = (token: string, name: string) => applicationsApi.POST(request("/api/applications", { method: "POST", body: { name, businessDomain: "X" }, ...bearer(token) }));

  it("shows a token once and stores only its hash", async () => {
    const admin = { authorization: basic("admin", "pw") };
    const res = await tokensApi.POST(request("/api/tokens", { method: "POST", body: { name: "CMDB", role: "editor", expiresOn: "2999-12-31" }, ...admin }));
    const { token, id, prefix, expiresAt, createdBy } = await res.json();
    assert.match(token, /^hea_[\w-]{43}$/);
    assert.deepEqual([token.startsWith(prefix), prefix.length, expiresAt, createdBy], [true, 10, "3000-01-01T00:00:00.000Z", "admin"]);
    assert.ok(!JSON.stringify(await db.select().from(apiTokens)).includes(token));
    const listed = await (await tokensApi.GET(request("/api/tokens", admin))).text();
    assert.ok(listed.includes(prefix) && !listed.includes(token) && !listed.includes("tokenHash"));

    assert.equal((await create(token, "By token")).status, 201);
    assert.deepEqual(await authenticate(new Headers(bearer(token))), { id, name: "CMDB", role: "editor", source: "api" });
    assert.equal((await tokensApi.DELETE(request("/api/tokens/x", { method: "DELETE", ...admin }), at(id))).status, 204);
    assert.equal((await list(token)).status, 401);
    assert.equal((await tokensApi.DELETE(request("/api/tokens/x", { method: "DELETE", ...admin }), at(id))).status, 404);
    for (const body of [{}, { name: "x", role: "root" }, { name: "x", expiresOn: "2020-01-01" }, { name: "x", expiresOn: "2030-02-30" }]) {
      assert.equal((await tokensApi.POST(request("/api/tokens", { method: "POST", body, ...admin }))).status, 422, JSON.stringify(body));
    }
  });

  it("limits a token to its role, also on an open instance", async () => {
    const { token } = await createToken(db, { name: "Reader" }, root);
    for (const variables of [{ BASIC_AUTH_PASSWORD: "pw" }, ADMIN, {}]) {
      configure(variables as Record<string, string>);
      assert.equal((await list(token)).status, 200);
      assert.equal((await create(token, "No")).status, 403);
      assert.equal((await list("hea_unknown")).status, 401);
    }
  });

  it("ends a token at its date and records the last use once a minute", async () => {
    const { token, id } = await createToken(db, { name: "Short" }, root);
    const lastUse = async () => (await db.select().from(apiTokens).where(eq(apiTokens.id, id)))[0].lastUsedAt?.getTime();
    assert.equal(await lastUse(), undefined);
    await list(token);
    const first = await lastUse();
    assert.ok(Date.now() - first! < 5000);
    await list(token);
    assert.equal(await lastUse(), first);
    await db.update(apiTokens).set({ lastUsedAt: new Date(Date.now() - 61_000) }).where(eq(apiTokens.id, id));
    await list(token);
    assert.ok(Date.now() - (await lastUse())! < 5000);
    await db.update(apiTokens).set({ expiresAt: new Date() }).where(eq(apiTokens.id, id));
    assert.equal((await list(token)).status, 401);
  });

  it("works for MCP with the tools of its role", async () => {
    const tools = async (token: string) => {
      const res = await handleMcpRequest(
        new Request(`${APP}/api/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...bearer(token) },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        }),
      );
      return [res.status, (await res.text()).includes("create_application")];
    };
    for (const [role, writes] of [["viewer", false], ["editor", true], ["admin", true]] as const) assert.deepEqual(await tools((await createToken(db, { name: role, role }, root)).token), [200, writes], role);
    assert.deepEqual(await tools("hea_unknown"), [401, false]);
  });
});

describe("every way in", () => {
  type Handler = (req: NextRequest, ctx: unknown) => Promise<Response>;
  const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
  /** Handlers that answer everybody: they show no data, or are how people sign in, or check by themselves. */
  const PUBLIC = ["health", "auth/login", "auth/logout", "auth/oidc", "auth/oidc/callback"];
  const params = Promise.resolve({ id: "00000000-0000-4000-8000-000000000000", resource: "applications" });
  const filesIn = (folder: string, name: string) => (readdirSync(folder, { recursive: true }) as string[]).filter((file) => file.split("/").at(-1) === name);
  const routes = filesIn("src/app/api", "route.ts").map((file) => file.replace(/\/route\.ts$/, ""));
  const call = async (handler: Handler, route: string, method: string, headers: Record<string, string>) =>
    handler(request(`/api/${route}`, { method, ...(["GET", "HEAD"].includes(method) ? {} : { body: {} }), ...headers }), { params });
  const handlersOf = async (route: string) => Object.entries(await import(`../src/app/api/${route}/route.ts`)).filter(([name]) => METHODS.includes(name)) as [string, Handler][];

  beforeEach(() => configure(ADMIN));

  it("asks every route handler for a login", async () => {
    assert.ok(routes.length > 30);
    for (const route of routes.filter((r) => !PUBLIC.includes(r))) {
      for (const [method, handler] of await handlersOf(route)) {
        for (const headers of [{}, { cookie: "horizon_session=forged" }, { authorization: "Bearer hea_forged" }] as Record<string, string>[]) {
          assert.equal((await call(handler, route, method, headers)).status, 401, `${method} /api/${route} with ${JSON.stringify(headers)}`);
        }
      }
    }
  });

  it("asks every page for a login", () => {
    // Pages cannot run outside of Next.js, so this looks for the call that checks the visitor.
    const open = ["login/page.tsx", "settings/page.tsx"];
    const pages = filesIn("src/app", "page.tsx").filter((file) => !open.includes(file));
    assert.ok(pages.length > 12);
    for (const file of pages) assert.match(readFileSync(`src/app/${file}`, "utf8"), /\b(loadModel|pagePrincipal)\(\)/, file);
  });

  it("gives viewers, editors and admins their rights and no more", async () => {
    await db.delete(users);
    const people = { viewer: await browserOf("viewer"), editor: await browserOf("editor"), admin: await browserOf("admin") };
    const allowed = async (route: string, method: string, query = "") => {
      const handler = (await handlersOf(route)).find(([name]) => name === method)![1];
      const roles: string[] = [];
      for (const [role, { headers }] of Object.entries(people)) {
        const res = await call(handler, route + query, method, headers);
        if (res.status === 403) assert.match((await res.json()).error, /This needs the role/);
        else roles.push(role);
      }
      return roles.join(" ");
    };
    for (const { slug } of Object.values(RESOURCES)) {
      for (const route of [slug, `${slug}/[id]`]) assert.equal(await allowed(route, "GET"), "viewer editor admin", route);
      for (const [route, method] of [[slug, "POST"], [`${slug}/[id]`, "PATCH"], [`${slug}/[id]`, "PUT"], [`${slug}/[id]`, "DELETE"]]) assert.equal(await allowed(route, method), "editor admin", `${method} ${route}`);
    }
    for (const route of ["dashboard", "export", "export/[resource]", "impact", "search", "audit", "views", "jobs/eol-digest", "openapi.json", "initiatives/[id]/complete"]) assert.equal(await allowed(route, "GET"), "viewer editor admin", route);
    for (const [route, method] of [["import", "POST"], ["audit/[id]/restore", "POST"], ["views", "POST"], ["views/[id]", "DELETE"], ["jobs/eol-digest", "POST"], ["technologies/eol-lookup", "PATCH"], ["initiatives/[id]/complete", "POST"], ["flows/[id]/order", "POST"], ["data-objects/[id]/flow", "POST"]]) {
      assert.equal(await allowed(route, method), "editor admin", `${method} ${route}`);
    }
    for (const [route, method] of [["webhooks", "GET"], ["webhooks", "POST"], ["webhooks/[id]", "PATCH"], ["webhooks/[id]", "DELETE"], ["webhooks/[id]/deliveries", "GET"], ["webhooks/[id]/secret", "POST"], ["webhooks/[id]/test", "POST"]]) {
      assert.equal(await allowed(route, method), "admin", `${method} ${route}`);
    }
    for (const [route, method, query] of [["users", "GET"], ["users", "POST"], ["users/[id]", "PATCH"], ["users/[id]", "DELETE"], ["tokens", "GET"], ["tokens", "POST"], ["tokens/[id]", "DELETE"], ["demo-data", "POST", "?empty=1"]]) {
      assert.equal(await allowed(route, method, query), "admin", `${method} ${route}`);
    }
    const { POST: importAll } = (await import("../src/app/api/import/route")) as { POST: (req: NextRequest) => Promise<Response> };
    const replace = (headers: Record<string, string>) => importAll(request("/api/import?mode=replace&dryRun=true", { method: "POST", body: { applications: [{ name: "New", businessDomain: "X" }] }, ...headers }));
    assert.deepEqual([(await replace(people.editor.headers)).status, (await replace(people.admin.headers)).status], [403, 200]);
  });
});
