import { expect, expectAccessible, test } from "./fixtures";

const PAGES: [path: string, heading: string][] = [
  ["/", "Executive Dashboard"],
  ["/applications", "Applications"],
  ["/interfaces", "Data flows"],
  ["/data-objects", "Data flows"],
  ["/flows", "Data flows"],
  ["/technologies", "Technologies & EOL"],
  ["/technologies/timeline", "Technologies & EOL"],
  ["/assets", "IT Assets"],
  ["/capabilities", "Capabilities"],
  ["/landscape", "Landscape Map"],
  ["/landscape?view=logical", "Landscape Map"],
  ["/landscape?view=physical", "Landscape Map"],
  ["/transformations", "Transformations"],
  ["/transformations/roadmap", "Transformations"],
  ["/import-export", "Import / Export"],
  ["/settings/history", "Settings"],
  ["/settings/connections", "Settings"],
  ["/settings/tokens", "Settings"],
  ["/settings/webhooks", "Settings"],
];

for (const [path, heading] of PAGES) {
  test(`${path} loads and is accessible`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expectAccessible(page);
  });
}

test("the pages fit a phone", async ({ page }) => {
  for (const width of [375, 360]) {
    await page.setViewportSize({ width, height: 740 });
    for (const [path] of PAGES) {
      await page.goto(path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${path} at ${width}`).toBeLessThanOrEqual(0);
    }
  }
});
