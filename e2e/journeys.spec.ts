import { expect, test } from "./fixtures";

test("the dashboard shows the figures of the demo landscape", async ({ page }) => {
  await page.goto("/");
  const dashboard = await (await page.request.get("/api/dashboard")).json();
  for (const [label, value] of [["Active applications", dashboard.kpis.activeApplications], ["High-risk dependencies", dashboard.kpis.highRiskDependencies]]) {
    await expect(page.locator("main a, main div").filter({ hasText: new RegExp(`^${label}\\s*${value}`) }).first()).toBeVisible();
  }
});

test("an application can be created, edited and deleted", async ({ page }) => {
  await page.goto("/applications");
  await page.getByRole("button", { name: "New application" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog.getByText("Required").first()).toBeVisible();
  await dialog.getByLabel("Name").fill("E2E Pricing");
  await dialog.getByLabel("Business domain").fill("Sales & CRM");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();

  await page.getByPlaceholder(/Search/).first().fill("E2E Pricing");
  await page.getByRole("link", { name: "E2E Pricing" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E Pricing" })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  await dialog.getByLabel("Owner / team").fill("Team E2E");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Team E2E").first()).toBeVisible();

  await page.getByRole("button", { name: "Delete", exact: true }).first().click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/applications(\?mode=as-is)?$/);
  await expect(page.getByRole("link", { name: "E2E Pricing" })).toHaveCount(0);
});

test("the architecture state changes the tables and is remembered", async ({ page }) => {
  await page.goto("/applications");
  const planned = page.getByRole("link", { name: "Salesforce Sales Cloud" });
  await expect(planned).toHaveCount(0);
  await page.getByRole("radio", { name: /To-Be/ }).click();
  await expect(planned).toBeVisible();
  await page.reload();
  await expect(planned).toBeVisible();
  await page.getByRole("radio", { name: /As-Is/ }).click();
  await expect(planned).toHaveCount(0);
});

test("a kanban card stays where it was dropped", async ({ page }) => {
  await page.goto("/transformations");
  const column = (name: string) => page.getByRole("region", { name, exact: true });
  const card = column("Backlog").getByRole("article").first();
  const title = await card.getByRole("link").first().innerText();
  await card.dragTo(column("Blocked"), { targetPosition: { x: 40, y: 20 } }); // near the top: scrolling while dragging would drop another card
  await expect(column("Blocked").getByRole("link", { name: title })).toBeVisible();
  await expect(page.getByText(`${title} → Blocked`)).toBeVisible();
  await page.reload();
  await expect(column("Blocked").getByRole("link", { name: title })).toBeVisible();
});

test("the landscape map draws applications and filters them", async ({ page }) => {
  await page.goto("/landscape");
  const nodes = page.locator(".react-flow__node");
  await expect(nodes.first()).toBeVisible();
  const all = await nodes.count();
  expect(all).toBeGreaterThan(15);
  await page.getByLabel(/domain/i).first().selectOption({ index: 1 });
  await expect.poll(() => nodes.count()).toBeLessThan(all);
});

test("a dry run names the wrong rows and writes nothing", async ({ page }) => {
  const before = (await (await page.request.get("/api/applications")).json()).length;
  await page.goto("/import-export");
  // On a busy machine the file could be chosen before the page listens to it.
  await expect(async () => {
    await page.locator('input[type="file"]').setInputFiles({
      name: "applications.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("name,businessDomain,criticality,goLiveDate\nE2E Import,Sales,Tier 1,2026-01-01\nBroken,,Tier 9,2026-02-31\n"),
    });
    await expect(page.getByText("applications.csv")).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.getByLabel("CSV collection").selectOption({ label: "Applications" });
  await page.getByRole("button", { name: /dry run/i }).click();
  await expect(page.getByText("This date does not exist")).toBeVisible();
  expect((await (await page.request.get("/api/applications")).json()).length).toBe(before);
});

test("a deleted application can be restored from the history", async ({ page }) => {
  const applications = async () => (await (await page.request.get("/api/applications?name=Corporate+Website")).json()) as { id: string }[];
  const [{ id }] = await applications();
  await page.goto(`/applications/${id}`);
  await page.getByRole("button", { name: "Delete", exact: true }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/applications(\?|$)/);
  expect(await applications()).toEqual([]);

  await page.goto("/settings/history?action=delete");
  await page.getByRole("button", { name: /Restore/ }).first().click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: /Restore/ });
  if (await confirm.isVisible()) await confirm.click();
  await expect.poll(async () => (await applications())[0]?.id).toBe(id);
});

test("a half-typed date is an error and does not delete the stored one", async ({ page }) => {
  const read = async () => (await (await page.request.get("/api/applications?name=Payroll+Engine")).json())[0];
  const before = await read();
  await page.goto(`/applications/${before.id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  const date = dialog.getByLabel("Planned EOL");
  await date.focus();
  await page.keyboard.press("Backspace");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByText("Incomplete date")).toBeVisible();
  expect((await read()).plannedEolDate).toBe(before.plannedEolDate);

  // Two edits in quick succession are no conflict with somebody else.
  await date.fill("2026-07-31");
  for (const owner of ["First", "Second"]) {
    if (owner === "Second") await page.getByRole("button", { name: "Edit", exact: true }).first().click();
    await dialog.getByLabel("Owner / team").fill(owner);
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toBeHidden();
  }
  const after = await read();
  expect([after.owner, after.plannedEolDate]).toEqual(["Second", "2026-07-31"]);
});

test("a card can be moved twice in a row", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 }); // phones have a list to choose from instead of dragging
  await page.goto("/transformations");
  const status = page.getByLabel("Move Fleet Management Runtime Upgrade");
  await status.selectOption("In Progress");
  await expect(page.getByText("Fleet Management Runtime Upgrade → In Progress")).toBeVisible();
  await status.selectOption("Blocked");
  await expect(page.getByText("Fleet Management Runtime Upgrade → Blocked")).toBeVisible();
});

test("completing keeps what was unticked when somebody else changes the initiative", async ({ page }) => {
  const [initiative] = await (await page.request.get("/api/initiatives?name=S/4HANA+Transformation")).json();
  await page.goto(`/transformations/${initiative.id}`);
  await page.getByRole("button", { name: "Complete", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("SAP ECC 6.0 is retired").uncheck();
  await page.request.patch(`/api/initiatives/${initiative.id}`, { data: { owner: "Somebody else" } });
  await dialog.getByRole("button", { name: /Complete and apply/ }).click();
  await expect(dialog.getByRole("alert")).toContainText("Someone else has changed this record");
  await expect(dialog.getByLabel("SAP ECC 6.0 is retired")).not.toBeChecked();
  await dialog.getByRole("button", { name: /Complete and apply/ }).click();
  await expect(dialog).toBeHidden();
  const [sap] = await (await page.request.get("/api/applications?name=SAP+ECC+6.0")).json();
  expect(sap.lifecycleStatus).toBe("Phase-Out");
});
