import type { APIRequestContext, Page } from "@playwright/test";
import { expect, expectAccessible, test } from "./fixtures";

type Row = { id: string; name: string; position: number };
const rows = async (request: APIRequestContext, path: string): Promise<Row[]> => (await request.get(`/api/${path}`)).json();
async function create(request: APIRequestContext, path: string, data: object): Promise<string> {
  const response = await request.post(`/api/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).id;
}

const id: Record<string, string> = {};
test.beforeEach(async ({ request }) => {
  for (const [name, more] of Object.entries({ "E2E Shop": {}, "E2E Billing": {}, "E2E Mailing": { hostingModel: "SaaS" }, "E2E Portal": { architectureState: "To-Be" } })) id[name] = await create(request, "applications", { name, businessDomain: "E2E", ...more });
  const connect = async (name: string, source: string, target: string, objects: Record<string, string>) => {
    id[name] = await create(request, "interfaces", { name, sourceApplicationId: id[source], targetApplicationId: id[target] });
    for (const [object, direction] of Object.entries(objects)) await create(request, "interface-data-objects", { interfaceId: id[name], dataObjectId: id[object], direction });
  };
  id["E2E Order"] = await create(request, "data-objects", { name: "E2E Order" });
  id["E2E Customer"] = await create(request, "data-objects", { name: "E2E Customer", classification: "Confidential", personalData: true, leadingApplicationId: id["E2E Shop"] });
  await connect("E2E prices", "E2E Shop", "E2E Billing", { "E2E Order": "Target to source" });
  await connect("E2E news", "E2E Billing", "E2E Mailing", { "E2E Customer": "Source to target", "E2E Order": "Both ways" });
  await connect("E2E sync", "E2E Shop", "E2E Portal", { "E2E Customer": "Source to target" });
});
test.afterEach(async ({ request }) => {
  for (const path of ["views", "flows", "applications", "data-objects"]) for (const row of await rows(request, path)) if (/^e2e/i.test(row.name)) await request.delete(`/api/${path}/${row.id}`);
});

/** The steps as the list shows them, e.g. "2a Send it". */
const listed = (page: Page) => page.locator("li[id^=step-]").evaluateAll((items) => items.map((item) => [...item.querySelectorAll(".tabular, p.font-medium")].map((part) => part.textContent!.replace(/–.*/, "–").trim()).join(" ")));
const flowWith = async (request: APIRequestContext, name: string, steps: object[]) => {
  const flowId = await create(request, "flows", { name });
  for (const [index, step] of steps.entries()) await create(request, "flow-steps", { flowId, position: index + 1, ...step });
  return flowId;
};

test("a flow is named, gets its steps from the interfaces and is put in order", async ({ page, request }) => {
  const dialog = page.getByRole("dialog");
  await page.goto("/data-objects");
  await page.getByRole("link", { name: "Flows", exact: true }).click();
  await expect(page).toHaveURL(/\/flows(\?|$)/);
  await page.getByRole("button", { name: "New flow" }).click();
  await dialog.getByLabel(/^Name/).fill("E2E Customer orders");
  await dialog.getByLabel("What starts it?").fill("Somebody opens the shop");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Create and add steps" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E Customer orders" })).toBeVisible();
  await expect(page.getByText("Somebody opens the shop").first()).toBeVisible();

  // The interface knows what travels, and which way.
  await page.getByRole("button", { name: "Add the first step" }).click();
  await dialog.getByLabel(/^What happens/).fill("Something");
  await dialog.getByRole("button", { name: "Add step" }).click();
  await expect(dialog.getByText("Choose the interface the step goes over")).toBeVisible();
  await dialog.getByLabel(/^What happens/).clear();
  await dialog.getByLabel(/^Interface/).selectOption({ label: "E2E prices: E2E Shop → E2E Billing" });
  await expect(dialog.getByLabel("Data object")).toHaveValue(id["E2E Order"]);
  await expect(dialog.getByLabel("Which way does it go?")).toHaveValue("Target to source");
  await expect(dialog.getByLabel(/^What happens/)).toHaveValue("Get E2E Order from E2E Billing");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Add step" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => listed(page)).toEqual(["1 Get E2E Order from E2E Billing"]);

  // With several data objects the person chooses; those of the interface come first.
  await page.getByRole("button", { name: "Add step at the end" }).click();
  await dialog.getByLabel(/^Interface/).selectOption(id["E2E news"]);
  await expect(dialog.getByLabel("Data object").locator("optgroup").first().locator("option")).toHaveText(["E2E Customer · Confidential", "E2E Order · Internal"]);
  await dialog.getByLabel("Data object").selectOption(id["E2E Order"]);
  await expect(dialog.getByText("Over this interface E2E Order goes both ways.")).toBeVisible();
  await expect(dialog.getByLabel("Which way does it go?")).toHaveValue("Source to target");
  await dialog.getByLabel("Data object").selectOption(id["E2E Customer"]);
  await dialog.getByLabel(/^What happens/).fill("Send the news");
  await dialog.getByRole("button", { name: "Add step" }).click();
  await expect(page.getByRole("note")).toContainText("E2E Mailing: E2E Customer (Confidential, personal data) in step 2 through E2E news");

  // Between the two, inside an application. It starts where the step before ends.
  await page.getByRole("button", { name: "Add a step here, before “Send the news”" }).click();
  await dialog.getByLabel("Where does it happen?").selectOption({ label: "Inside an application" });
  await expect(dialog.getByLabel(/^Application/)).toHaveValue(id["E2E Shop"]);
  await dialog.getByLabel(/^What happens/).fill("Check the price");
  await dialog.getByRole("button", { name: "Add step" }).click();
  await expect.poll(() => listed(page)).toEqual(["1 Get E2E Order from E2E Billing", "2 Check the price", "3 Send the news"]);

  // Several clicks in a row add up, and the button stays where the person is.
  const down = page.getByRole("button", { name: "Move “Get E2E Order from E2E Billing” down" });
  await down.click();
  await down.click();
  await expect.poll(() => listed(page)).toEqual(["1 Check the price", "2 Send the news", "3 Get E2E Order from E2E Billing"]);
  const up = page.getByRole("button", { name: "Move “Get E2E Order from E2E Billing” up" });
  await up.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => listed(page)).toEqual(["1 Check the price", "2 Get E2E Order from E2E Billing", "3 Send the news"]);
  await expect(up).toBeFocused();
  await page.getByLabel("When “Send the news” starts").selectOption("at the same time");
  await expect.poll(() => listed(page)).toEqual(["1 Check the price", "2a Get E2E Order from E2E Billing", "2b Send the news"]);
  const flowId = page.url().split("/").at(-1);
  const stored = async () => (await rows(request, `flow-steps?flowId=${flowId}`)).map((step) => `${step.position} ${step.name}`).sort();
  await expect.poll(stored).toEqual(["1 Check the price", "2 Get E2E Order from E2E Billing", "2 Send the news"]);
  await page.reload();
  expect(await listed(page)).toEqual(["1 Check the price", "2a Get E2E Order from E2E Billing", "2b Send the news"]);
  await expect(page.locator("main")).toContainText(/Position\s*from\s*3\s*to\s*2/);
  await page.getByRole("heading", { level: 1 }).hover(); // off the buttons, which are checked in their normal colours
  await expectAccessible(page);

  await page.getByRole("button", { name: "Change “Check the price”" }).click();
  await expect(dialog.getByLabel("Where does it happen?")).toHaveValue("application");
  await dialog.getByLabel("Notes").fill("E2E only on Mondays");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator("li[id^=step-]").first()).toContainText("E2E only on Mondays");
  await page.getByRole("button", { name: "Remove step “Check the price”" }).click();
  await expect(dialog).toContainText("The application stays.");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => listed(page)).toEqual(["1a Get E2E Order from E2E Billing", "1b Send the news"]);

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toContainText("Its 2 steps are deleted as well. The interfaces, applications and data objects stay.");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/flows(\?|$)/);
  await expect(page.getByRole("link", { name: "E2E Customer orders" })).toHaveCount(0);
});

test("a flow says what the chosen architecture state does not have", async ({ page, request }) => {
  const flowId = await flowWith(request, "E2E Data for the portal", [
    { name: "E2E enter", applicationId: id["E2E Shop"] },
    { name: "E2E pass on", interfaceId: id["E2E sync"], dataObjectId: id["E2E Customer"] },
  ]);
  await page.goto(`/flows/${flowId}`);
  await page.getByRole("radio", { name: /As-Is/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "E2E pass on: E2E Portal exists only in the To-Be state" })).toBeVisible();
  expect(await listed(page)).toEqual(["1 E2E enter", "– E2E pass on"]);
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect.poll(() => listed(page)).toEqual(["1 E2E enter", "2 E2E pass on"]);
  await expect(page.getByText("exists only in the To-Be state")).toHaveCount(0);

  await page.goto("/flows?q=e2e&mode=as-is");
  const card = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "E2E Data for the portal" }) });
  await expect(card).toContainText("1 step");
  await expect(card).toContainText("1 more, not in this architecture state");
  await expect(card.getByText("Personal data")).toHaveCount(0);
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect(card).toContainText("Personal data");
  await expect(card.getByRole("listitem").filter({ hasText: /^E2E / })).toHaveText(["E2E Shop", "E2E Portal"]);
  await expectAccessible(page);
});

test("a new step goes to the end, also when the page does not know the latest ones, and says when it replaces another one", async ({ page, request }) => {
  const flowId = await flowWith(request, "E2E Two people", [{ name: "E2E A", applicationId: id["E2E Shop"] }, { name: "E2E B", applicationId: id["E2E Shop"] }]);
  await page.goto(`/flows/${flowId}`);
  expect(await listed(page)).toEqual(["1 E2E A", "2 E2E B"]);
  // Somebody else is faster.
  for (const name of ["E2E C", "E2E D"]) await create(request, "flow-steps", { flowId, name, applicationId: id["E2E Shop"] });
  const dialog = page.getByRole("dialog");
  const add = async (button: string, name: string, over: string) => {
    await page.getByRole("button", { name: button }).click();
    await dialog.getByLabel(/^Interface/).selectOption(id[over]);
    await dialog.getByLabel(/^What happens/).fill(name);
  };
  await add("Add step at the end", "E2E last", "E2E prices");
  await expect(dialog.getByText("is only planned")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Add step" }).click();
  await expect.poll(() => listed(page)).toEqual(["1 E2E A", "2 E2E B", "3 E2E C", "4 E2E D", "5 E2E last"]);

  await add("Add step at the end", "E2E planned", "E2E sync");
  await expect(dialog.getByText(/^E2E Portal is only planned\. Does this step replace one of today\?/)).toBeVisible();
  await expectAccessible(page);
  await dialog.getByLabel("Where does it happen?").selectOption({ label: "Inside an application" });
  await expect(dialog.getByText("is only planned")).toHaveCount(0);
  await dialog.getByLabel(/^Application/).selectOption(id["E2E Portal"]);
  await expect(dialog.getByText(/^E2E Portal is only planned/)).toBeVisible();
});

test("a flow between an application of today and a planned one exists only in the delta view, and says so", async ({ page, request }) => {
  id["E2E Old"] = await create(request, "applications", { name: "E2E Old", businessDomain: "E2E", architectureState: "As-Is" });
  const move = await create(request, "interfaces", { name: "E2E move", sourceApplicationId: id["E2E Old"], targetApplicationId: id["E2E Portal"] });
  const flowId = await flowWith(request, "E2E Move the customers", [{ name: "E2E copy all", interfaceId: move }]);
  const nothing = "None of its steps exists in this architecture state. Choose Delta in the switch at the top to see both states together.";
  await page.goto("/flows?q=e2e&mode=as-is");
  const card = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "E2E Move the customers" }) });
  await expect(card).toContainText(nothing);
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect(page).toHaveURL(/mode=to-be/);
  await expect(card).toContainText(nothing);

  await page.goto(`/flows/${flowId}`);
  await page.getByRole("radio", { name: /As-Is/ }).click();
  await expect(page.getByText(nothing), "above the picture, and where it says what the flow touches").toHaveCount(2);
  await expect(page.getByText("Nothing yet.")).toHaveCount(0);
  await page.getByRole("radio", { name: /Delta/ }).click();
  await expect.poll(() => listed(page)).toEqual(["1 E2E copy all"]);
  await expect(page.getByText(nothing)).toHaveCount(0);
});

test("steps at the same time stay where they were put, so that a wrong choice can be taken back", async ({ page, request }) => {
  const flowId = await flowWith(request, "E2E Order", ["E2E a", "E2E b", "E2E c"].map((name) => ({ name, applicationId: id["E2E Shop"] })));
  const stored = async () => (await rows(request, `flow-steps?flowId=${flowId}`)).map((step) => `${step.position} ${step.name}`).sort();
  const [a, b, c] = (await rows(request, `flow-steps?flowId=${flowId}`)).sort((x, y) => x.position - y.position).map((step) => step.id);
  expect((await request.post(`/api/flows/${flowId}/order`, { data: { steps: [[c], [a], [b]] } })).ok()).toBe(true);
  await page.goto(`/flows/${flowId}`);
  const when = page.getByLabel("When “E2E a” starts");
  await when.focus();
  await when.selectOption("at the same time");
  // The history comes with the stored steps: what is on the screen now is what they look like.
  await expect(page.locator("main")).toContainText(/Position\s*from\s*3\s*to\s*2/);
  expect(await listed(page)).toEqual(["1a E2E c", "1b E2E a", "2 E2E b"]);
  expect(await stored()).toEqual(["1 E2E a", "1 E2E c", "2 E2E b"]);
  await expect(when).toBeFocused();
  await when.selectOption("then");
  await expect.poll(() => listed(page)).toEqual(["1 E2E c", "2 E2E a", "3 E2E b"]);
  await expect.poll(stored).toEqual(["1 E2E c", "2 E2E a", "3 E2E b"]);
});

test("a filter stays visible and can be cleared when the other architecture state has nothing for it", async ({ page, request }) => {
  await flowWith(request, "E2E Data for the portal", [{ name: "E2E enter", applicationId: id["E2E Shop"] }, { name: "E2E pass on", interfaceId: id["E2E sync"], dataObjectId: id["E2E Customer"] }]);
  const filter = page.getByLabel("Applications", { exact: true });
  const shows = { named: page.getByRole("link", { name: "E2E Data for the portal" }), ways: page.getByRole("link", { name: "E2E Customer", exact: true }) };
  for (const view of ["named", "ways"] as const) {
    await page.goto(`/flows?mode=to-be&q=e2e&view=${view}`);
    await filter.selectOption("E2E Portal");
    await expect(shows[view].first()).toBeVisible();
    await page.getByRole("radio", { name: /As-Is/ }).click();
    await expect(page.getByText(view === "named" ? "No flows match" : "No data object matches")).toBeVisible();
    await expect(filter).toHaveValue("E2E Portal");
    await filter.selectOption({ label: "All applications" });
    await expect(shows[view].first()).toBeVisible();
  }
});

test("a printed flow names its applications on every page, and a way is not cut in two", async ({ page, request }) => {
  const flowId = await flowWith(request, "E2E News", [{ name: "E2E send it out", interfaceId: id["E2E news"] }]);
  await page.emulateMedia({ media: "print" });
  await page.goto(`/flows/${flowId}`);
  // Only the head of a table is repeated.
  const head = page.getByRole("list", { name: /^Applications, in the order/ }).locator("..");
  await expect(head).toHaveCSS("display", "table-header-group");
  await expect(head).toHaveCSS("break-inside", "avoid");
  await expect(head.locator("..")).toHaveCSS("display", "table");
  await page.goto("/flows?view=ways&mode=as-is&q=e2e");
  const card = page.locator("main div").filter({ has: page.getByRole("heading", { name: "E2E Customer" }) }).filter({ has: page.getByRole("list", { name: "Connections" }) });
  await expect(card.last()).toHaveCSS("break-inside", "avoid");
});

test("the list finds flows by their steps, keeps filters in the address and can be saved as a view", async ({ page, request }) => {
  await flowWith(request, "E2E News", [{ name: "E2E send it out", interfaceId: id["E2E news"], dataObjectId: id["E2E Customer"] }]);
  await flowWith(request, "E2E Stocktaking", [{ name: "E2E count", applicationId: id["E2E Shop"] }]);
  const names = page.getByRole("heading", { level: 3 }).filter({ hasText: "E2E" });
  await page.goto("/flows?mode=as-is&q=e2e");
  await expect(names).toHaveText(["E2E News", "E2E Stocktaking"]);
  await page.getByLabel("Search", { exact: true }).fill("e2e send");
  await expect(names).toHaveText(["E2E News"]);
  await page.getByLabel("Search", { exact: true }).fill("e2e");
  await page.getByLabel("Only what goes outside").check();
  await expect(names).toHaveText(["E2E News"]);
  await expect(page).toHaveURL(/outside=1/);
  await page.getByLabel("Only what goes outside").uncheck();
  await page.getByLabel("Applications", { exact: true }).selectOption("E2E Shop");
  await expect(names).toHaveText(["E2E Stocktaking"]);
  await page.reload();
  await expect(names).toHaveText(["E2E Stocktaking"]);
  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("menuitem", { name: /Save this view/ }).click();
  await page.getByLabel("Name").fill("E2E Shop flows");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.goto("/flows?mode=as-is&q=e2e");
  await expect(names).toHaveText(["E2E News", "E2E Stocktaking"]);
  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("menuitem", { name: "E2E Shop flows", exact: true }).click();
  await expect(names).toHaveText(["E2E Stocktaking"]);

  // The ways have filters of their own.
  await page.getByRole("radio", { name: "Ways of the data objects" }).click();
  await expect(page).toHaveURL(/view=ways/);
  await expect(page).not.toHaveURL(/application=/);
  await expect(page.locator("main").getByText(/E2E Customer/).first()).toBeVisible();
  await page.getByRole("radio", { name: "Named flows" }).click();
  await expect(names).toHaveText(["E2E News", "E2E Stocktaking"]);
});

test("interfaces, applications and the search lead to the flows, and a delete says what they lose", async ({ page, request }) => {
  await flowWith(request, "E2E News", [
    { name: "E2E collect addresses", applicationId: id["E2E Billing"], dataObjectId: id["E2E Customer"] },
    { name: "E2E send it out", interfaceId: id["E2E news"], dataObjectId: id["E2E Customer"] },
  ]);
  const dialog = page.getByRole("dialog");
  await page.goto(`/interfaces/${id["E2E prices"]}`);
  await expect(page.getByText("Flows through it")).toHaveCount(0);
  await page.goto(`/interfaces/${id["E2E news"]}`);
  await expect(page.getByText("Flows through it (1)")).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toContainText("1 step of named flows goes over it and is deleted, too.");
  await page.goto(`/applications/${id["E2E Billing"]}`);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toContainText("2 steps of named flows go through it and are deleted, too.");
  await page.goto(`/data-objects/${id["E2E Customer"]}`);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toContainText("2 steps of named flows stay, too, but no longer name it.");

  await page.goto(`/applications/${id["E2E Billing"]}`);
  await expect(page.getByRole("link", { name: "E2E collect addresses" })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("e2e send it");
  await page.getByRole("option", { name: /E2E send it out/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E News" })).toBeVisible();
  await expect(page.locator("li[id^=step-]").filter({ hasText: "E2E send it out" })).toBeInViewport();
});

test("the way of a data object becomes a flow to put in order", async ({ page }) => {
  await page.goto(`/data-objects/${id["E2E Customer"]}`);
  await page.getByRole("radio", { name: /As-Is/ }).click();
  await page.getByRole("button", { name: "Make a flow from this" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^Name/).fill("E2E Customer data");
  await dialog.getByRole("button", { name: "Create with these steps" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E Customer data" })).toBeVisible();
  // Not the interface to the portal, which is only planned.
  await expect.poll(() => listed(page)).toEqual(["1 Send E2E Customer to E2E Mailing"]);
});

test("the pages of flows fit a phone", async ({ page, request }) => {
  const long = "E2E Übergabe der bestätigten Termine an die Terminverwaltungsgemeinschaft";
  const flowId = await flowWith(request, long, [{ name: "E2E enter", applicationId: id["E2E Shop"] }, { name: long, interfaceId: id["E2E news"], dataObjectId: id["E2E Customer"], notes: long }]);
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of ["/flows", "/flows?view=ways", `/flows/${flowId}`]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
  }
});

test("the impact analysis names the flows that stop, and leads to them", async ({ page, request }) => {
  await page.goto(`/applications/${(await rows(request, "applications")).find((a) => a.name === "Integration Hub (BizTalk)")!.id}`);
  const stop = page.getByText("Flows that stop").locator("..");
  await expect(stop.getByRole("listitem")).toHaveText([/^Goods to the customer.*needs Integration Hub \(BizTalk\)/]);
  await expect(page.getByText("Flows that may be affected").locator("..").getByRole("listitem")).toHaveText([/^Invoice to payment.*needs SAP ECC 6\.0/, /^New employee starts.*needs SAP ECC 6\.0/]);
  await expectAccessible(page);
  await stop.getByRole("link", { name: "Goods to the customer" }).click();
  await expect(page.getByRole("heading", { name: "Goods to the customer", level: 1 })).toBeVisible();
});

test("many flows that stop do not hide those that only may be affected, and are counted on their own", async ({ page, request }) => {
  const hub = (await rows(request, "applications")).find((a) => a.name === "Integration Hub (BizTalk)")!.id;
  const added = [];
  for (let i = 1; i <= 9; i++) added.push(await flowWith(request, `E2E stop ${i}`, [{ name: "E2E pass on", applicationId: hub }]));
  await page.goto(`/applications/${hub}?mode=as-is`);
  const stop = page.getByText("Flows that stop").locator("..");
  await expect(stop.getByRole("listitem")).toHaveCount(8);
  await expect(page.getByText("Flows that may be affected").locator("..").getByRole("listitem")).toHaveCount(2);
  await stop.getByRole("button", { name: "Show all 10 flows that stop" }).click();
  await expect(stop.getByRole("listitem")).toHaveCount(10);
  for (const flowId of added) await request.delete(`/api/flows/${flowId}`);
});

test("in the delta view a planned step and the one it replaces are not at the same time, and have numbers of their own", async ({ page, request }) => {
  await page.goto(`/applications/${(await rows(request, "applications")).find((a) => a.name === "SAP ECC 6.0")!.id}`);
  const stop = page.getByText("Flows that stop").locator("..").getByRole("listitem").filter({ hasText: "Invoice to payment" });
  await page.getByRole("radio", { name: /As-Is/ }).click();
  await expect(stop).toContainText("Step 2, “Post the invoice”, needs SAP ECC 6.0");
  await page.getByRole("radio", { name: /Delta/ }).click();
  await expect(stop, "the flow calls it 2a or 2b there").toContainText(/^Invoice to payment“Post the invoice” needs SAP ECC 6\.0/);

  await stop.getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Invoice to payment", level: 1 })).toBeVisible();
  const joined = page.getByRole("list", { name: "Steps" }).getByRole("listitem").filter({ hasText: "2a" });
  await expect(joined.first()).toContainText(/^One replaces the other.*2a.*Post the invoice.*2b.*Post the invoice/);
  await expect(page.getByText("At the same time", { exact: true })).toHaveCount(0);
});

test("the ways of the data objects can be searched, and only what goes outside shown", async ({ page }) => {
  await page.goto("/flows?view=ways&mode=as-is");
  await expect(page.getByRole("link", { name: "Employee", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Stock level", exact: true }).first()).toBeVisible();
  await page.getByLabel(/Only what goes outside/).check();
  await expect(page).toHaveURL(/outside=1/);
  await expect(page.getByRole("link", { name: "Stock level", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Employee", exact: true }).first()).toBeVisible();
  await expectAccessible(page);
});
