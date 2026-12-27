import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { expect, expectAccessible, test } from "./fixtures";

const TOKEN = "7|token-of-the-fake";
const on = (uuid: string) => ({ environment_id: 1, destination: { server: { uuid } } });

/** A small Coolify. What it lists can be changed during a test. */
let source: Record<string, unknown>;
const coolify = http.createServer((req, res) => {
  const body = req.headers.authorization === `Bearer ${TOKEN}` ? source[req.url!.replace("/api/v1", "")] : undefined;
  res.writeHead(body ? 200 : 401, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
});
const address = () => `http://127.0.0.1:${(coolify.address() as AddressInfo).port}`;

test.beforeAll(() => new Promise<void>((resolve) => void coolify.listen(0, "127.0.0.1", resolve)));
test.afterAll(() => new Promise((resolve) => coolify.close(resolve)));

test.beforeEach(() => {
  source = {
    "/servers": [{ uuid: "s1", name: "e2e-server", is_reachable: true }],
    "/servers/s1": { server_metadata: { os: "Ubuntu 22.04.5 LTS", cpus: 4, memory_bytes: 8 * 2 ** 30 }, proxy: { type: "traefik" } },
    "/projects": [{ uuid: "p1", name: "E2E Shop" }],
    "/projects/p1": { environments: [{ id: 1, name: "production", uuid: "e1" }] },
    "/applications": [{ uuid: "a1", name: "corporate-website", build_pack: "dockerimage", docker_registry_image_name: "nginx", docker_registry_image_tag: "1.27", fqdn: "https://www.example.com", status: "running:healthy", ...on("s1") }],
    "/databases": [
      { uuid: "d1", name: "e2e-shop-db", image: "postgres:16-alpine", ...on("s1") },
      { uuid: "d2", name: "e2e-shop-cache", image: "redis:latest", ...on("s1") },
    ],
    "/services": [],
  };
});

test.afterEach(async ({ request }) => {
  for (const [path, name] of [["connections", "E2E Coolify"], ["applications", "E2E Shop"], ["assets", "e2e-server"]]) {
    const records = (await (await request.get(`/api/${path}`)).json()) as { id: string; name: string }[];
    for (const record of records.filter((r) => r.name === name)) await request.delete(`/api/${path}/${record.id}`);
  }
});

const itemOf = (page: Page, name: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: new RegExp(`^${name}`) }) });
const plan = (page: Page) => page.getByRole("heading", { name: "What will change" }).locator("xpath=../..");

test("a Coolify instance is connected, sorted out and applied", async ({ page }) => {
  await page.goto("/settings/connections");
  await page.getByRole("button", { name: "Connect Coolify" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("E2E Coolify");
  await dialog.getByLabel("Address").fill(address());
  await expect(dialog.getByLabel("Access token")).toHaveAttribute("type", "password");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(dialog.getByText("Required", { exact: true })).toBeVisible();
  await dialog.getByLabel("Access token").fill(TOKEN);
  await dialog.getByRole("button", { name: "Connect" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "E2E Coolify" })).toBeVisible();
  await expect(page.getByText("Nothing has been read yet")).toBeVisible();
  await page.getByRole("button", { name: "Read now" }).click();
  await expect(itemOf(page, "corporate-website").getByText("nginx 1.27 · Past EOL")).toBeVisible();
  await expect(itemOf(page, "e2e-shop-cache").getByText("The image tag does not fix the version")).toBeVisible();

  // The item that looks like an existing application, a new application made of two items, a new server.
  await page.getByRole("button", { name: "Accept the suggestion" }).click();
  await expect(itemOf(page, "corporate-website").getByLabel("Application", { exact: true })).toHaveValue("Corporate Website");
  await itemOf(page, "e2e-server").getByText("Create new").click();
  await itemOf(page, "e2e-shop-db").getByText("Create new").click();
  await itemOf(page, "e2e-shop-db").getByLabel("Name of the application").fill("E2E Shop");
  await itemOf(page, "e2e-shop-cache").getByText("Link", { exact: true }).click();
  await itemOf(page, "e2e-shop-cache").getByLabel("Application", { exact: true }).fill("e2e shop");
  await page.getByRole("button", { name: "Save decisions" }).click();
  await expect(page.getByText("1 decision is incomplete")).toBeVisible();
  await expect(itemOf(page, "e2e-shop-db").getByLabel("Business domain")).toBeFocused();
  await page.getByRole("button", { name: "Read now" }).click();
  await expect(page.getByText("Done. 4 items wait for a decision").first()).toBeVisible();
  await expect(itemOf(page, "e2e-shop-db").getByLabel("Name of the application"), "a read keeps what is not saved yet").toHaveValue("E2E Shop");
  await page.mouse.move(0, 0); // off the button, which is checked in its normal colours
  await expectAccessible(page);
  await itemOf(page, "e2e-shop-db").getByLabel("Business domain").fill("Sales & CRM");
  await page.getByRole("button", { name: "Save decisions" }).click();

  await expect(itemOf(page, "e2e-shop-cache").getByRole("link", { name: "E2E Shop" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Unsaved decisions" })).toHaveCount(0);
  await expect(plan(page).getByText("E2E Shop uses PostgreSQL 16")).toBeVisible();
  await expect(plan(page).getByText("e2e-server runs Ubuntu 22.04")).toBeVisible();
  await page.getByRole("button", { name: /^Apply \d+ changes$/ }).click();
  await expect(plan(page).getByText("Nothing to do")).toBeVisible();
  await expectAccessible(page);
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  await itemOf(page, "e2e-shop-db").getByRole("link", { name: "E2E Shop" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E Shop" })).toBeVisible();
  await expect(page.getByRole("link", { name: "PostgreSQL 16" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "e2e-server" }).first()).toBeVisible();
});

test("what is gone at the source loses its links, and a refused token is explained", async ({ page, request }) => {
  const post = async (path: string, data?: object) => (await request.post(`/api/connections${path}`, { data })).json();
  const { id } = await post("", { kind: "coolify", name: "E2E Coolify", url: address(), token: TOKEN });
  const { items } = (await post(`/${id}/read`)) as { items: { id: string; name: string }[] };
  const decisions = items.filter((item) => item.name === "e2e-shop-db").map((item) => ({ itemId: item.id, decision: "linked", create: { name: "E2E Shop", businessDomain: "Sales & CRM" } }));
  expect((await request.put(`/api/connections/${id}/items`, { data: { decisions } })).status()).toBe(200);
  await post(`/${id}/apply`);

  source["/databases"] = [];
  await page.goto(`/settings/connections/${id}`);
  await page.getByRole("button", { name: "Read now" }).click();
  await expect(itemOf(page, "e2e-shop-db").getByText("No longer at the source")).toBeVisible();
  await expect(plan(page).getByText("E2E Shop no longer uses PostgreSQL 16")).toBeVisible();
  await page.getByRole("button", { name: "Apply 1 change", exact: true }).click();
  await expect(plan(page).getByText("Nothing to do")).toBeVisible();

  // The address stays the same, so that only the token has to be entered.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Access token").fill("wrong");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  expect((await request.post(`/api/connections/${id}/read`)).status()).toBe(502);
  await page.goto("/settings/connections");
  await expect(page.getByText("The last read failed")).toBeVisible();
  await expect(page.getByText(/token was refused/)).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No connections yet")).toBeVisible();
  expect((await (await request.get("/api/applications?name=E2E+Shop")).json()).length, "the application stays").toBe(1);
});
