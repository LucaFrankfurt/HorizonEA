import type { APIRequestContext, Page } from "@playwright/test";
import { expect, expectAccessible, test } from "./fixtures";

const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
/** A line or box of the map, by the name a screen reader reads out. */
const drawn = (page: Page, name: string | RegExp) => page.locator(".react-flow").getByLabel(name, typeof name === "string" ? { exact: true } : undefined);
const applicationId = async (request: APIRequestContext, name: string) => (await (await request.get(`/api/applications?name=${encodeURIComponent(name)}`)).json())[0].id as string;

test("the logical view shows which data goes where, and what is behind an arrow", async ({ page, request }) => {
  // One that carries no data object of the demo landscape.
  const [lookup] = await (await request.get("/api/interfaces?name=Route+plans")).json();
  const create = async (path: string, data: object) => (await (await request.post(`/api/${path}`, { data })).json()).id as string;
  const objects = [
    await create("data-objects", { name: "E2E Customer", classification: "Confidential", personalData: true }),
    await create("data-objects", { name: "E2E Opening hours", classification: "Public" }),
  ];
  try {
    // The caller asks, the data comes back: the arrow has to point to the caller.
    for (const dataObjectId of objects) await create("interface-data-objects", { interfaceId: lookup.id, dataObjectId, direction: "Target to source" });

    await page.goto("/landscape?mode=as-is");
    await page.getByRole("radio", { name: "Logical" }).click();
    await expect(page).toHaveURL(/view=logical/);
    const arrow = drawn(page, "Fleet Management to Route Optimization Engine: E2E Customer, E2E Opening hours, Confidential · personal data");
    await expect(arrow).toBeVisible();
    await page.locator("[data-edge]", { hasText: "E2E Customer" }).click();
    await expect(details(page).getByText("Route Optimization Engine gets from Fleet Management:")).toBeVisible();
    await expect(details(page).getByRole("link", { name: "E2E Customer" })).toHaveAttribute("href", `/data-objects/${objects[0]}`);
    await expect(details(page).getByRole("link", { name: "Route plans" }).first()).toHaveAttribute("href", `/interfaces/${lookup.id}`);
    await expectAccessible(page);

    // Interfaces nobody has described only make sense without a filter.
    await expect(drawn(page, /nobody has said which data/).first()).toBeAttached();
    await page.getByLabel("Data object", { exact: true }).selectOption("E2E Opening hours");
    await expect(drawn(page, "Fleet Management to Route Optimization Engine: E2E Opening hours, Public")).toBeAttached();
    await expect(drawn(page, /nobody has said which data/)).toHaveCount(0);
    await page.getByLabel("Personal data only").check();
    await expect(page.getByText("No data flow matches these filters")).toBeVisible();
    await page.getByRole("button", { name: "Clear the filters" }).click();
    await expect(arrow).toBeAttached();
    await page.getByLabel("Interfaces without data objects").uncheck();
    await expect(drawn(page, /nobody has said which data/)).toHaveCount(0);
  } finally {
    for (const id of objects) await request.delete(`/api/data-objects/${id}`);
  }
});

test("the physical view shows servers, addresses and what is only possible", async ({ page, request }) => {
  const tracking = await applicationId(request, "Track & Trace Portal");
  // A second node of the integration hub: nothing says which of them answers.
  const [standby] = await (await request.get("/api/assets?name=MUC2-DR-CL01")).json();
  const { id } = await (await request.post("/api/application-assets", { data: { applicationId: await applicationId(request, "Integration Hub (BizTalk)"), assetId: standby.id } })).json();
  const nowhere = (await (await request.post("/api/applications", { data: { name: "E2E Nowhere", businessDomain: "Test" } })).json()).id as string;
  try {
    await page.goto(`/landscape?mode=as-is&selected=app:${tracking}`);
    await page.getByRole("radio", { name: "Physical" }).click();
    await expect(page.getByLabel("Environment")).toHaveValue("Prod");
    // The selected application stays selected.
    await expect(details(page).getByRole("heading", { name: "Track & Trace Portal" })).toBeVisible();
    await expect(details(page).getByText("http://tracking.logistics.example").first()).toBeVisible();
    await expect(drawn(page, "Internet to FRA1-DMZ-WEB01: http://tracking.logistics.example · not encrypted")).toBeAttached();
    await expect(drawn(page, "Internet to Content Delivery Network: 2 addresses")).toBeAttached();
    await expect(drawn(page, /^Supplier Portal to Integration Hub.*possible$/).first()).toBeAttached();
    await expect(page.locator(".react-flow").getByRole("link", { name: "aws-prod-eu-central-1" })).toHaveAttribute("href", /\/assets\//);
    await expect(page.getByRole("link", { name: "E2E Nowhere" }), "nobody has said where it runs").toBeVisible();
    await expectAccessible(page);

    await page.getByLabel("Environment").selectOption("Dev");
    await expect(page.getByText("Nothing runs in Dev in this architecture state")).toBeVisible();
    await page.getByRole("radio", { name: /To-Be/ }).click();
    await expect(drawn(page, "TransportHub on EKS-DEV-01")).toBeVisible();
  } finally {
    await request.delete(`/api/application-assets/${id}`);
    await request.delete(`/api/applications/${nowhere}`);
  }
});

test("dashed lines of the physical view mean what the legend says", async ({ page }) => {
  await page.goto("/landscape?view=physical&mode=as-is&environment=Staging");
  // The gateway has a staging copy, but nobody knows which copy of the application behind it answers.
  const line = drawn(page, "API Gateway to Fleet Management: REST/HTTPS · possible");
  await expect(line).toBeAttached();
  await line.focus();
  await page.keyboard.press("Enter");
  await expect(details(page).getByText(/or none is known in this environment and architecture state/)).toBeVisible();

  await page.goto("/landscape?view=physical&mode=delta&environment=Prod");
  const legend = (text: string) => page.locator("span:has(> svg > line)", { hasText: text }).locator("line");
  await expect(legend("Decommissioned")).toHaveAttribute("stroke-dasharray", /\d/);
  for (const text of ["Introduced", "Unchanged"]) await expect(legend(text)).not.toHaveAttribute("stroke-dasharray", /\d/);
});

test("the map can be used with the keyboard", async ({ page }) => {
  await page.goto("/landscape?view=physical&mode=as-is");
  const run = drawn(page, "Mobile Driver App on EKS-PROD-01");
  await run.focus();
  await page.keyboard.press("Enter");
  await expect(details(page)).toBeFocused();
  await expect(details(page).getByRole("heading", { name: "Mobile Driver App" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details(page)).toHaveCount(0);
  await expect(run).toBeFocused();

  const line = drawn(page, "Mobile Driver App to API Gateway: REST/HTTPS");
  await line.focus();
  await page.keyboard.press("Enter");
  await expect(details(page).getByRole("link", { name: "Driver APIs" })).toBeVisible();
});

test("a click opens a technology once, so that going back returns to the map", async ({ page }) => {
  await page.goto("/landscape?mode=as-is&technologies=1&domain=Data+%26+Analytics");
  await expect(page.locator(".react-flow__node-small").first()).toBeVisible();
  await page.locator(".react-flow__node-small").first().click();
  await expect(page).toHaveURL(/\/technologies\/[0-9a-f-]+$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/landscape\?/);
});

test("the views of the map fit a phone", async ({ page }) => {
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 780 });
    for (const view of ["applications", "logical", "physical"]) {
      await page.goto(`/landscape?view=${view}&mode=delta`);
      await expect(page.locator(".react-flow__node").first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${view} at ${width}`).toBeLessThanOrEqual(0);
    }
  }
  await expectAccessible(page);
});
