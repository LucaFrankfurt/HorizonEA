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

test("the page of an interface says at which end it is open what answers", async ({ page, request }) => {
  const runs = (app: string, asset: string, more: object = {}) => create(request, "application-assets", { applicationId: id[app], assetId: id[asset], ...more });
  const region = (name: string) => page.getByRole("region", { name });
  await test.step("a staging copy calls something that is only known in production", async () => {
    await runs("E2E Shop", "e2e-old");
    await runs("E2E Shop", "e2e-old", { environment: "Staging" });
    await runs("E2E Billing", "e2e-new");
    await page.goto(`/interfaces/${id.lookup}?mode=as-is`);
    await expect(region("Staging").getByRole("listitem")).toHaveText([/^E2E ShopOn e2e-old, Berlin$/, /^E2E BillingPossibleOnly known in Prod$/]);
    await expect(region("Staging")).toContainText("E2E Billing is not known to run in Staging, so nobody can say what answers there.");
    await expect(region("Staging")).not.toContainText("places here");
    await expect(region("Prod")).not.toContainText("Possible");
  });

  await test.step("a second place that is only planned makes nothing uncertain today", async () => {
    await runs("E2E Billing", "e2e-old", { architectureState: "To-Be" });
    await page.reload();
    await expect(region("Prod").getByRole("listitem")).toHaveText([/^E2E Shop/, /^E2E BillingOn e2e-new, Paris$/]);
    await expect(region("Prod")).not.toContainText("places here");
    await page.getByRole("radio", { name: /To-Be/ }).click();
    await expect(region("Prod")).toContainText("E2E Billing runs in 2 places here.");
    await page.getByRole("radio", { name: /As-Is/ }).click();
  });

  await test.step("the owner of a database answers, not its reader", async () => {
    await runs("E2E Shop", "e2e-new", { environment: "Prod" });
    await request.patch(`/api/interfaces/${id.lookup}`, { data: { integrationPattern: "Database Integration" } });
    await page.reload();
    await expect(region("Prod").getByRole("listitem")).toHaveText([/^E2E ShopPossibleOn e2e-/, /^E2E BillingOn e2e-new, Paris$/]);
    await expect(region("Prod")).toContainText("E2E Shop runs in 2 places here.");
  });
});

test("the page of an interface does not ask for a place that is recorded for the other architecture state", async ({ page, request }) => {
  await create(request, "application-assets", { applicationId: id["E2E Billing"], assetId: id["e2e-new"], architectureState: "To-Be" });
  const card = page.locator("main");
  await page.goto(`/interfaces/${id.lookup}?mode=as-is`);
  await expect(card).toContainText("Where E2E Billing runs is recorded for the other architecture state only. Use the switch at the top to see it.");
  await expect(card).not.toContainText("Nobody has said yet");
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect(page.getByRole("region", { name: "Prod" })).toContainText("On e2e-new, Paris");
  // An interface of one state does not follow the switch.
  await request.patch(`/api/interfaces/${id.lookup}`, { data: { architectureState: "As-Is" } });
  await page.reload();
  await expect(card).toContainText("This interface is part of the As-Is state. On the page of the application you can add where it runs there.");
});

test("a data object that is on the interface already is not added again", async ({ page, request }) => {
  const link = (name: string, interfaceId: string) => request.post("/api/data-objects/link", { data: { dataObjects: [{ name, interfaces: [{ id: interfaceId }] }] } });
  await link("E2E Stock", id.lookup);
  await link("E2E Employee", id.news);
  const dialog = page.getByRole("dialog");
  await page.goto(`/interfaces/${id.lookup}`);
  await page.getByRole("button", { name: "Add data object" }).click();
  const choice = dialog.getByLabel("Data object", { exact: true });
  await choice.selectOption("new");
  await dialog.getByLabel(/Name of the new/).fill("e2e stock");
  await dialog.getByLabel("Which way").selectOption("Both ways");
  await dialog.getByLabel("Notes").fill("only what is on sale");
  await dialog.getByRole("button", { name: "Create and add" }).click();
  await expect(page.getByText("e2e stock is on this interface already, so nothing was changed.")).toBeVisible();
  await expect(dialog.getByLabel("Notes"), "what was entered stays").toHaveValue("only what is on sale");

  // Somebody else adds the same one while the dialog is open.
  await choice.selectOption({ label: "E2E Employee · Internal" });
  await link("E2E Employee", id.lookup);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("This interface already carries this data object. Change that entry instead, e.g. its direction")).toBeVisible();
  await expect(dialog).toBeHidden();
  const entry = page.getByTitle("Change how E2E Employee flows"); // no role, which nothing behind an open dialog has
  await expect(entry).toBeVisible();

  // Without the entry the data object can be chosen again, but nobody has asked for the dialog.
  await page.getByRole("button", { name: "Remove E2E Employee from this interface" }).click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(entry).toHaveCount(0);
  await expect(dialog).toHaveCount(0);

  await link("E2E Employee", id.lookup);
  await page.reload();
  await expect(entry).toBeVisible();
  await page.getByRole("button", { name: "Add data object" }).click();
  await expect(dialog.getByLabel("Data object", { exact: true }).getByRole("option", { name: /E2E Employee/ })).toHaveCount(0);
});

test("the list of data objects follows the architecture state", async ({ page, request }) => {
  await request.patch(`/api/interfaces/${id.lookup}`, { data: { architectureState: "As-Is" } });
  const next = await create(request, "interfaces", { name: "E2E next", sourceApplicationId: id["E2E Shop"], targetApplicationId: id["E2E Mailing"], architectureState: "To-Be" });
  const old = await create(request, "applications", { name: "E2E Old CRM", businessDomain: "E2E", architectureState: "As-Is" });
  await request.post("/api/data-objects/link", { data: { dataObjects: [{ name: "E2E Contact", interfaces: [{ id: id.lookup }, { id: id.news }] }, { name: "E2E Price", interfaces: [{ id: id.news }, { id: next }] }, { name: "E2E Receipt", interfaces: [{ id: id.lookup }] }] } });
  const receipt = (await rows(request, "data-objects")).find((row) => row.name === "E2E Receipt")!;
  await request.patch(`/api/data-objects/${receipt.id}`, { data: { leadingApplicationId: old } });

  const shown = page.locator("tbody tr");
  await page.goto("/data-objects?mode=as-is&q=e2e&sort=interfaces");
  await expect(shown).toHaveText([/^E2E Contact.*2$/, /^E2E Price.*1$/, /^E2E Receipt.*E2E Old CRM31$/]);
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect(shown).toHaveText([/^E2E Price.*2$/, /^E2E Contact.*1$/, /^E2E Receipt.*E2E Old CRMOnly in the As-Is state00$/]);

  await page.goto(`/data-objects/${receipt.id}?mode=to-be`);
  const main = page.locator("main");
  await expect(main).toContainText("The leading application, E2E Old CRM, exists only in the other architecture state.");
  await expect(page.getByRole("heading", { name: /^Who has it/ })).toHaveText("Who has it");
  await page.getByRole("radio", { name: /As-Is/ }).click();
  await expect(page.getByRole("heading", { name: "Who has it (3)" })).toBeVisible();
  await expect(main).not.toContainText("other architecture state");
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
