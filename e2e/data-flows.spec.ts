import { readFileSync } from "node:fs";
import type { APIRequestContext } from "@playwright/test";
import { expect, expectAccessible, test } from "./fixtures";

type Row = { id: string; name: string };
const APPS = { "E2E Shop": "Cloud", "E2E Billing": "Cloud", "E2E Mailing": "SaaS" };
const ASSETS = { "e2e-old": "Berlin", "e2e-new": "Paris" };

const rows = async (request: APIRequestContext, path: string): Promise<Row[]> => (await request.get(`/api/${path}`)).json();
async function create(request: APIRequestContext, path: string, data: object): Promise<string> {
  const response = await request.post(`/api/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).id;
}

const id: Record<string, string> = {};
test.beforeEach(async ({ request }) => {
  for (const [name, hostingModel] of Object.entries(APPS)) id[name] = await create(request, "applications", { name, hostingModel, businessDomain: "E2E" });
  for (const [name, location] of Object.entries(ASSETS)) id[name] = await create(request, "assets", { name, location, assetType: "Server" });
  const connect = (name: string, target: string, more: object) => create(request, "interfaces", { name, sourceApplicationId: id["E2E Shop"], targetApplicationId: id[target], ...more });
  id.lookup = await connect("E2E lookup", "E2E Billing", { protocol: "HTTP", dataFlow: "E2E bills" });
  id.news = await connect("E2E news", "E2E Mailing", { protocol: "REST/HTTPS", dataFlow: "E2E contacts and E2E bills" });
});
test.afterEach(async ({ request }) => {
  for (const path of ["applications", "assets", "data-objects"]) for (const row of await rows(request, path)) if (/^e2e/i.test(row.name)) await request.delete(`/api/${path}/${row.id}`);
});

test("a data object is created on the page of an interface, in the direction of the data", async ({ page }) => {
  await page.goto("/interfaces?q=e2e+lookup");
  await expect(page.getByRole("row")).toHaveCount(2);
  await expect(page.getByRole("cell", { name: "E2E bills" })).toBeVisible();
  await page.getByRole("link", { name: "E2E lookup" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E lookup" })).toBeVisible();
  await expect(page.getByText("In words it says: E2E bills")).toBeVisible();

  const dialog = page.getByRole("dialog");
  const main = page.locator("main");
  await page.getByRole("button", { name: "Add data object" }).click();
  const choice = dialog.getByLabel("Data object", { exact: true });
  if (await choice.count()) await choice.selectOption("new"); // without any data object there is nothing to choose from
  await dialog.getByRole("button", { name: "Create and add" }).click();
  await expect(dialog.getByText("Required")).toBeVisible();
  await dialog.getByLabel(/Name of the new/).fill("E2E Invoice");
  await dialog.getByLabel("Classification").selectOption("Restricted");
  await dialog.getByLabel(/Contains personal data/).check();
  await dialog.getByLabel("Which way").selectOption({ label: "E2E Shop gets it from E2E Billing" });
  await dialog.getByRole("button", { name: "Create and add" }).click();
  await expect(dialog).toBeHidden();
  await expect(main).toContainText(/E2E Shop\s*gets\s*E2E Invoice · Restricted, contains personal data\s*from\s*E2E Billing/);

  await page.getByRole("button", { name: "Change how E2E Invoice flows" }).click();
  await dialog.getByLabel("Which way").selectOption("Both ways");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(main).toContainText(/E2E Shop\s*and\s*E2E Billing\s*exchange\s*E2E Invoice/);
  await expectAccessible(page);

  await page.getByRole("button", { name: "Remove E2E Invoice from this interface" }).click();
  await page.mouse.move(0, 0); // off the button, which is checked in its normal colours
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No data objects yet")).toBeVisible();
});

test("the page of an interface shows how it runs in the chosen architecture state", async ({ page, request }) => {
  const runs = (app: string, asset: string, more: object) => create(request, "application-assets", { applicationId: id[app], assetId: id[asset], ...more });
  await page.goto(`/interfaces/${id.lookup}?mode=as-is`);
  await expect(page.getByText("Nobody has said yet where E2E Shop and E2E Billing run.")).toBeVisible();

  const old = await runs("E2E Billing", "e2e-old", { address: "https://billing.e2e.example", entryApplicationId: id["E2E Mailing"], architectureState: "As-Is" });
  await runs("E2E Billing", "e2e-new", { architectureState: "To-Be" });
  await page.reload();
  const prod = page.getByRole("region", { name: "Prod" });
  await page.getByRole("radio", { name: /As-Is/ }).click();
  await expect(prod.getByRole("listitem")).toHaveText([/E2E Shop.*Not recorded where it runs/, /E2E Mailing.*Stands in front of E2E Billing/, /^billing\.e2e\.example/, /E2E Billing.*On e2e-old, Berlin/]);
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect(prod.getByRole("listitem")).toHaveText([/E2E Shop/, /E2E Billing.*On e2e-new, Paris/]);
  // The move from one server to the other is no doubt about where it runs.
  await page.getByRole("radio", { name: /Delta/ }).click();
  await expect(prod.getByText(/On e2e-(old, BerlinLeaves \(As-Is\)|new, ParisPlanned \(To-Be\))/)).toHaveCount(2);
  await expect(page.getByText("Possible")).toHaveCount(0);
  await page.getByRole("radio", { name: /To-Be/ }).click();

  await runs("E2E Billing", "e2e-old", { environment: "Staging" });
  expect((await request.patch(`/api/application-assets/${old}`, { data: { architectureState: "Both" } })).ok()).toBe(true); // it stays after all
  await page.reload();
  await expect(prod.getByText("E2E Billing runs in 2 places here.")).toBeVisible();
  await expect(prod.getByText("Possible", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("region", { name: "Staging" }).getByText("Possible")).toHaveCount(0);
  await expectAccessible(page);
  await page.getByRole("radio", { name: /As-Is/ }).click();

  await page.goto(`/interfaces/${id.news}`);
  await expect(page.getByText("Nobody has said yet where E2E Shop runs.")).toBeVisible();
});

test("suggestions become data objects with their links in one step", async ({ page, request }) => {
  await page.goto("/data-objects");
  const card = page.locator("#suggestions");
  await card.getByRole("button", { name: /Show all/ }).click();
  await expect(card.getByRole("button", { name: "Tick at least one name" })).toBeDisabled();
  await card.getByLabel(/^E2E bills/).check();
  await card.getByLabel(/^E2E contacts/).check();
  const contacts = card.getByRole("listitem").filter({ hasText: "E2E contacts" });
  await contacts.getByLabel("Name").fill("E2E Person");
  await contacts.getByLabel("Classification").selectOption("Confidential");
  await contacts.getByLabel("Personal data").check();
  await card.getByRole("button", { name: "Add 2 data objects" }).click();
  await expect(page.getByText("2 data objects created, 3 links to interfaces added")).toBeVisible();
  await expect(card.getByLabel(/^E2E (bills|contacts)/), "the renamed one does not come back").toHaveCount(0);
  await expect(page.getByRole("row", { name: /E2E bills Internal No Not set 3 2/ })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("link", { name: "E2E Person", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E Person" })).toBeVisible();
  const check = page.getByRole("note").filter({ hasText: "Check this, because E2E Person contains personal data and is classified as Confidential" });
  await expect(check).toContainText("E2E Mailing through E2E news (REST/HTTPS)");
  await expect(check).not.toContainText("without encryption");
  await expect(page.locator("main h4").first()).toHaveText("Outside your own applications (SaaS)");
  await expectAccessible(page);

  // Internal data without people in it needs no second look, although it takes the same ways.
  const bills = (await rows(request, "data-objects")).find((row) => row.name === "E2E bills")!;
  await page.goto(`/data-objects/${bills.id}`);
  await expect(page.getByRole("heading", { name: "Who has it (3)" })).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);
  await request.patch(`/api/data-objects/${bills.id}`, { data: { classification: "Restricted" } });
  await page.reload();
  await expect(page.getByRole("note")).toContainText("without encryption: E2E lookup (HTTP)");
});

test("the list of interfaces filters by data and downloads what it shows", async ({ page, request }) => {
  await request.post("/api/data-objects/link", { data: { dataObjects: [{ name: "E2E Person", classification: "Confidential", personalData: true, interfaces: [{ id: id.news }] }, { name: "=E2E Price", interfaces: [{ id: id.lookup }] }] } });
  await page.goto("/interfaces?mode=as-is&q=e2e"); // the demo landscape has personal data as well
  const shown = page.locator("tbody tr");
  await page.getByLabel("Personal data only").check();
  await expect(shown).toHaveCount(1);
  await expect(shown).toContainText("E2E news");
  await page.getByLabel("Personal data only").uncheck();
  await page.getByLabel("Applications").selectOption("E2E Shop");
  await expect(shown).toHaveCount(2);
  await page.getByLabel("Classifications").selectOption("Internal");
  await expect(shown).toContainText("E2E lookup");
  await expect(page).toHaveURL(/application=E2E\+Shop&classification=Internal/);
  await page.reload();
  await expect(shown).toHaveCount(1);
  await page.getByLabel("Classifications").selectOption("");
  await page.getByLabel("Data objects").selectOption("=E2E Price");
  await expect(shown).toHaveCount(1);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^interfaces-\d{4}-\d\d-\d\d\.csv$/);
  const [header, line, ...others] = readFileSync(await download.path(), "utf8").trim().split(/\r?\n/);
  expect(header).toContain("sourceApplication,targetApplication,dataObjects");
  expect(line).toContain("E2E lookup,E2E Shop,E2E Billing,'=E2E Price,Internal,no");
  expect(others).toEqual([]);
  await request.delete(`/api/data-objects/${(await rows(request, "data-objects")).find((row) => row.name === "=E2E Price")!.id}`);
});

test("the pages of an interface and a data object fit a phone", async ({ page, request }) => {
  const long = `E2E ${"Verylongnamewithoutanyspace".repeat(3)}`;
  await request.post("/api/data-objects/link", { data: { dataObjects: [{ name: long, classification: "Restricted", personalData: true, interfaces: [{ id: id.news }, { id: id.lookup }] }] } });
  const object = (await rows(request, "data-objects")).find((row) => row.name === long)!;
  await request.patch(`/api/interfaces/${id.lookup}`, { data: { name: long, viaApplicationId: id["E2E Mailing"] } });
  await request.patch(`/api/applications/${id["E2E Billing"]}`, { data: { name: long } });
  await create(request, "application-assets", { applicationId: id["E2E Billing"], assetId: id["e2e-old"], address: `https://${"long-host-name-".repeat(4)}.example.com` });
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of [`/interfaces/${id.lookup}`, `/interfaces/${id.news}`, `/data-objects/${object.id}`, `/applications/${id["E2E Shop"]}`, "/interfaces", "/data-objects"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
  }
});
