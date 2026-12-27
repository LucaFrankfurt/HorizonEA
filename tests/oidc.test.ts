import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { Client, StreamableHTTPClientTransport, type OAuthClientProvider, type StoredOAuthTokens } from "@modelcontextprotocol/client";
import { desc, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { CLIENT, startIdentityProvider } from "./identity-provider";

process.env.PGLITE_DATA_DIR = "memory://";
process.env.SEED_DEMO_DATA = "false";
const VARIABLES = ["DATABASE_URL", "BASIC_AUTH_USER", "BASIC_AUTH_PASSWORD", "ADMIN_EMAIL", "ADMIN_PASSWORD", "APP_URL", "MCP_TOKEN", "MCP_READ_TOKEN", "MCP_ENABLED", "MCP_OAUTH_AUDIENCE", "MCP_OAUTH_SCOPES", "OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_ALLOWED_DOMAINS", "OIDC_SCOPES", "OIDC_DEFAULT_ROLE", "OIDC_TRUST_EMAIL", "OIDC_ROLE_CLAIM", "OIDC_ADMIN_VALUES", "OIDC_EDITOR_VALUES", "OIDC_VIEWER_VALUES"];
const reset = () => VARIABLES.forEach((name) => delete process.env[name]);
reset();

const { getDb } = await import("../src/lib/db/client");
const { users, auditLog } = await import("../src/lib/db/schema");
const { GET: start } = await import("../src/app/api/auth/oidc/route");
const { GET: callback } = await import("../src/app/api/auth/oidc/callback/route");
const { GET: listApplications } = await import("../src/app/api/applications/route");
const { GET: metadata, OPTIONS: preflight } = await import("../src/app/.well-known/oauth-protected-resource/api/mcp/route");
const { createUser, updateUser } = await import("../src/lib/auth/users");
const { ensureFirstAdmin, signInWithPassword } = await import("../src/lib/auth/accounts");
const { verifyPassword } = await import("../src/lib/auth/passwords");
const { handleMcpRequest } = await import("../src/lib/mcp/http");
const { authenticate } = await import("../src/lib/auth/request");

const APP = "http://localhost:3000";
let provider: Awaited<ReturnType<typeof startIdentityProvider>>;
let db: Awaited<ReturnType<typeof getDb>>;
const person = { sub: "ada", name: "Ada Lovelace", email: "ada@example.com", email_verified: true };

before(async () => {
  provider = await startIdentityProvider();
  db = await getDb();
});
after(async () => {
  await provider.close();
  await (await globalThis.__horizonDb)?.close();
});
beforeEach(async () => {
  reset();
  Object.assign(process.env, { OIDC_ISSUER: provider.issuer, OIDC_CLIENT_ID: CLIENT.id, OIDC_CLIENT_SECRET: CLIENT.secret });
  Object.assign(provider, { person, idToken: {}, foreignKey: false, refusal: "", userinfoOnly: [] });
  await db.delete(users);
});

const cookiesOf = (res: Response) => new Map(res.headers.getSetCookie().map((line) => [line.slice(0, line.indexOf("=")), line]));
const valueOf = (line = "") => line.slice(line.indexOf("=") + 1, line.indexOf(";"));

/** Goes through the sign-in like a browser. `intercept` may change the way back. */
async function signIn({ next = "/", headers = {}, intercept }: { next?: string; headers?: Record<string, string>; intercept?: (url: URL, cookie: string) => string | void } = {}) {
  const begin = await start(new NextRequest(`${APP}/api/auth/oidc?next=${encodeURIComponent(next)}`, { headers }));
  assert.equal(begin.status, 303);
  const flow = cookiesOf(begin).get("horizon_sign_in")!;
  if (!flow) return { location: begin.headers.get("location")!, session: "", flow, authorize: null };
  const authorize = new URL(begin.headers.get("location")!);
  const back = new URL((await fetch(authorize, { redirect: "manual" })).headers.get("location")!);
  const cookie = intercept?.(back, valueOf(flow)) ?? valueOf(flow);
  const done = await callback(new NextRequest(new URL(back.pathname + back.search, APP), { headers: { ...headers, cookie: `horizon_sign_in=${cookie}` } }));
  const cookies = cookiesOf(done);
  assert.match(cookies.get("horizon_sign_in")!, /Max-Age=0/, "the flow is used once");
  return { location: done.headers.get("location")!, session: cookies.get("horizon_session") ?? "", flow, authorize };
}
const errorOf = ({ location, session }: { location: string; session: string }) => {
  assert.equal(session, "", "no session");
  return new URL(location, APP).searchParams.get("error");
};
const account = async (email = person.email) => (await db.select().from(users).where(eq(users.email, email)))[0];

describe("single sign-on", () => {
  it("signs in with PKCE, state and nonce, creates a viewer and returns to the page", async () => {
    const { location, session, flow, authorize } = await signIn({ next: "/applications?q=sap" });
    assert.equal(location, "/applications?q=sap");
    for (const name of ["state", "nonce", "code_challenge"]) assert.ok(authorize!.searchParams.get(name)!.length >= 43, name);
    assert.deepEqual(["code_challenge_method", "scope", "redirect_uri"].map((name) => authorize!.searchParams.get(name)), ["S256", "openid profile email", `${APP}/api/auth/oidc/callback`]);
    assert.equal(authorize!.searchParams.get("prompt"), null, "somebody who is signed in at the provider passes without a question");
    for (const line of [flow, session]) assert.match(line, /HttpOnly; SameSite=lax/i);
    assert.doesNotMatch(session, /Secure/i, "plain HTTP");
    const user = await account();
    assert.deepEqual([user.name, user.role, user.oidcIssuer, user.oidcSubject, user.passwordHash], ["Ada Lovelace", "viewer", provider.issuer, "ada", null]);

    const cookie = `horizon_session=${valueOf(session)}`;
    assert.deepEqual(await authenticate(new Headers({ cookie, "sec-fetch-site": "same-origin" })), { id: user.id, name: "Ada Lovelace", role: "viewer", source: "ui" });
    assert.equal((await listApplications(new NextRequest(`${APP}/api/applications`, { headers: { cookie } }))).status, 200);
  });

  it("uses the public address behind a proxy and marks the cookies as secure", async () => {
    const forwarded = await signIn({ headers: { "x-forwarded-proto": "https", "x-forwarded-host": "ea.example.com" } });
    assert.equal(forwarded.authorize!.searchParams.get("redirect_uri"), "https://ea.example.com/api/auth/oidc/callback");
    assert.match(forwarded.session, /Secure/);
    assert.match(forwarded.flow, /Secure/);
    process.env.APP_URL = "https://architecture.example.com/";
    const configured = await signIn({ headers: { "x-forwarded-host": "evil.example" } });
    assert.equal(configured.authorize!.searchParams.get("redirect_uri"), "https://architecture.example.com/api/auth/oidc/callback");
  });

  it("refuses a wrong issuer, audience, signature, nonce or state, and an expired token", async () => {
    const log = console.error;
    console.error = () => {};
    try {
      for (const idToken of [{ iss: "https://evil.example" }, { aud: "another-app" }, { nonce: "other" }, { nonce: undefined }, { exp: Math.floor(Date.now() / 1000) - 600 }]) {
        provider.idToken = idToken;
        assert.equal(errorOf(await signIn()), "failed", JSON.stringify(idToken));
      }
      provider.idToken = {};
      provider.foreignKey = true;
      assert.equal(errorOf(await signIn()), "failed", "signature");
      provider.foreignKey = false;
      assert.equal(errorOf(await signIn({ intercept: (url) => url.searchParams.set("state", "forged") })), "expired");
      assert.equal(errorOf(await signIn({ intercept: () => "" })), "expired", "without the cookie of this browser");
      assert.equal(errorOf(await signIn({ intercept: () => Buffer.from("[]").toString("base64url") })), "expired");
      assert.equal(errorOf(await signIn({ intercept: (url) => url.searchParams.set("code", "stolen") })), "failed");
      assert.equal(errorOf(await signIn({ intercept: (_, cookie) => Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(cookie, "base64url").toString()), verifier: "x".repeat(43) })).toString("base64url") })), "failed", "PKCE");
      provider.refusal = "access_denied";
      assert.equal(errorOf(await signIn()), "cancelled");
    } finally {
      console.error = log;
    }
    assert.equal((await db.select().from(users)).length, 0);
  });

  it("says when the provider does not answer, and recovers", async () => {
    const log = console.error;
    console.error = () => {};
    process.env.OIDC_ISSUER = "http://localhost:39999";
    assert.equal(errorOf(await signIn()), "unavailable");
    console.error = log;
    process.env.OIDC_ISSUER = provider.issuer;
    assert.equal((await signIn()).location, "/");
  });

  it("never leaves the app after signing in", async () => {
    for (const next of ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/.//evil.example", "/login?next=/x", "javascript:alert(1)", ""]) {
      assert.equal((await signIn({ next })).location, "/", next);
    }
  });

  it("recognises people by issuer and subject, not by address or name", async () => {
    await signIn();
    const { id } = await account();
    provider.person = { ...person, email: "new@example.com", name: "Ada King" };
    await signIn();
    const [user, ...others] = await db.select().from(users);
    assert.deepEqual([user.id, user.name, others.length], [id, "Ada King", 0]);
    provider.person = { ...person, sub: "somebody-else" };
    assert.equal(errorOf(await signIn()), "email_taken", "an address that belongs to another identity");
  });

  it("links a prepared account only when the provider has verified the address", async () => {
    await createUser(db, { email: "Ada@Example.com", name: "Ada", role: "editor", password: "long enough" });
    for (const email_verified of [false, undefined, "false"]) {
      provider.person = { ...person, email_verified };
      assert.equal(errorOf(await signIn()), "email_taken", String(email_verified));
    }
    provider.person = person;
    assert.equal((await signIn()).location, "/");
    const [user, ...others] = await db.select().from(users);
    assert.deepEqual([user.role, user.oidcSubject, others.length], ["editor", "ada", 0]);
  });

  it("links by address without a confirmation only when the instance says so", async () => {
    await createUser(db, { email: person.email, name: "Ada", role: "editor", password: "long enough" });
    provider.person = { ...person, email_verified: undefined };
    process.env.OIDC_TRUST_EMAIL = "true";
    await signIn();
    assert.equal((await account()).role, "editor");
  });

  it("knows no other form of an address", async () => {
    await createUser(db, { email: "ada@gmail.com", name: "Ada", role: "admin" });
    provider.person = { ...person, email: "ada@googlemail.com" };
    await signIn();
    assert.deepEqual([(await account("ada@googlemail.com")).role, (await account("ada@gmail.com")).oidcSubject], ["viewer", null]);
  });

  it("lets the first admin in with a password added later, when single sign-on does not work out", async () => {
    process.env.ADMIN_EMAIL = person.email;
    provider.person = { ...person, email_verified: undefined };
    assert.equal(errorOf(await signIn()), "email_taken");
    process.env.ADMIN_PASSWORD = "added afterwards";
    await ensureFirstAdmin(db);
    const [admin] = await db.select().from(users);
    assert.deepEqual([admin.role, await verifyPassword("added afterwards", admin.passwordHash)], ["admin", true]);
    // From then on the variables have no effect again.
    process.env.ADMIN_PASSWORD = "changed once more";
    await ensureFirstAdmin(db);
    assert.equal(await verifyPassword("added afterwards", (await db.select().from(users))[0].passwordHash), true);
  });

  it("creates an account for an unverified address nobody has, and refuses one without an address", async () => {
    provider.person = { ...person, email_verified: false };
    await signIn();
    assert.equal((await account()).role, "viewer");
    provider.person = { sub: "nobody" };
    assert.equal(errorOf(await signIn()), "email_missing");
  });

  it("makes the address in ADMIN_EMAIL the first admin", async () => {
    process.env.ADMIN_EMAIL = person.email;
    provider.person = { ...person, email_verified: false };
    assert.equal(errorOf(await signIn()), "email_taken", "anybody could claim it");
    provider.person = person;
    await signIn();
    assert.equal((await account()).role, "admin");
  });

  it("takes the role from the configured claim at every sign-in", async () => {
    Object.assign(process.env, { OIDC_ROLE_CLAIM: "realm_access.roles", OIDC_ADMIN_VALUES: "ea-admins", OIDC_EDITOR_VALUES: "ea-editors, architects", OIDC_DEFAULT_ROLE: "viewer" });
    const roleFor = async (claims: object) => {
      provider.person = { ...person, ...claims };
      await signIn();
      return (await account()).role;
    };
    assert.equal(await roleFor({ realm_access: { roles: ["architects", "other"] } }), "editor");
    assert.equal(await roleFor({ realm_access: { roles: ["architects", "ea-admins"] } }), "admin");
    assert.equal(await roleFor({ realm_access: { roles: ["other"] } }), "viewer", "a role that was withdrawn does not stay");
    assert.equal(await roleFor({ realm_access: { roles: "ea-admins" } }), "admin");
    assert.equal(await roleFor({}), "viewer", "nor does it when the claim is gone");
    process.env.OIDC_ROLE_CLAIM = "https://example.com/role";
    provider.userinfoOnly = ["email", "https://example.com/role"];
    assert.equal(await roleFor({ "https://example.com/role": "ea-admins" }), "admin", "a claim that only the userinfo endpoint answers");
    delete process.env.OIDC_ROLE_CLAIM;
    assert.equal(await roleFor({}), "admin", "without a claim the role in HorizonEA counts");
  });

  it("keeps deactivated people out", async () => {
    await signIn();
    await updateUser(db, (await account()).id, { active: false });
    assert.equal(errorOf(await signIn()), "inactive");
  });
});

describe("Google", () => {
  const GOOGLE = "https://accounts.google.com";
  const BY_NAME = { GOOGLE_CLIENT_ID: CLIENT.id, GOOGLE_CLIENT_SECRET: CLIENT.secret };
  const BY_ADDRESS = { OIDC_ISSUER: GOOGLE, OIDC_CLIENT_ID: CLIENT.id, OIDC_CLIENT_SECRET: CLIENT.secret };
  const gmail = { ...person, email: "ada@gmail.com" };
  const configure = (variables: Record<string, string>) => {
    reset();
    Object.assign(process.env, variables);
  };

  // The local provider stands in at Google's address, so the settings and the rules are those of a real instance.
  const realFetch = globalThis.fetch;
  let localAddress = "";
  before(() => {
    localAddress = provider.issuer;
    provider.issuer = GOOGLE;
    globalThis.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      assert.equal(url.origin, GOOGLE, "no other address is asked");
      return realFetch(localAddress + url.pathname + url.search, init);
    };
  });
  after(() => {
    provider.issuer = localAddress;
    globalThis.fetch = realFetch;
  });
  beforeEach(() => configure(BY_NAME));

  for (const [name, variables] of Object.entries({ GOOGLE_CLIENT_ID: BY_NAME, "Google as OIDC_ISSUER": BY_ADDRESS })) {
    it(`lets in only prepared people, set up with ${name}`, async () => {
      configure({ ...variables, OIDC_TRUST_EMAIL: "true", OIDC_DEFAULT_ROLE: "editor" });
      for (const who of [gmail, { ...person, hd: "example.com" }, { ...person, email_verified: false }]) {
        provider.person = who;
        assert.equal(errorOf(await signIn()), "not_invited", JSON.stringify(who));
      }
      assert.equal((await db.select().from(users)).length, 0);

      await createUser(db, { email: "Ada@Gmail.com", name: "Ada", role: "viewer" });
      provider.person = gmail;
      const { location, authorize } = await signIn({ next: "/applications" });
      assert.equal(location, "/applications");
      assert.deepEqual([authorize!.origin, authorize!.searchParams.get("prompt")], [GOOGLE, "select_account"]);
      const [user, ...others] = await db.select().from(users);
      assert.deepEqual([user.oidcIssuer, user.oidcSubject, user.role, others.length], [GOOGLE, "ada", "viewer", 0]);
    });
  }

  it("creates accounts for the allowed Workspace domains, never by the text of the address", async () => {
    configure({ ...BY_NAME, GOOGLE_ALLOWED_DOMAINS: "Example.com, example.org", OIDC_DEFAULT_ROLE: "editor" });
    for (const claims of [{}, { hd: "other.example" }, { hd: "sub.example.com" }, { hd: "" }, { hd: ["example.com"] }, { hd: "example.com,example.org" }]) {
      provider.person = { ...person, ...claims };
      assert.equal(errorOf(await signIn()), "not_invited", JSON.stringify(claims));
    }
    assert.equal((await db.select().from(users)).length, 0);
    provider.person = { ...person, email: "ada@brand.example", hd: "example.com" };
    await signIn();
    provider.person = { ...person, sub: "bo", email: "bo@example.org", hd: "Example.org" };
    await signIn();
    assert.deepEqual([(await account("ada@brand.example")).role, (await account("bo@example.org")).role], ["editor", "editor"]);
  });

  it("keeps everybody who has an account, until an admin deactivates it", async () => {
    configure({ ...BY_NAME, GOOGLE_ALLOWED_DOMAINS: "example.com" });
    provider.person = { ...person, hd: "example.com" };
    await signIn();
    process.env.GOOGLE_ALLOWED_DOMAINS = "example.org";
    assert.equal((await signIn()).location, "/");
    delete process.env.GOOGLE_ALLOWED_DOMAINS;
    provider.person = { ...person, hd: undefined, email: "ada@elsewhere.example", email_verified: false };
    assert.equal((await signIn()).location, "/", "the id at Google counts, not the address");
    await updateUser(db, (await account()).id, { active: false });
    assert.equal(errorOf(await signIn()), "inactive");
  });

  it("links a prepared account only by an address that belongs to Google", async () => {
    process.env.OIDC_TRUST_EMAIL = "true";
    await createUser(db, { email: person.email, name: "Ada", role: "admin" });
    await createUser(db, { email: gmail.email, name: "Ada", role: "admin" });
    const refused = [
      person, // confirmed once, but Google does not run example.com
      { ...person, hd: "" },
      { ...person, hd: true },
      { ...person, hd: "example.com", email_verified: false },
      { ...person, hd: "example.com", email_verified: undefined },
      { ...gmail, email_verified: false },
      { ...gmail, email: "ADA@googlemail.com", email_verified: undefined },
    ];
    for (const who of refused) {
      provider.person = who;
      assert.equal(errorOf(await signIn()), "email_taken", JSON.stringify(who));
    }
    process.env.GOOGLE_ALLOWED_DOMAINS = "example.com";
    provider.person = { ...person, hd: "example.com", email_verified: false };
    assert.equal(errorOf(await signIn()), "email_taken", "an allowed domain takes over nothing");
    assert.ok((await db.select().from(users)).every((user) => user.oidcSubject === null));

    provider.person = { ...person, hd: "example.com" };
    await signIn();
    provider.person = { ...gmail, sub: "ada-private" };
    await signIn();
    assert.deepEqual([(await account()).oidcSubject, (await account(gmail.email)).oidcSubject], ["ada", "ada-private"]);
  });

  it("finds an account by both forms of a Gmail address", async () => {
    for (const [prepared, reported] of [["ada@googlemail.com", "ada@gmail.com"], ["Ada@Gmail.com", "ada@googlemail.com"], ["ada@googlemail.com", "Ada@GMAIL.com"]]) {
      await db.delete(users);
      await createUser(db, { email: prepared, name: "Ada", role: "editor" });
      provider.person = { ...person, email: reported };
      assert.equal((await signIn()).location, "/", `${prepared} for ${reported}`);
      const [user, ...others] = await db.select().from(users);
      assert.deepEqual([user.email, user.role, user.oidcSubject, others.length], [prepared, "editor", "ada", 0]);
    }
    await db.delete(users);
    for (const email of ["a.da@gmail.com", "ada@gmail.com.example", "ada@example.com"]) await createUser(db, { email, name: "Other", role: "admin" });
    provider.person = { ...person, email: "ada@googlemail.com" };
    assert.equal(errorOf(await signIn()), "not_invited", "nothing else is the same address");
  });

  it("prefers the exact form when both exist", async () => {
    for (const exact of ["ada@googlemail.com", "ada@gmail.com"]) {
      await db.delete(users);
      for (const email of ["ada@gmail.com", "ada@googlemail.com"]) await createUser(db, { email, name: "Ada", role: "editor" });
      provider.person = { ...person, email: exact };
      await signIn();
      assert.deepEqual((await db.select().from(users)).filter((user) => user.oidcSubject).map((user) => user.email), [exact]);
    }
  });

  it("makes the address in ADMIN_EMAIL the first admin", async () => {
    process.env.ADMIN_EMAIL = "ada@googlemail.com";
    provider.person = { ...gmail, sub: "eve", email: "eve@gmail.com" };
    assert.equal(errorOf(await signIn()), "not_invited", "coming first is not enough");
    provider.person = gmail;
    await signIn();
    assert.equal((await account("ada@googlemail.com")).role, "admin");
  });

  it("lets a wrong ADMIN_EMAIL be corrected until somebody has signed in", async () => {
    const owner = { ...gmail, sub: "owner", email: "aad@gmail.com" };
    const addresses = async () => (await db.select().from(users)).map((user) => user.email);
    process.env.ADMIN_EMAIL = owner.email; // meant for ada@gmail.com
    provider.person = gmail;
    assert.equal(errorOf(await signIn()), "not_invited");
    assert.deepEqual(await addresses(), [owner.email], "the wrong address is prepared");
    process.env.ADMIN_EMAIL = "Ada@gmail.com";
    provider.person = owner;
    assert.equal(errorOf(await signIn()), "not_invited", "the wrong address invites nobody any more");
    provider.person = gmail;
    await signIn();
    const [admin, ...others] = await db.select().from(users);
    assert.deepEqual([admin.email, admin.role, admin.oidcSubject, others.length], ["Ada@gmail.com", "admin", "ada", 0]);
    process.env.ADMIN_EMAIL = owner.email;
    provider.person = owner;
    assert.equal(errorOf(await signIn()), "not_invited", "from then on the variable has no effect");
    assert.deepEqual(await addresses(), ["Ada@gmail.com"]);
  });

  it("combines a corrected ADMIN_EMAIL with a password added at the same time", async () => {
    process.env.ADMIN_EMAIL = "ada@company.example"; // an address Google does not confirm
    provider.person = { ...person, email: "ada@company.example" };
    assert.equal(errorOf(await signIn()), "email_taken");
    Object.assign(process.env, { ADMIN_EMAIL: gmail.email, ADMIN_PASSWORD: "added afterwards" });
    await ensureFirstAdmin(db);
    const [admin, ...others] = await db.select().from(users);
    assert.deepEqual([admin.email, others.length, await verifyPassword("added afterwards", admin.passwordHash)], [gmail.email, 0, true]);
  });

  it("lets a wrong ADMIN_EMAIL be corrected although ADMIN_PASSWORD was added first", async () => {
    Object.assign(process.env, { ADMIN_EMAIL: "aad@gmail.com", ADMIN_PASSWORD: "added first" });
    await assert.rejects(signInWithPassword(db, gmail.email, "added first", "192.0.2.1"), /wrong/, "the typo is still there");
    Object.assign(process.env, { ADMIN_EMAIL: gmail.email, ADMIN_PASSWORD: "changed as well" });
    assert.equal((await signInWithPassword(db, gmail.email, "changed as well", "192.0.2.1")).role, "admin");
    process.env.ADMIN_EMAIL = "aad@gmail.com";
    await ensureFirstAdmin(db);
    assert.deepEqual((await db.select().from(users)).map((user) => user.email), [gmail.email], "from then on the variables have no effect");
  });

  it("changes no account that an admin has added", async () => {
    process.env.ADMIN_EMAIL = gmail.email;
    await createUser(db, { email: "bob@example.com", name: "Bob", role: "admin" });
    await ensureFirstAdmin(db);
    await createUser(db, { email: "eve@example.com", name: "Admin", role: "admin" });
    await ensureFirstAdmin(db);
    assert.deepEqual((await db.select().from(users)).map((user) => user.email).sort(), ["bob@example.com", "eve@example.com"]);
  });
});

describe("OAuth for MCP clients", () => {
  const ENDPOINT = `${APP}/api/mcp`;
  const post = (token: string | undefined, headers: Record<string, string> = {}, url = ENDPOINT) =>
    handleMcpRequest(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
  const message = async (res: Response) => (await res.json()).error.message as string;
  const connect = async (token: string) => {
    const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
    await client.connect(new StreamableHTTPClientTransport(new URL(ENDPOINT), { fetch: (url, init) => handleMcpRequest(new Request(url, init)), requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return client;
  };

  it("points clients to the identity provider", async () => {
    const res = await post(undefined);
    assert.equal(res.status, 401);
    const challenge = res.headers.get("www-authenticate")!;
    const url = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
    assert.equal(url, `${APP}/.well-known/oauth-protected-resource/api/mcp`);
    assert.match(challenge, /scope="openid profile email"/);
    assert.equal(res.headers.get("access-control-expose-headers"), "WWW-Authenticate");

    const document = await metadata(new Request(url!));
    assert.equal(document.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await document.json(), { resource: ENDPOINT, authorization_servers: [provider.issuer], scopes_supported: ["openid", "profile", "email"], resource_name: "HorizonEA" });
    assert.equal((await preflight(new Request(url!, { method: "OPTIONS" }))).status, 204);

    const forwarded = await post(undefined, { "x-forwarded-proto": "https", "x-forwarded-host": "ea.example.com" });
    assert.match(forwarded.headers.get("www-authenticate")!, /resource_metadata="https:\/\/ea\.example\.com\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
    process.env.APP_URL = "https://ea.example.com";
    assert.equal((await (await metadata(new Request(url!))).json()).resource, "https://ea.example.com/api/mcp");
  });

  it("lets a client sign in by itself, from the address of the endpoint alone", async () => {
    process.env.OIDC_DEFAULT_ROLE = "editor";
    const app = async (url: string | URL, init?: RequestInit) => {
      const request = new Request(url, init);
      if (new URL(url).origin !== APP) return fetch(request);
      const { pathname } = new URL(url);
      return pathname === "/api/mcp" ? handleMcpRequest(request) : pathname.endsWith("/oauth-protected-resource/api/mcp") ? metadata(request) : new Response(null, { status: 404 });
    };
    const saved: { verifier: string; tokens?: StoredOAuthTokens; signInUrl?: URL } = { verifier: "" };
    const authProvider: OAuthClientProvider = {
      redirectUrl: "https://claude.ai/callback",
      clientMetadata: { redirect_uris: ["https://claude.ai/callback"] },
      clientInformation: () => ({ client_id: "mcp-client" }),
      tokens: () => saved.tokens,
      saveTokens: (value) => void (saved.tokens = value),
      redirectToAuthorization: (url) => void (saved.signInUrl = url),
      saveCodeVerifier: (value) => void (saved.verifier = value),
      codeVerifier: () => saved.verifier,
      state: () => "state",
    };
    const open = async () => {
      const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
      const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), { fetch: app, authProvider });
      return { client, transport, error: await client.connect(transport).then(() => null, (error: Error) => error) };
    };
    const { transport, error } = await open();
    const { signInUrl } = saved;
    assert.ok(error && signInUrl, "the client sends the person to the provider");
    assert.deepEqual([signInUrl.origin, signInUrl.searchParams.get("resource"), signInUrl.searchParams.get("scope")], [provider.issuer, ENDPOINT, "openid profile email"]);
    const back = new URL((await fetch(signInUrl, { redirect: "manual" })).headers.get("location")!);
    await transport.finishAuth(back.searchParams);

    const { client, error: none } = await open();
    assert.equal(none, null);
    assert.ok((await client.listTools()).tools.some((tool) => tool.name === "create_application"));
    assert.equal((await account()).name, "Ada Lovelace");
    await client.close();
  });

  it("publishes nothing without single sign-on or without the endpoint", async () => {
    const url = `${APP}/.well-known/oauth-protected-resource/api/mcp`;
    process.env.MCP_ENABLED = "false";
    assert.equal((await metadata(new Request(url))).status, 404);
    delete process.env.MCP_ENABLED;
    for (const name of ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"]) delete process.env[name];
    process.env.MCP_TOKEN = "rw";
    assert.equal((await metadata(new Request(url))).status, 404);
    assert.equal((await post(undefined)).headers.get("www-authenticate"), 'Bearer realm="HorizonEA MCP"');
  });

  it("knows the same account as the browser and writes its name into the history", async () => {
    await signIn();
    const user = await account();
    const reader = await connect(await provider.accessToken({ email: undefined, name: undefined }));
    assert.ok((await reader.listTools()).tools.every((tool) => !tool.name.startsWith("create_")), "a viewer has no write tools");
    await reader.close();

    await updateUser(db, user.id, { role: "editor" });
    const writer = await connect(await provider.accessToken());
    assert.ok((await writer.listTools()).tools.some((tool) => tool.name === "create_application"));
    await writer.callTool({ name: "create_application", arguments: { name: "Via OAuth", businessDomain: "Finance" } });
    await writer.close();
    const [entry] = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    assert.deepEqual([entry.recordName, entry.actorId, entry.actorName, entry.source], ["Via OAuth", user.id, "Ada Lovelace", "mcp"]);

    await updateUser(db, user.id, { active: false });
    const refused = await post(await provider.accessToken());
    assert.deepEqual([refused.status, refused.headers.get("www-authenticate")], [403, null], "signing in again would not help");
  });

  it("creates the account on the first connection, with the rules of the browser", async () => {
    assert.equal((await post(await provider.accessToken({ sub: "x", email: undefined }))).status, 403);
    await createUser(db, { email: person.email, name: "Ada", role: "admin" });
    assert.equal((await post(await provider.accessToken({ email_verified: false }))).status, 403);
    assert.equal((await post(await provider.accessToken())).status, 200);
    const user = await account();
    assert.deepEqual([user.role, user.oidcSubject], ["admin", "ada"]);
  });

  it("takes over a newer role, but never an older one", async () => {
    Object.assign(process.env, { OIDC_ROLE_CLAIM: "groups" });
    provider.person = { ...person, groups: ["admin"] };
    await signIn();
    const now = Math.floor(Date.now() / 1000);
    await post(await provider.accessToken({ groups: [], iat: now - 60 }));
    assert.equal((await account()).role, "admin", "issued before the last sign-in");
    await post(await provider.accessToken({ groups: undefined, iat: now + 5 }));
    assert.equal((await account()).role, "admin", "many access tokens do not carry the claim");
    await post(await provider.accessToken({ groups: ["editor"], iat: now + 10 }));
    assert.equal((await account()).role, "editor");
  });

  it("refuses tokens with a wrong issuer, audience or signature, expired ones and other strings", async () => {
    await signIn();
    const bad: Record<string, string> = {
      issuer: await provider.accessToken({ iss: "https://evil.example" }),
      audience: await provider.accessToken({ aud: "https://other.example/api/mcp" }),
      "no audience": await provider.accessToken({ aud: undefined }),
      "ID token": await provider.accessToken({ aud: CLIENT.id }),
      signature: await provider.accessToken({}, { foreignKey: true }),
      expired: await provider.accessToken({}, { expiresIn: -120 }),
      "no expiry": await provider.accessToken({ exp: undefined }),
      unsigned: `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ ...person, iss: provider.issuer, aud: ENDPOINT, exp: 9e9 })).toString("base64url")}.`,
      opaque: "abc123",
    };
    for (const [name, token] of Object.entries(bad)) {
      const res = await post(token);
      assert.equal(res.status, 401, name);
      assert.match(res.headers.get("www-authenticate")!, /error="invalid_token", resource_metadata=/, name);
    }
  });

  it("does not believe the host header about the audience", async () => {
    await signIn();
    const foreign = await provider.accessToken({ aud: "https://other.example/api/mcp" });
    const log = console.error;
    console.error = () => {};
    const res = await post(foreign, { "x-forwarded-proto": "https", "x-forwarded-host": "other.example" });
    console.error = log;
    assert.equal(res.status, 503);
    assert.match(await message(res), /APP_URL/);
    process.env.APP_URL = "https://ea.example.com";
    assert.equal((await post(foreign, { "x-forwarded-host": "other.example" })).status, 401);
    assert.equal((await post(await provider.accessToken({ aud: ["x", "https://ea.example.com/api/mcp"] }))).status, 200);
    process.env.MCP_OAUTH_AUDIENCE = "api://horizon";
    assert.equal((await post(await provider.accessToken({ aud: "api://horizon" }))).status, 200);
    assert.equal((await post(await provider.accessToken({ aud: "https://ea.example.com/api/mcp" }))).status, 401);
  });

  it("keeps the static tokens and the shared login, and ignores browser sessions", async () => {
    Object.assign(process.env, { MCP_TOKEN: "rw", MCP_READ_TOKEN: "ro", BASIC_AUTH_PASSWORD: "pw" });
    assert.equal((await post("rw")).status, 200);
    assert.equal((await post("ro")).status, 200);
    assert.equal((await post(undefined, { authorization: `Basic ${Buffer.from("admin:pw").toString("base64")}` })).status, 200);
    const { session } = await signIn();
    assert.equal((await post(undefined, { cookie: `horizon_session=${valueOf(session)}` })).status, 401);
  });
});
