import http from "node:http";
import type { AddressInfo } from "node:net";
import type { APIRequestContext, Page } from "@playwright/test";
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
  for (const [path, name] of [["connections", "E2E Coolify"], ["connections", "E2E Grafana"], ["applications", "E2E Shop"], ["applications", "E2E Shop 2"], ["applications", "E2E Pay"], ["assets", "e2e-server"], ["assets", "E2E Ledger"], ["assets", "E2E Files"]]) {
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
  await dialog.getByRole("textbox", { name: "Address" }).fill(address());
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
  await expect(page.getByText("1 decision needs another look")).toBeVisible();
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

/** Connects and reads the fake. `decide` is somebody else, who works with the REST API at the same time. */
async function connected(request: APIRequestContext) {
  const { id } = await (await request.post("/api/connections", { data: { kind: "coolify", name: "E2E Coolify", url: address(), token: TOKEN } })).json();
  const { items } = (await (await request.post(`/api/connections/${id}/read`)).json()) as { items: { id: string; name: string }[] };
  const decide = async (name: string, decision: object) => {
    const itemId = items.find((item) => item.name === name)!.id;
    expect((await request.put(`/api/connections/${id}/items`, { data: { decisions: [{ itemId, ...decision }] } })).status()).toBe(200);
  };
  return { path: `/settings/connections/${id}`, decide };
}
const create = { name: "E2E Shop", businessDomain: "Sales & CRM" };

test("what somebody else has done meanwhile is noticed, and does not block the way", async ({ page, request }) => {
  const { path, decide } = await connected(request);
  const [shop, cache] = [itemOf(page, "e2e-shop-db"), itemOf(page, "e2e-shop-cache")];
  const save = page.getByRole("button", { name: "Save decisions" });
  await page.goto(path);
  await shop.getByText("Create new").click();
  await shop.getByLabel("Name of the application").fill("E2E Shop");
  await shop.getByLabel("Business domain").fill("Sales & CRM");
  await decide("e2e-shop-cache", { decision: "linked", create });
  await save.click();
  await expect(shop.getByText("There is already an application with this name. Link the item to it")).toBeVisible();
  await expect(cache.getByRole("link", { name: "E2E Shop" }), "the page shows the current state").toBeVisible();
  await shop.getByText("Link", { exact: true }).click();
  await shop.getByLabel("Application", { exact: true }).fill("E2E Shop");
  await save.click();
  await expect(shop.getByRole("link", { name: "E2E Shop" }), "the advice can be followed").toBeVisible();

  // An application from another tab: unknown once, not for ever.
  await cache.getByRole("button", { name: "Change the decision" }).click();
  await cache.getByLabel("Application", { exact: true }).fill("E2E Shop 2");
  expect((await request.post("/api/applications", { data: { ...create, name: "E2E Shop 2" } })).status()).toBe(201);
  await save.click();
  await expect(cache.getByText('There is no "E2E Shop 2"')).toBeVisible();
  await expect(page.locator('#connection-applications option[value="E2E Shop 2"]')).toBeAttached();

  // Somebody else decides about the same item.
  await decide("e2e-shop-cache", { decision: "ignored" });
  await save.click();
  await expect(cache.getByText("Someone else was faster, it is now ignored")).toBeVisible();
  await expect(cache.getByText("Ignored so far")).toBeVisible();
  await page.mouse.move(0, 0);
  await expectAccessible(page);
  await save.click();
  await expect(cache.getByRole("link", { name: "E2E Shop 2" }), "saving again is a decision").toBeVisible();

  // Several at once, and the page was loaded again in between.
  for (const item of [shop, cache]) {
    await item.getByRole("button", { name: "Change the decision" }).click();
    await item.getByText("Ignore").click();
  }
  await decide("e2e-shop-db", { decision: "new" });
  await decide("e2e-shop-cache", { decision: "new" });
  await page.reload();
  await save.click();
  await expect(page.getByText("2 decisions need another look")).toBeVisible();
  await save.click();
  await expect(page.getByText("2 decisions saved")).toBeVisible();
});

for (const storage of ["with", "without"]) {
  test(`unsaved decisions survive a look at another page, ${storage} storage in the browser`, async ({ page, request }) => {
    if (storage === "without") {
      await page.addInitScript(() => Object.defineProperty(window, "sessionStorage", { get: () => { throw new DOMException("Access is denied", "SecurityError"); } }));
    }
    const { path, decide } = await connected(request);
    await decide("e2e-shop-cache", { decision: "linked", create });
    const [shop, cache, server] = [itemOf(page, "e2e-shop-db"), itemOf(page, "e2e-shop-cache"), itemOf(page, "e2e-server")];
    const unsaved = page.getByRole("region", { name: "Unsaved decisions" });
    await page.goto(path);
    await shop.getByText("Create new").click();
    await shop.getByLabel("Name of the application").fill("E2E Shop 2");
    await server.getByText("Ignore").click();
    await cache.getByRole("link", { name: "E2E Shop" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "E2E Shop" })).toBeVisible();
    await page.goBack();
    await expect(shop.getByLabel("Name of the application")).toHaveValue("E2E Shop 2");
    await expect(server.getByLabel("Ignore")).toBeChecked();
    await expect(unsaved).toContainText("2 decisions not saved yet");

    await cache.getByRole("button", { name: "Change the decision" }).click();
    await expect(cache.getByLabel("Link", { exact: true })).toBeFocused();
    await cache.getByText("Ignore").click();
    await page.reload();
    if (storage === "without") return void (await expect(shop.getByText("Create new")).toBeVisible());
    await expect(unsaved).toContainText("3 decisions not saved yet");
    await expect(page.locator("body"), "the page does not jump to one of them").toBeFocused();
    await shop.getByLabel("Business domain").fill("Sales & CRM");
    await page.getByRole("button", { name: "Save decisions" }).click();
    await expect(page.getByText("3 decisions saved")).toBeVisible();
    await page.reload();
    await expect(shop.getByRole("link", { name: "E2E Shop 2" })).toBeVisible();
    await expect(unsaved).toHaveCount(0);

    await shop.getByRole("button", { name: "Change the decision" }).click();
    await shop.getByText("Ignore").click();
    await page.getByRole("button", { name: "Discard" }).click();
    await page.reload();
    await expect(shop.getByRole("button", { name: "Change the decision" })).toBeVisible();
    await expect(unsaved).toHaveCount(0);
  });
}

/** The traces of one service: address → calls. */
const CALLS = { "www.example.com": 1204, "api.e2e-pay.example": 20, "ledger.example.org": 7, "files.example.net": 3 };
const traces = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://localhost");
  const query = url.searchParams.get("q") ?? "";
  const rows = query.startsWith("{ }") ? [["e2e-shop-web"]] : query.includes("server.address") ? [] : Object.keys(CALLS).map((host) => ["e2e-shop-web", host]);
  const series = rows.map(([service, host]) => ({
    labels: [{ key: "resource.service.name", value: { stringValue: service } }, ...(host ? [{ key: "span.net.peer.name", value: { stringValue: host } }] : [])],
    samples: [{ timestampMs: "1798714800000", value: host ? CALLS[host as keyof typeof CALLS] : 1 }, { timestampMs: "1798718400000" }],
  }));
  const body = url.pathname === "/api/datasources" ? [{ uid: "t", type: "tempo", name: "Tempo" }] : { series };
  res.writeHead(req.headers.authorization === `Bearer ${TOKEN}` ? 200 : 401, { "content-type": "application/json" }).end(JSON.stringify(body));
});
test.beforeAll(() => new Promise<void>((resolve) => void traces.listen(0, "127.0.0.1", resolve)));
test.afterAll(() => new Promise((resolve) => traces.close(resolve)));

test("calls in the traces of Grafana become interfaces when somebody says so", async ({ page, request }) => {
  expect((await request.post("/api/applications", { data: { name: "E2E Shop", businessDomain: "Sales & CRM" } })).status()).toBe(201);
  for (const name of ["E2E Ledger", "E2E Files"]) expect((await request.post("/api/assets", { data: { name, assetType: "Cloud Account" } })).status()).toBe(201);
  await page.goto("/settings/connections");
  await page.getByRole("button", { name: "Connect Grafana" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("E2E Grafana");
  await dialog.getByLabel("Address").fill(`http://127.0.0.1:${(traces.address() as AddressInfo).port}/explore`);
  await dialog.getByLabel("Access token").fill(TOKEN);
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E Grafana" })).toBeVisible();
  await page.getByRole("button", { name: "Read now" }).click();
  await expect(page.getByText("Nothing yet. Say below which application")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What will change" }), "traces change no technologies").toHaveCount(0);
  await page.mouse.move(0, 0);
  await expectAccessible(page);

  await page.getByRole("button", { name: "Accept the suggestion" }).click();
  await expect(itemOf(page, "e2e-shop-web").getByLabel("Application", { exact: true })).toHaveValue("E2E Shop");
  await itemOf(page, "www.example.com").getByText("Link", { exact: true }).click();
  await itemOf(page, "www.example.com").getByLabel("Application or IT asset").fill("Corporate Website");
  await itemOf(page, "ledger.example.org").getByText("Link", { exact: true }).click();
  await itemOf(page, "ledger.example.org").getByLabel("Application or IT asset").fill("E2E Ledger");
  await itemOf(page, "files.example.net").getByText("Link", { exact: true }).click();
  await itemOf(page, "files.example.net").getByLabel("Application or IT asset").fill("E2E Files");
  await itemOf(page, "api.e2e-pay.example").getByText("Create new").click();
  await itemOf(page, "api.e2e-pay.example").getByLabel("Name of the application").fill("E2E Pay");
  await itemOf(page, "api.e2e-pay.example").getByLabel("Business domain").fill("Finance");
  await page.getByRole("button", { name: "Save decisions" }).click();
  await expect(page.getByText("5 decisions saved")).toBeVisible();

  await expect(page.getByText("1,204 calls in 24 hours")).toBeVisible();
  await page.mouse.move(0, 0);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Ignore the call from E2E Shop to E2E Pay" }).click();
  await page.getByText("1 ignored").click();
  await page.getByRole("button", { name: "Bring back the call from E2E Shop to E2E Pay" }).click();
  await page.getByRole("button", { name: "Add interface from E2E Shop to Corporate Website" }).click();
  await expect(dialog.getByLabel("Integration pattern")).toHaveValue("Synchronous API");
  await expectAccessible(page);
  await dialog.getByLabel("Interface name").fill("");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog.getByText("Required", { exact: true })).toBeVisible();
  await dialog.getByLabel("Interface name").fill("E2E catalogue");
  await dialog.getByLabel("Protocol").fill("REST");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("“E2E catalogue” added")).toBeVisible();
  await expect(page.getByRole("link", { name: "Say which data it carries" })).toHaveAttribute("href", /^\/interfaces\/[0-9a-f-]{36}$/);
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Add link from E2E Shop to E2E Files" }).click();
  await dialog.getByRole("button", { name: "Link", exact: true }).click();
  await expect(page.getByText("“E2E Shop uses E2E Files” added")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open E2E Shop" })).toHaveAttribute("href", /^\/applications\/[0-9a-f-]{36}$/);
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "Add all 2" }).click();
  await expect(dialog.getByText("E2E Shop to E2E Pay (Synchronous API)")).toBeVisible();
  await expect(dialog.getByText("E2E Shop uses E2E Ledger")).toBeVisible();
  await dialog.getByRole("button", { name: "Add all" }).click();
  await expect(page.getByText("Every call that was found has an interface")).toBeVisible();
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  const [shop] = await (await request.get("/api/applications?name=E2E+Shop")).json();
  const interfaces = (await (await request.get(`/api/interfaces?sourceApplicationId=${shop.id}`)).json()) as { name: string; protocol: string | null }[];
  expect(interfaces.map(({ name, protocol }) => [name, protocol]).sort()).toEqual([["E2E Shop to E2E Pay", null], ["E2E catalogue", "REST"]]);
});

test("what is still undecided is named, and an interface to a database after its owner", async ({ page, request }) => {
  for (const name of ["E2E Shop", "E2E Pay", "E2E Wrong"]) expect((await request.post("/api/applications", { data: { name, businessDomain: "Finance" } })).status()).toBe(201);
  const [wrong] = await (await request.get("/api/applications?name=E2E+Wrong")).json();
  const url = `http://127.0.0.1:${(traces.address() as AddressInfo).port}`;
  const { id } = await (await request.post("/api/connections", { data: { kind: "grafana", name: "E2E Grafana", url, token: TOKEN } })).json();
  const { items } = (await (await request.post(`/api/connections/${id}/read`)).json()) as { items: { id: string; name: string }[] };
  const itemId = items.find((item) => item.name === "api.e2e-pay.example")!.id;
  expect((await request.put(`/api/connections/${id}/items`, { data: { decisions: [{ itemId, decision: "linked", recordId: wrong.id }] } })).status()).toBe(200);

  await page.goto(`/settings/connections/${id}`);
  await expect(page.getByText("The calls of e2e-shop-web are not compared yet. Say below which application it belongs to.")).toBeVisible();
  await expect(page.getByText("Every call that was found has an interface")).toHaveCount(0);
  await page.getByRole("button", { name: "Accept the suggestion" }).click();
  await page.getByRole("button", { name: "Save decisions" }).click();
  await expect(page.getByRole("button", { name: "Add interface from E2E Shop to E2E Wrong" })).toBeVisible();
  await expect(page.getByText("are not compared yet")).toHaveCount(0);

  // Corrected on the same page, so that the row of the call stays.
  const address = itemOf(page, "api.e2e-pay.example");
  await page.mouse.move(0, 0); // the message covers the buttons, and stays as long as the mouse is on it
  await expect(page.getByText("1 decision saved")).toHaveCount(0, { timeout: 10_000 });
  await address.getByRole("button", { name: "Change the decision" }).click();
  await address.getByLabel("Application or IT asset").fill("E2E Pay");
  await page.getByRole("button", { name: "Save decisions" }).click();
  await page.getByRole("button", { name: "Add interface from E2E Shop to E2E Pay" }).click();
  const dialog = page.getByRole("dialog");
  const [name, pattern] = [dialog.getByLabel("Interface name"), dialog.getByLabel("Integration pattern")];
  await expect(name).toHaveValue("E2E Shop to E2E Pay");
  await name.fill("E2E balances");
  await pattern.selectOption("Database Integration");
  await expect(name, "what somebody has typed stays").toHaveValue("E2E balances");
  await pattern.selectOption("Synchronous API");
  await name.fill("E2E Shop to E2E Pay");
  await pattern.selectOption("Database Integration");
  await expect(name).toHaveValue("E2E Pay to E2E Shop (database)");
  await expect(dialog.getByText("E2E Pay owns the database and becomes the source")).toBeVisible();
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("“E2E Pay to E2E Shop (database)” added")).toBeVisible();
});
