import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

// The Worker serves dist/ as static assets. Without `not_found_handling` in
// wrangler.jsonc an unknown URL gets Cloudflare's bare response, not our page.
test("an unknown URL returns 404 with the app's own page", async ({ page }) => {
  const response = await page.goto("/no/such/page");

  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.getByRole("link", { name: "Back to the calendar" }).click();
  await expect(page).toHaveURL("/");
});

test("a real page still returns 200", async ({ page }) => {
  const response = await page.goto("/privacy");

  expect(response?.status()).toBe(200);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the not-found page has no accessibility violations in ${colorScheme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/no/such/page");
    const html = page.locator("html");
    await (colorScheme === "dark" ? expect(html) : expect(html).not).toHaveClass(/dark/);

    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });
}
