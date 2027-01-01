import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { mockCaldavServer } from "./support/mock-caldav";

const CALDAV_URL = "https://caldav.example.com/calendars/me/movies/";

// The decisions are unit tested. Only a browser shows that the listeners are
// wired to the real events and that the toast reaches the page.
test("shows an unhandled rejection once, with none of its text", async ({ page }) => {
  await page.goto("/about/");
  await page.evaluate(async () => {
    void Promise.reject(new Error("secret"));
    void Promise.reject(new Error("secret"));
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  await expect(page.getByRole("alert")).toHaveText(/Something went wrong/);
  await expect(page.getByRole("alert")).not.toContainText("secret");
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations).toEqual([]);
  await page.getByRole("button", { name: "Dismiss error" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

// A real blocked chunk: only this shows that Vite raises the event we listen for.
test.describe("a chunk a deploy removed", () => {
  // The service worker would answer for the blocked request.
  test.use({ serviceWorkers: "block" });

  // Astro loads an island's component itself, without Vite's wrapper.
  test("does the same for an island", async ({ page }) => {
    await page.route(/\/_astro\/VenuesOverview\./, (route) => route.abort());
    let loads = 0;
    page.on("load", () => loads++);
    await page.goto("/venues/");

    await expect(page.getByRole("alert").filter({ hasText: "couldn't load" })).toBeVisible();
    expect(loads).toBe(2);
  });

  test("reloads once, then says so", async ({ page }) => {
    mockCaldavServer(page, CALDAV_URL, [], { media: [], venues: [] });
    await page.route("**/_astro/CalendarOverview.*.js", (route) => route.abort());
    let loads = 0;
    page.on("load", () => loads++);
    await page.goto("/");
    await page.locator("#caldav-url").fill(CALDAV_URL);
    await page.locator("#caldav-username").fill("me");
    await page.locator("#caldav-password").fill("secret");
    await page.getByRole("button", { name: "Connect" }).click();

    await expect(page.getByRole("alert").filter({ hasText: "couldn't load" })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(1);
    // The first visit and the one reload.
    expect(loads).toBe(2);
  });
});

test("shows a thrown error above an open dialog, where it can be dismissed", async ({ page }) => {
  await page.goto("/about/");
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Open");
    document.body.append(dialog);
    dialog.showModal();
    setTimeout(() => {
      throw new Error("boom");
    });
  });

  await page.getByRole("button", { name: "Dismiss error" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
