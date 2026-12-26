import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const shown = async (page: Page) => Number(/Showing (\d+)/.exec((await page.getByText(/^Showing \d+ of/).textContent())!)![1]);

test("filters, sorting and mode are part of the address", async ({ page, context }) => {
  await page.goto("/applications");
  await page.getByRole("radio", { name: /Delta/ }).click();
  await page.getByLabel("Criticalities").selectOption("Tier 1");
  await page.getByRole("textbox", { name: "Search" }).pressSequentially("sap");
  await page.getByRole("button", { name: "Risk", exact: true }).click();
  await expect(page).toHaveURL(/mode=delta/);
  await expect(page).toHaveURL(/criticality=Tier\+1/);
  await expect(page).toHaveURL(/q=sap/);
  await expect(page).toHaveURL(/sort=risk/);
  const names = () => page.locator("tbody a").allTextContents();
  const before = await names();
  expect(before.length).toBeGreaterThan(0);

  // Reload, a look at a record and back, and another person's browser show the same.
  await page.reload();
  expect(await names()).toEqual(before);
  await page.locator("tbody a").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(before[0]);
  await page.goBack();
  await expect.poll(names).toEqual(before);
  const other = await context.browser()!.newContext();
  const guest = await other.newPage();
  await guest.goto(page.url());
  expect(await guest.locator("tbody a").allTextContents()).toEqual(before);
  await guest.getByRole("link", { name: "Technologies & EOL" }).first().click();
  await expect(guest.getByRole("radio", { name: /As-Is/ }), "their own choice stays").toHaveAttribute("aria-checked", "true");
  await other.close();
});

test("the landscape map and the timeline keep their settings", async ({ page }) => {
  await page.goto("/landscape?color=risk&technologies=1&highRisk=1");
  await expect(page.getByLabel("Colour by")).toHaveValue("risk");
  await expect(page.getByLabel("High risk only")).toBeChecked();
  await page.locator(".react-flow__node").first().click();
  await expect(page).toHaveURL(/selected=app/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Close details" })).toBeVisible();

  await page.goto("/technologies/timeline");
  await page.getByLabel("IT assets").check();
  await page.getByLabel("Support dates").selectOption("Past");
  await expect(page).toHaveURL(/support=Past/);
  await page.reload();
  await expect(page.getByLabel("IT assets")).toBeChecked();
  await expect(page.getByLabel("Support dates")).toHaveValue("Past");
});

test("figures on the dashboard open lists with exactly these records", async ({ page }) => {
  const { kpis, radar } = await (await page.request.get("/api/dashboard")).json();
  for (const [link, count] of [
    [/^Active applications/, kpis.activeApplications],
    [/^High-risk dependencies/, kpis.applicationsAtRisk],
    [/^View all/, radar.length],
    [/^Retired$/, 1],
  ] as [RegExp, number][]) {
    await page.goto("/");
    await page.locator("main").getByRole("link", { name: link }).click();
    await expect.poll(() => shown(page), String(link)).toBe(count);
  }
  await page.goto("/");
  const delta = Number(await page.getByRole("link", { name: "Decommissioned" }).locator("xpath=following-sibling::span").textContent());
  await page.getByRole("link", { name: "Decommissioned" }).click();
  await expect.poll(() => shown(page)).toBe(delta);
});

test("search finds records with the keyboard only", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Search" })).toBeVisible();
  for (const [query, group, heading] of [
    ["siebel", "Applications", "Siebel CRM"],
    ["kubernetes 1.34", "Technologies", "Kubernetes 1.34"],
    ["legacy crm rep", "Initiatives", "Legacy CRM Replacement"],
  ]) {
    await page.keyboard.press("Control+k");
    const box = page.getByRole("combobox", { name: "Search and commands" });
    await expect(box).toBeFocused();
    await box.pressSequentially(query);
    await expect(page.getByRole("option").first()).toContainText(heading);
    await expect(page.getByRole("listbox").getByText(group, { exact: true })).toBeVisible();
    await expect(page.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
  // Commands: pages and the architecture state.
  await page.keyboard.press("Control+k");
  await page.keyboard.type("landscape");
  await expect(page.getByRole("option", { name: "Landscape Map" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  while ((await page.locator('[role=option][aria-selected=true]').textContent()) !== "Landscape Map") await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/landscape/);
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Search and commands" })).toBeHidden();
});

test("a view can be saved, opened and deleted", async ({ page }) => {
  await page.goto("/applications?mode=delta&criticality=Tier+1");
  const count = await shown(page);
  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("menuitem", { name: /Save this view/ }).click();
  await page.getByLabel("Name").fill("Tier 1 only");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await page.goto("/applications?mode=as-is");
  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("menuitem", { name: "Tier 1 only", exact: true }).click();
  await expect(page).toHaveURL(/criticality=Tier\+1/);
  await expect.poll(() => shown(page)).toBe(count);
  await expect(page.getByRole("radio", { name: /Delta/ })).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("menuitem", { name: "Delete view Tier 1 only" }).click();
  await expect(page.getByText('View "Tier 1 only" deleted')).toBeVisible();
  await page.getByRole("button", { name: "Views" }).click();
  await expect(page.getByText("No saved views on this page yet.")).toBeVisible();
});

test("completing an initiative asks what changes with it", async ({ page }) => {
  await page.goto("/transformations");
  await page.getByRole("link", { name: "Legacy CRM Replacement" }).first().click();
  await page.getByRole("button", { name: "Complete", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Siebel CRM is retired")).toBeChecked();
  const apply = dialog.getByRole("button", { name: /Complete and apply (\d+)/ });
  const total = Number(/\d+/.exec((await apply.textContent())!)![0]);
  await dialog.getByLabel("Siebel CRM is retired").uncheck();
  await dialog.getByRole("button", { name: `Complete and apply ${total - 1}` }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Update landscape" }).click();
  await expect(dialog.getByLabel("Siebel CRM is retired")).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toHaveCount(1);
});

test("long typing changes the address rarely, and a click right after it is not lost", async ({ page }) => {
  await page.goto("/applications?mode=as-is");
  await page.evaluate(() => {
    const original = window.history.replaceState;
    (window as unknown as { writes: number }).writes = 0;
    window.history.replaceState = function (...args) {
      (window as unknown as { writes: number }).writes++;
      return original.apply(this, args);
    };
  });
  const search = page.getByRole("textbox", { name: "Search" });
  for (let i = 0; i < 6; i++) {
    await search.pressSequentially("siebel crm", { delay: 5 });
    if (i < 5) for (let n = 0; n < 10; n++) await search.press("Backspace");
  }
  await page.getByRole("link", { name: "Siebel CRM" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Siebel CRM" })).toBeVisible();
  const writes = await page.evaluate(() => (window as unknown as { writes: number }).writes);
  expect(writes, "110 key presses").toBeLessThan(40);
  await page.goBack();
  await expect(search).toHaveValue("siebel crm");
  await expect(page).toHaveURL(/q=siebel\+crm/);
});

test("going back returns to a page that was opened directly", async ({ page }) => {
  for (const [path, link] of [["/applications", "Siebel CRM"], ["/applications?q=siebel", "Siebel CRM"], ["/capabilities", "Freight Billing"]]) {
    await page.goto(path);
    const heading = await page.getByRole("heading", { level: 1 }).textContent();
    await expect(page).toHaveURL(/mode=as-is/);
    await page.locator("main").getByRole("link", { name: link, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: link })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: heading! })).toBeVisible();
  }
  // The parameter stays on the pages it belongs to.
  await page.goto("/settings/history");
  await page.getByRole("link", { name: "Applications", exact: true }).first().click();
  await expect(page).toHaveURL(/\/applications\?mode=as-is$/);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/\/settings\/history$/);
});

test("search opens what the text says, however fast Enter comes", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Search" })).toBeVisible();
  await page.keyboard.press("Control+k");
  const box = page.getByRole("combobox", { name: "Search and commands" });
  await box.fill("sap ecc");
  await expect(page.getByRole("option").first()).toContainText("SAP ECC 6.0");
  await box.fill("Payroll Engine");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Payroll Engine" })).toBeVisible();
  await page.keyboard.press("Control+k");
  await box.fill("roadmap nobody has, or dark theme".slice(-10));
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveClass(/dark/);
});

test("unknown values in the address do not break a page", async ({ page }) => {
  for (const path of ["/capabilities?coverage=foo&risk=constructor&color=x", "/applications?risk=constructor&lifecycle=toString&change=x&sort=nope", "/technologies/timeline?support=valueOf&range=x&show=y", "/landscape?lifecycle=x&color=x&selected=app:nobody"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
  }
});

test("typing a filter right after saving loads the page once more", async ({ page }) => {
  // Under load, a change of the address made Next.js drop the new data in about one of five cases. That
  // cannot be provoked reliably, so this looks for the repeated request that makes up for it.
  await page.goto("/applications?mode=as-is");
  let loads = 0;
  page.on("request", (request) => {
    const headers = request.headers();
    if (headers.rsc && !headers["next-router-prefetch"] && new URL(request.url()).pathname === "/applications") loads++;
  });
  await page.getByRole("button", { name: "New application" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Slow line");
  await dialog.getByLabel("Business domain").fill("Sales & CRM");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("textbox", { name: "Search" }).pressSequentially("slow line", { delay: 30 });
  await expect(page.getByRole("link", { name: "Slow line" })).toBeVisible();
  await expect(page).toHaveURL(/q=slow\+line/);
  await expect.poll(() => loads).toBe(2);
  await page.waitForTimeout(1_000);
  expect(loads, "and then it is quiet").toBe(2);
});
