import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";

const request = (authorization?: string) =>
  new NextRequest("http://localhost/applications", { headers: authorization ? { authorization } : {} });
const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
const passes = (res: Response) => res.headers.get("x-middleware-next") === "1";

describe("basic auth proxy", () => {
  afterEach(() => {
    delete process.env.BASIC_AUTH_USER;
    delete process.env.BASIC_AUTH_PASSWORD;
  });

  it("is disabled when no password is configured", () => {
    assert.ok(passes(proxy(request())));
  });

  it("challenges requests without valid credentials", () => {
    process.env.BASIC_AUTH_PASSWORD = "s3cret";
    for (const header of [undefined, basic("admin", "wrong"), basic("root", "s3cret"), "Bearer s3cret", "Basic !!!"]) {
      const res = proxy(request(header));
      assert.equal(res.status, 401, `expected 401 for ${header}`);
      assert.match(res.headers.get("www-authenticate") ?? "", /^Basic realm="HorizonEA"/);
    }
  });

  it("accepts the configured user (default admin) and password", () => {
    process.env.BASIC_AUTH_PASSWORD = "pa:ss";
    assert.ok(passes(proxy(request(basic("admin", "pa:ss")))));
    process.env.BASIC_AUTH_USER = "ea-team";
    assert.ok(passes(proxy(request(basic("ea-team", "pa:ss")))));
    assert.equal(proxy(request(basic("admin", "pa:ss"))).status, 401);
  });

  it("lets the MCP endpoint do its own authentication", () => {
    process.env.BASIC_AUTH_PASSWORD = "s3cret";
    assert.ok(passes(proxy(new NextRequest("http://localhost/api/mcp", { method: "POST" }))));
    assert.equal(proxy(new NextRequest("http://localhost/api/mcp/x")).status, 401);
  });
});

describe("writes from other websites", () => {
  const send = (headers: Record<string, string>, method = "POST") => proxy(new NextRequest("http://ea.example.com/api/applications", { method, headers: { host: "ea.example.com", ...headers } }));
  const login = { authorization: basic("admin", "s3cret") };
  afterEach(() => {
    delete process.env.BASIC_AUTH_PASSWORD;
  });

  for (const password of [undefined, "s3cret"]) {
    it(`are refused ${password ? "with a valid login" : "on an open instance"}`, () => {
      if (password) process.env.BASIC_AUTH_PASSWORD = password;
      const foreign: Record<string, string>[] = [
        { origin: "https://evil.example" },
        { origin: "null" },
        { origin: "http://ea.example.com:8080" },
        { "sec-fetch-site": "cross-site" },
        { "sec-fetch-site": "same-site", origin: "https://other.example.com" },
      ];
      for (const headers of foreign) {
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(send({ ...login, ...headers }, method).status, 403, `${method} ${JSON.stringify(headers)}`);
        assert.ok(passes(send({ ...login, ...headers }, "GET")), "reading is not affected");
      }
      const own: Record<string, string>[] = [
        {},
        { origin: "http://ea.example.com" },
        { origin: "https://ea.example.com", "sec-fetch-site": "same-origin" },
        { host: "app:3000", "x-forwarded-host": "ea.example.com", origin: "https://ea.example.com" },
      ];
      for (const headers of own) assert.ok(passes(send({ ...login, ...headers })), JSON.stringify(headers));
    });
  }
});
