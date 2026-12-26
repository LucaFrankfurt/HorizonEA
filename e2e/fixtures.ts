import { test as base, expect } from "@playwright/test";

/** Every test also fails when the page logs an error or throws. */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        // Chrome logs every refused request; forms and conflicts provoke these on purpose.
        if (message.type() === "error" && !/status of (409|412|422)/.test(message.text())) errors.push(message.text());
      });
      await use(errors);
      expect(errors, "errors in the browser console").toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };
