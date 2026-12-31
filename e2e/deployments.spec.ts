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
    await expect(card.getByRole("region", { name: "Prod" }).getByText("Reached at https://store.example.com through E2E Edge")).toBeVisible();
    await expect(card.getByText("e2e-web (same as above) at https://ledger.example.com")).toBeVisible();
    await expect(card.getByText("Passed on by E2E Queue")).toBeVisible();
    await expect(page.getByText("Not recorded yet where it runs")).toHaveCount(0);
  });

  await test.step("the same asset again needs another environment", async () => {
    await page.getByRole("button", { name: "Link IT asset" }).click();
    await dialog.getByLabel("IT asset").selectOption({ label: "e2e-web (Prod)" });
    await dialog.getByRole("button", { name: "Add deployment" }).click();
    await expect(page.getByText(/already linked to this IT asset in this environment/)).toBeVisible();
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
    await expect(page.getByText("Reached at https://store.example.com through E2E Edge")).toBeVisible();
    await expectAccessible(page);
    await page.goto(`/applications/${ids["E2E Edge"]}`);
    await expect(page.getByText("is reached through it")).toBeVisible();
  });

  for (const id of Object.values(ids)) await request.delete(`/api/applications/${id}`);
  for (const id of [web, next]) await request.delete(`/api/assets/${id}`);
});
