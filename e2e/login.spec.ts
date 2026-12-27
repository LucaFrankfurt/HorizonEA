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
