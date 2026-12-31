import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { expect, expectAccessible, test } from "./fixtures";

const ADMIN = { email: "admin@example.com", password: "correct horse battery" };
const VIEWER = { email: "vera@example.com", password: "another good one" };

async function signIn(page: Page, { email, password }: typeof ADMIN) {
  await page.getByLabel("E-mail address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("nothing is visible without a login", async ({ page, request }) => {
  for (const path of ["/api/applications", "/api/dashboard", "/api/export", "/api/mcp", "/api/openapi.json", "/api/audit"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(401);
  }
  expect((await request.get("/api/health")).status()).toBe(200);
  await page.goto("/landscape?color=risk");
  await expect(page.getByRole("heading", { name: "Sign in to HorizonEA" })).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sign in with Google" })).toHaveAttribute("href", "/api/auth/oidc?next=%2Flandscape%3Fcolor%3Drisk");
  await expectAccessible(page);

  await signIn(page, { ...ADMIN, password: "wrong password" });
  await expect(page.getByText("E-mail address or password is wrong")).toBeVisible();
  await signIn(page, ADMIN);
  await expect(page, "leads to the page that was asked for").toHaveURL(/\/landscape\?color=risk/);
});

test("an admin adds a viewer, who can read but not change anything", async ({ page, browser }) => {
  await page.goto("/settings/users");
  await signIn(page, ADMIN);
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: false }).first().fill("Vera Viewer");
  await dialog.getByLabel("E-mail address").fill(VIEWER.email);
  await dialog.getByLabel("Role").selectOption("viewer");
  await dialog.getByLabel("Initial password").fill(VIEWER.password);
  await dialog.getByRole("button", { name: "Add user" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(VIEWER.email)).toBeVisible();
  await expectAccessible(page);

  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const viewer = await context.newPage();
  await viewer.goto("/applications");
  await signIn(viewer, VIEWER);
  await expect(viewer.getByRole("heading", { level: 1, name: "Applications" })).toBeVisible();
  await expect(viewer.getByRole("button", { name: "New application" })).toHaveCount(0);
  await viewer.getByRole("button", { name: "Views" }).click();
  await expect(viewer.getByRole("menuitem", { name: /Copy link/ })).toBeVisible();
  await expect(viewer.getByRole("menuitem", { name: /Save this view/ })).toHaveCount(0);
  await viewer.keyboard.press("Escape");
  for (const [path, forbidden] of [
    ["/technologies", /New technology|Look up/],
    ["/transformations", /New initiative/],
    ["/capabilities", /New capability/],
    ["/flows", /New flow/],
    ["/import-export", /Import|Reset|Clear/],
    ["/settings/history", /Restore/],
    ["/settings/connections", /Connect|Read|Edit/],
  ] as [string, RegExp][]) {
    await viewer.goto(path);
    await expect(viewer.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(viewer.locator("main").getByRole("button", { name: forbidden }), path).toHaveCount(0);
  }
  await viewer.goto("/transformations");
  await viewer.getByRole("link", { name: "Legacy CRM Replacement" }).first().click();
  await expect(viewer.getByRole("heading", { level: 1, name: "Legacy CRM Replacement" })).toBeVisible();
  await expect(viewer.locator("main").getByRole("button", { name: /Edit|Delete|Complete|Add/ })).toHaveCount(0);
  await expect(viewer.getByRole("link", { name: "Users" })).toHaveCount(0);
  const denied = await viewer.request.post("/api/applications", { data: { name: "X", businessDomain: "X" } });
  expect(denied.status()).toBe(403);

  // Deactivating somebody counts at once.
  await page.getByRole("button", { name: /Deactivate Vera Viewer/ }).click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: /Deactivate/ });
  if (await confirm.isVisible()) await confirm.click();
  await expect.poll(async () => (await viewer.request.get("/api/applications")).status()).toBe(401);
  await viewer.goto("/applications");
  await expect(viewer.getByRole("heading", { name: "Sign in to HorizonEA" })).toBeVisible();
  await context.close();
});

test("the names of environment variables are for editors", async ({ page, browser }) => {
  // A small Coolify with one application that is set up to call another system.
  const answers: Record<string, unknown> = {
    "/applications": [{ uuid: "a1", name: "e2e-caller", build_pack: "dockerimage", status: "running" }],
    "/applications/a1/envs": [{ key: "E2E_PARTNER_URL", value: "https://api.partner.example", real_value: "https://api.partner.example", is_preview: false }],
  };
  const coolify = http.createServer((req, res) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answers[req.url!.replace("/api/v1", "")] ?? [])));
  await new Promise<void>((resolve) => void coolify.listen(0, "127.0.0.1", resolve));
  try {
    await page.goto("/interfaces");
    await signIn(page, ADMIN);
    await expect(page.getByRole("heading", { level: 1, name: "Data flows" })).toBeVisible();
    const api = async (method: "post" | "put", path: string, data?: object) => {
      const response = await page.request[method](`/api/${path}`, { data, headers: { origin: new URL(page.url()).origin } });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const { id } = await api("post", "connections", { kind: "coolify", name: "E2E Coolify", url: `http://127.0.0.1:${(coolify.address() as AddressInfo).port}`, token: "1|fake", readAddresses: true });
    const { items } = (await api("post", `connections/${id}/read`)) as { items: { id: string; name: string }[] };
    await api("put", `connections/${id}/items`, { decisions: items.map((item) => ({ itemId: item.id, decision: "linked", create: { name: `E2E ${item.name}`, businessDomain: "Test" } })) });
    const { undocumented } = await (await page.request.get(`/api/connections/${id}/flows`)).json();
    const { added } = await api("post", `connections/${id}/flows`, { decisions: [{ flowId: undocumented[0].id, decision: "add" }] });
    await api("post", "users", { name: "Vic Viewer", email: "vic@example.com", role: "viewer", password: VIEWER.password });

    const path = `/interfaces/${added[0].id}`;
    await page.goto(path);
    await expect(page.getByText("set in E2E_PARTNER_URL")).toBeVisible();
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
    const viewer = await context.newPage();
    await viewer.goto(path);
    await signIn(viewer, { ...VIEWER, email: "vic@example.com" });
    await expect(viewer.getByText("Configured").first()).toBeVisible();
    // Neither on the page nor in the data behind it.
    for (const headers of [{}, { RSC: "1" }]) {
      const body = await (await viewer.request.get(path, { headers: headers as Record<string, string> })).text();
      expect(body).toContain("api.partner.example");
      expect(body).not.toContain("E2E_PARTNER_URL");
    }

    // About an interface of which nothing is known, a viewer reads no advice that only editors can follow, and finds no link to a closed page.
    const [source, target] = [await api("post", "applications", { name: "E2E Till", businessDomain: "Test" }), await api("post", "applications", { name: "E2E Printer", businessDomain: "Test" })];
    const empty = await api("post", "interfaces", { name: "E2E receipts", sourceApplicationId: source.id, targetApplicationId: target.id, dataFlow: "Receipts" });
    await viewer.goto(`/interfaces/${empty.id}`);
    for (const text of ["No data objects yet. In words it says: Receipts.", "Nobody has said yet where E2E Till and E2E Printer run.", "Nothing that could have seen it is connected."]) await expect(viewer.getByText(text, { exact: true })).toBeVisible();
    const advice = { name: /suggestions|Settings/ };
    await expect(viewer.locator("main").getByRole("link", advice)).toHaveCount(0);
    await page.goto(`/interfaces/${empty.id}`);
    await expect(page.locator("main").getByRole("link", advice)).toHaveCount(3);
    await context.close();
  } finally {
    coolify.close();
  }
});

test("an API token works for scripts and MCP until it is revoked", async ({ page, request }) => {
  await page.goto("/settings/tokens");
  await signIn(page, ADMIN);
  await page.getByRole("button", { name: /New (API )?token|Create token/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("E2E");
  await dialog.getByRole("button", { name: "Create token" }).click();
  const token = await dialog.getByLabel("Token", { exact: true }).inputValue();
  expect(token).toMatch(/^hea_/);
  await page.keyboard.press("Escape");

  const headers = { authorization: `Bearer ${token}` };
  expect((await request.get("/api/applications?limit=1", { headers })).status()).toBe(200);
  expect((await request.post("/api/applications", { headers, data: { name: "X", businessDomain: "X" } })).status(), "viewer by default").toBe(403);
  const mcp = await request.post("/api/mcp", {
    headers: { ...headers, accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });
  const tools = await mcp.text();
  expect(tools).toContain("list_applications");
  expect(tools, "a viewer gets no write tools").not.toContain("create_application");

  await page.getByRole("button", { name: /(Revoke|Delete|Remove) E2E/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Revoke|Delete/ }).click();
  await expect.poll(async () => (await request.get("/api/applications", { headers })).status()).toBe(401);
});

test("signing out ends the session", async ({ page }) => {
  await page.goto("/");
  await signIn(page, ADMIN);
  await expect(page.getByRole("button", { name: /Account of/ })).toBeVisible();
  // With the account button the header is at its widest.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/applications");
  await expect(page.getByRole("heading", { level: 1, name: "Applications" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.evaluate(() => sessionStorage.setItem("horizon-decisions:1", "{}"));
  await page.getByRole("button", { name: /Account of/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to HorizonEA" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.length), "nothing unsaved is left for the next person").toBe(0);
  expect((await page.request.get("/api/applications")).status()).toBe(401);
});
