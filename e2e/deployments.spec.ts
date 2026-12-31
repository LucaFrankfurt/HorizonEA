import http from "node:http";
import type { AddressInfo } from "node:net";
import type { APIRequestContext } from "@playwright/test";
import { expect, expectAccessible, test } from "./fixtures";

const create = async (request: APIRequestContext, path: string, data: object) => {
  const response = await request.post(`/api/${path}`, { data });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
};

test("a place is entered by hand, completed and planned to move", async ({ page, request }) => {
  const ids: Record<string, string> = {};
  for (const name of ["E2E Store", "E2E Ledger", "E2E Edge", "E2E Queue"]) ids[name] = await create(request, "applications", { name, businessDomain: "Sales & CRM" });
  const [web, next] = [await create(request, "assets", { name: "e2e-web", assetType: "Server", location: "Falkenstein" }), await create(request, "assets", { name: "e2e-next", assetType: "Cluster" })];
  await create(request, "application-assets", { applicationId: ids["E2E Ledger"], assetId: web, address: "https://ledger.example.com" });
  await create(request, "interfaces", { name: "E2E postings", sourceApplicationId: ids["E2E Store"], targetApplicationId: ids["E2E Ledger"], viaApplicationId: ids["E2E Queue"] });
  const card = page.getByRole("heading", { name: "How it runs" }).locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  const dialog = page.getByRole("dialog");

  await test.step("without an entry there is a hint and no card", async () => {
    await page.goto(`/applications/${ids["E2E Store"]}`);
    await expect(page.getByText("Not recorded yet where it runs")).toBeVisible();
    await expect(card).toHaveCount(0);
  });

  await test.step("the entry shows the place, and that of the other end", async () => {
    await page.getByRole("button", { name: "Link IT asset" }).click();
    await dialog.getByLabel("IT asset").selectOption({ label: "e2e-web (Prod)" });
    await expect(dialog.getByLabel("Environment")).toHaveValue("");
    await dialog.getByLabel("Address").fill("https://ana:secret@store.example.com");
    await dialog.getByRole("button", { name: "Add deployment" }).click();
    await expect(dialog.getByText("must not contain a user name or password")).toBeVisible();
    await dialog.getByLabel("Address").fill("https://store.example.com");
    await dialog.getByLabel("In front of it").selectOption({ label: "E2E Edge" });
    await page.mouse.move(0, 0); // off the button, which is checked in its normal colours
    await expectAccessible(page);
    await dialog.getByRole("button", { name: "Add deployment" }).click();
    await expect(card.getByRole("region", { name: "Prod" }).getByText("Reached at store.example.com through E2E Edge")).toBeVisible();
    await expect(card.getByText("e2e-web (same as above) at ledger.example.com")).toBeVisible();
    await expect(card.getByText("Passed on by E2E Queue")).toBeVisible();
    await expect(page.getByText("Not recorded yet where it runs")).toHaveCount(0);
  });

  await test.step("the same asset again needs another environment", async () => {
    await page.getByRole("button", { name: "Link IT asset" }).click();
    await dialog.getByLabel("IT asset").selectOption({ label: "e2e-web (Prod)" });
    await dialog.getByRole("button", { name: "Add deployment" }).click();
    const refusal = page.getByText(/already linked to this IT asset in this environment/);
    await expect(refusal).toHaveCount(1);
    // The asset is in production, so naming that says nothing new.
    await dialog.getByLabel("Environment").selectOption("Prod");
    await dialog.getByRole("button", { name: "Add deployment" }).click();
    await expect(refusal).toHaveCount(2);
    await dialog.getByLabel("Environment").selectOption("Staging");
    await dialog.getByRole("button", { name: "Add deployment" }).click();
    await expect(card.getByRole("region", { name: "Staging" }).getByRole("link", { name: "e2e-web" })).toBeVisible();
  });

  await test.step("a planned move is marked", async () => {
    await create(request, "application-assets", { applicationId: ids["E2E Store"], assetId: next, architectureState: "To-Be" });
    await page.reload();
    await expect(card.getByRole("listitem").filter({ hasText: "e2e-next" }).getByText("Planned (To-Be)")).toBeVisible();
    await card.getByRole("button", { name: "Edit E2E Store on e2e-web (Prod)" }).click();
    await dialog.getByLabel("Architecture state").selectOption("As-Is");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(card.getByText("Leaves (As-Is)")).toBeVisible();
    await page.mouse.move(0, 0);
    await expectAccessible(page);
    await page.setViewportSize({ width: 360, height: 740 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });

  await test.step("the asset and what stands in front show the other side", async () => {
    await page.goto(`/assets/${web}`);
    await expect(page.getByRole("heading", { name: "Hosted applications (2)" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Staging" }).getByRole("link", { name: "E2E Store" })).toBeVisible();
    await expect(page.getByText("Reached at store.example.com through E2E Edge")).toBeVisible();
    await expectAccessible(page);
    await page.goto(`/applications/${ids["E2E Edge"]}`);
    await expect(page.getByText("is reached through it")).toBeVisible();
  });

  await test.step("two entries that a changed asset has brought together can both be reached", async () => {
    await request.patch(`/api/assets/${web}`, { data: { environment: "Staging" } });
    await page.goto(`/applications/${ids["E2E Store"]}`);
    const staging = card.getByRole("region", { name: "Staging" });
    await expect(staging.getByText("2 entries: keep one")).toBeVisible();
    await expect(staging.getByText("Entered as the asset")).toBeVisible();
    await expect(staging.getByRole("listitem").filter({ hasText: "e2e-web" }).getByText("Reached at store.example.com")).toBeVisible();
    await staging.getByRole("button", { name: "Remove deployment of E2E Store on e2e-web (Staging, entered for Staging)" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(staging.getByText("2 entries: keep one")).toHaveCount(0);
    await expect(staging.getByRole("button", { name: "Edit E2E Store on e2e-web (Staging)" })).toBeVisible();
  });

  for (const id of Object.values(ids)) await request.delete(`/api/applications/${id}`);
  for (const id of [web, next]) await request.delete(`/api/assets/${id}`);
});

test("what somebody says about a staging copy that a connection has found stays with it", async ({ page, request }) => {
  // The server is in production, and all a connection stores about the copy is that it was found there.
  const source: Record<string, unknown> = {
    "/servers": [{ uuid: "s1", name: "e2e-found", is_reachable: true }],
    "/servers/s1": {},
    "/projects": [{ uuid: "p1", name: "E2E Found" }],
    "/projects/p1": { environments: [{ id: 1, name: "staging", uuid: "e1" }] },
    "/applications": [{ uuid: "a1", name: "e2e-found-web", build_pack: "nixpacks", status: "running:healthy", environment_id: 1, destination: { server: { uuid: "s1" } } }],
    "/databases": [],
    "/services": [],
  };
  const coolify = http.createServer((req, res) => {
    const body = source[req.url!.replace("/api/v1", "")];
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((resolve) => void coolify.listen(0, "127.0.0.1", resolve));
  const [application, server] = [await create(request, "applications", { name: "E2E Found", businessDomain: "Sales & CRM" }), await create(request, "assets", { name: "e2e-found", assetType: "Server" })];
  const connection = await create(request, "connections", { kind: "coolify", name: "E2E Found", url: `http://127.0.0.1:${(coolify.address() as AddressInfo).port}`, token: "7|token-of-the-fake" });
  try {
    const { items } = (await (await request.post(`/api/connections/${connection}/read`)).json()) as { items: { id: string; kind: string }[] };
    const decisions = items.map(({ id, kind }) => ({ itemId: id, decision: "linked", recordId: kind === "server" ? server : application }));
    expect((await request.put(`/api/connections/${connection}/items`, { data: { decisions } })).status()).toBe(200);
    expect((await request.post(`/api/connections/${connection}/apply`)).status()).toBe(200);

    const dialog = page.getByRole("dialog");
    await test.step("the planned production is a place of its own next to it", async () => {
      await page.goto(`/applications/${application}`);
      await page.getByRole("button", { name: "Link IT asset" }).click();
      await dialog.getByLabel("IT asset").selectOption({ label: "e2e-found (Prod)" });
      await dialog.getByLabel("Architecture state").selectOption("To-Be");
      await dialog.getByRole("button", { name: "Add deployment" }).click();
      await expect(page.getByRole("region", { name: "Prod" }).getByText("Planned (To-Be)")).toBeVisible();
      await expect(page.getByRole("region", { name: "Staging" }).getByText("Found by a connection")).toBeVisible();
      await expect(page.getByText("2 entries: keep one")).toHaveCount(0);
      await page.goto(`/assets/${server}`);
      await expect(page.getByText("Possibly", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Remove deployment of E2E Found on e2e-found (Prod)" }).click();
      await dialog.getByRole("button", { name: "Delete" }).click();
      await expect(page.getByRole("region", { name: "Prod" })).toHaveCount(0);
    });

    await page.goto(`/assets/${server}`);
    await expect(page.getByText("Possibly", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Edit E2E Found on e2e-found (Staging)" }).click();
    await expect(dialog.getByLabel("Environment")).toHaveValue("Staging");
    await dialog.getByLabel("Role").fill("Preview for customers");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("region", { name: "Staging" }).getByText("Preview for customers")).toBeVisible();
    await expect(page.getByRole("region", { name: "Prod" })).toHaveCount(0);
  } finally {
    await request.delete(`/api/connections/${connection}`);
    await request.delete(`/api/applications/${application}`);
    await request.delete(`/api/assets/${server}`);
    await new Promise((resolve) => coolify.close(resolve));
  }
});
