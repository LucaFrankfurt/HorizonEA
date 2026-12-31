import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "./fixtures";

const TOKEN = "glsa_token-of-the-fake";
const label = (key: string, stringValue: string) => ({ key, value: { stringValue } });

/** A small Grafana with one trace source: the store has called the ledger 1,321 times today. */
const grafana = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://localhost");
  const query = url.searchParams.get("q") ?? "";
  const service = label("resource.service.name", "e2e-store-web");
  const series = query.startsWith("{ }")
    ? [{ labels: [service], samples: [{ timestampMs: "1798714800000", value: 1 }] }]
    : query.includes("server.address")
      ? [{ labels: [service, label("span.server.address", "ledger.e2e.example")], samples: [{ timestampMs: "1798714800000", value: 1300 }, { timestampMs: "1798718400000", value: 21 }] }]
      : [];
  const body = url.pathname === "/api/datasources" ? [{ uid: "t", type: "tempo", name: "Tempo" }] : { series };
  res.writeHead(req.headers.authorization === `Bearer ${TOKEN}` ? 200 : 401, { "content-type": "application/json" }).end(JSON.stringify(body));
});
test.beforeAll(() => new Promise<void>((resolve) => void grafana.listen(0, "127.0.0.1", resolve)));
test.afterAll(() => new Promise((resolve) => grafana.close(resolve)));

test.beforeEach(async ({ request }) => {
  for (const name of ["E2E Store", "E2E Ledger"]) expect((await request.post("/api/applications", { data: { name, businessDomain: "Sales & CRM" } })).status()).toBe(201);
});
test.afterEach(async ({ request }) => {
  for (const path of ["connections", "applications", "data-objects"]) {
    const records = (await (await request.get(`/api/${path}`)).json()) as { id: string; name: string }[];
    for (const { id, name } of records) if (name.startsWith("E2E ")) await request.delete(`/api/${path}/${id}`);
  }
});

test("a call in the traces becomes a described interface that survives deleting and restoring its application", async ({ page }) => {
  const main = page.locator("main");
  const dialog = page.getByRole("dialog");
  const itemOf = (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: new RegExp(`^${name}`) }) });
  const row = page.locator("tbody tr").filter({ hasText: "E2E balance lookup" });
  /** What the page of the interface says about its data and its calls. */
  const describesItself = async () => {
    await expect(page.getByRole("heading", { level: 1, name: "E2E balance lookup" })).toBeVisible();
    await expect(main).toContainText(/E2E Store\s*gets\s*E2E Balance · Confidential\s*from\s*E2E Ledger/);
    await expect(main).toContainText("Seen · 1,321 a day");
    await expect(main).toContainText(/e2e-store-web\s*ledger\.e2e\.example/);
  };

  await test.step("Grafana is connected and its names get a meaning", async () => {
    await page.goto("/settings/connections");
    await page.getByRole("button", { name: "Connect Grafana" }).first().click();
    await dialog.getByLabel("Name").fill("E2E Traces");
    await dialog.getByLabel("Address").fill(`http://127.0.0.1:${(grafana.address() as AddressInfo).port}`);
    await dialog.getByLabel("Access token").fill(TOKEN);
    await dialog.getByRole("button", { name: "Connect" }).click();
    await page.getByRole("button", { name: "Read now" }).click();
    for (const [item, field, application] of [["e2e-store-web", "Application", "E2E Store"], ["ledger.e2e.example", "Application or IT asset", "E2E Ledger"]]) {
      await itemOf(item).getByText("Link", { exact: true }).click();
      await itemOf(item).getByLabel(field, { exact: true }).fill(application);
    }
    await page.getByRole("button", { name: "Save decisions" }).click();
    await expect(page.getByText("1,321 calls in 24 hours")).toBeVisible();
  });

  await test.step("the call nobody has documented becomes an interface", async () => {
    await page.getByRole("button", { name: "Add interface from E2E Store to E2E Ledger" }).click();
    await dialog.getByLabel("Interface name").fill("E2E balance lookup");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText("Every call that was found has an interface")).toBeVisible();
  });

  await test.step("it is listed as seen, and gets a data object", async () => {
    await page.goto("/interfaces?mode=as-is&q=e2e");
    await expect(row).toContainText("Seen · 1,321 a day");
    await row.getByRole("link", { name: "E2E balance lookup" }).click();
    await page.getByRole("button", { name: "Add data object" }).click();
    await dialog.getByLabel("Data object", { exact: true }).selectOption("new");
    await dialog.getByLabel(/Name of the new/).fill("E2E Balance");
    await dialog.getByLabel("Classification").selectOption("Confidential");
    await dialog.getByLabel("Which way").selectOption({ label: "E2E Store gets it from E2E Ledger" });
    await dialog.getByRole("button", { name: "Create and add" }).click();
    await describesItself();
  });
  const interfacePage = page.url();

  await test.step("the map shows where the data goes", async () => {
    await page.goto("/landscape?view=logical&mode=as-is");
    // The store calls, but the data goes the other way.
    await expect(page.locator(".react-flow").getByLabel("E2E Ledger to E2E Store: E2E Balance, Confidential", { exact: true })).toBeAttached();
  });

  await test.step("deleting an end takes the interface along, restoring it brings everything back", async () => {
    await page.goto("/applications?mode=as-is&q=e2e+ledger");
    await page.getByRole("link", { name: "E2E Ledger" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(page).toHaveURL(/\/applications(\?|$)/);
    expect(await (await page.request.get("/api/interfaces?name=E2E+balance+lookup")).json()).toEqual([]);

    await page.goto("/settings/history?action=delete");
    await page.getByRole("button", { name: "Restore E2E Ledger", exact: true }).first().click();
    // The interface and its link to the data object, two levels below the application.
    await expect(dialog).toContainText("together with 2 linked records");
    await dialog.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByText("Restored E2E Ledger")).toBeVisible();
    await page.goto(interfacePage);
    await describesItself();
    await page.goto("/interfaces?mode=as-is&q=e2e");
    await expect(row).toContainText("E2E Balance · Confidential");
    await expect(row).toContainText("Seen · 1,321 a day");
  });
});
