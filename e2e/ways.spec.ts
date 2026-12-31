import type { APIRequestContext, Locator } from "@playwright/test";
import { expect, expectAccessible, test } from "./fixtures";

/** The picture on the page of a data object: from its origin on the left to the last recipient on the right. */
const id: Record<string, string> = {};
async function create(request: APIRequestContext, path: string, data: object): Promise<string> {
  const response = await request.post(`/api/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).id;
}

test.beforeAll(async ({ request }) => {
  for (const [name, more] of [["Shop"], ["Billing"], ["Broker"], ["Mailing", { hostingModel: "SaaS" }], ["Archive", { architectureState: "To-Be" }]] as [string, object?][]) {
    id[name] = await create(request, "applications", { name: `E2E ${name}`, businessDomain: "E2E", hostingModel: "Cloud", ...more });
  }
  id.order = await create(request, "data-objects", { name: "E2E order", classification: "Confidential", personalData: true, leadingApplicationId: id.Shop });
  const carry = async (name: string, from: string, to: string, more: object = {}, direction = "Source to target") => {
    id[name] = await create(request, "interfaces", { name: `E2E ${name}`, sourceApplicationId: id[from], targetApplicationId: id[to], ...more });
    await create(request, "interface-data-objects", { interfaceId: id[name], dataObjectId: id.order, direction });
  };
  // Billing asks the shop, so the data goes against the call.
  await carry("lookup", "Billing", "Shop", {}, "Target to source");
  await carry("news", "Billing", "Mailing", { viaApplicationId: id.Broker });
  await carry("copies", "Billing", "Archive", { architectureState: "To-Be" });
});
test.afterAll(async ({ request }) => {
  await request.delete(`/api/data-objects/${id.order}`);
  for (const name of ["Shop", "Billing", "Broker", "Mailing", "Archive"]) await request.delete(`/api/applications/${id[name]}`);
});

const left = async (item: Locator) => (await item.boundingBox())!.x;

test("the page of a data object draws the way it takes", async ({ page }) => {
  await page.goto(`/data-objects/${id.order}?mode=as-is`);
  const boxes = page.getByRole("list", { name: "Applications that have E2E order or pass it on" }).getByRole("listitem");
  await expect(boxes).toHaveText(["E2E ShopLeading application", "E2E Billing", "E2E BrokerPasses it on", "E2E MailingOutside (SaaS)"]);
  const places = await Promise.all([0, 1, 2, 3].map((i) => left(boxes.nth(i))));
  expect(places).toEqual([...places].sort((a, b) => a - b));
  const connections = page.getByRole("list", { name: "Connections" }).getByRole("listitem");
  await expect(connections).toHaveText([/E2E Shop to E2E Billing, over E2E lookup/, /E2E Billing to E2E Mailing, passed on by E2E Broker, over E2E news/]);
  await expectAccessible(page);

  await connections.first().getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/interfaces/${id.lookup}`));
});

test("the way follows the architecture state and says what changes", async ({ page }) => {
  await page.goto(`/data-objects/${id.order}?mode=as-is`);
  const boxes = page.getByRole("list", { name: /^Applications that have/ }).getByRole("listitem");
  await expect(boxes.filter({ hasText: "E2E Archive" })).toHaveCount(0);
  await page.getByRole("radio", { name: /Delta/ }).click();
  await expect(boxes.filter({ hasText: "E2E Archive" })).toContainText("+ Introduced");
  await expect(page.getByRole("list", { name: "Connections" })).toContainText("+ E2E copies (introduced)");
  await expect(page.getByRole("list", { name: "Changes" })).toContainText("Introduced: only in the target state");
  await page.getByRole("radio", { name: /As-Is/ }).click();
});

test("an interface to an application that is only planned does not count before it exists, on none of the cards", async ({ page, request }) => {
  // Nobody has chosen a state for the interface, so it has both.
  const sync = await create(request, "interfaces", { name: "E2E sync", sourceApplicationId: id.Shop, targetApplicationId: id.Archive });
  const plan = await create(request, "data-objects", { name: "E2E plan" });
  for (const dataObjectId of [id.order, plan]) await create(request, "interface-data-objects", { interfaceId: sync, dataObjectId, direction: "Source to target" });
  const main = page.locator("main");
  await page.goto(`/data-objects/${id.order}?mode=as-is`);
  await expect(page.getByRole("list", { name: /^Applications that have/ }).getByRole("listitem")).toHaveCount(4);
  await expect(page.getByRole("heading", { name: "Who has it (3)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "All flows (2)" })).toBeVisible();
  await expect(main.getByRole("link", { name: "E2E Archive" })).toHaveCount(0);

  await page.goto(`/data-objects/${plan}?mode=as-is`);
  await expect(main.getByText("1 interface carries it, but not in this architecture state. Choose Delta in the switch at the top to see both states together."), "in place of the way and of the flows").toHaveCount(2);
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect(page.getByRole("heading", { name: "Who has it (2)" })).toBeVisible();
  await expect(main.getByText("1 interface carries it")).toHaveCount(0);
  await page.goto("/data-objects?mode=as-is&q=e2e+plan");
  await expect(page.locator("tbody tr")).toHaveText([/^E2E plan.*00$/]);
  await page.goto("/interfaces?mode=as-is&q=e2e+sync");
  await expect(page.getByText("No interfaces match"), "the list behind the number follows the same rule").toBeVisible();
  await page.goto("/data-objects?mode=as-is&q=e2e+plan");
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect(page.locator("tbody tr")).toHaveText([/^E2E plan.*21$/]);
  await page.getByRole("radio", { name: /As-Is/ }).click();
  await request.delete(`/api/interfaces/${sync}`);
  await request.delete(`/api/data-objects/${plan}`);
});

test("on a phone the way is a list without scrolling sideways", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/data-objects/${id.order}?mode=as-is`);
  await expect(page.getByRole("list", { name: "Connections" })).toBeHidden();
  const billing = page.getByRole("listitem").filter({ has: page.locator("p", { hasText: /^E2E Billing/ }) }).filter({ hasText: "passed on by" });
  await expect(billing.first()).toContainText(/E2E Mailing.*Outside \(SaaS\).*over E2E news, passed on by E2E Broker/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
});
