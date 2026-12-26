import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";

const PAGES: [path: string, heading: string][] = [
  ["/", "Executive Dashboard"],
  ["/applications", "Applications"],
  ["/technologies", "Technologies & EOL"],
  ["/technologies/timeline", "Technologies & EOL"],
  ["/assets", "IT Assets"],
  ["/capabilities", "Capabilities"],
  ["/landscape", "Landscape Map"],
  ["/transformations", "Transformations"],
  ["/transformations/roadmap", "Transformations"],
  ["/import-export", "Import / Export"],
];

for (const [path, heading] of PAGES) {
  test(`${path} loads and is accessible`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(
        violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length}×, e.g. ${v.nodes[0].target})`),
        `accessibility in the ${colorScheme} theme`,
      ).toEqual([]);
    }
  });
}

test("the pages fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  for (const [path] of PAGES) {
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
  }
});
