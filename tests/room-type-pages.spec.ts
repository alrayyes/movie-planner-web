import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import type { LoggedViewing } from "../src/lib/caldav/types";
import { mockCaldavServer } from "./support/mock-caldav";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const CREDENTIALS = {
  "caldav-url": "https://caldav.example.com/calendars/me/movies/",
  "caldav-username": "me",
  "caldav-password": "secret",
};

function viewing(uid: string, title: string, day: string, roomType?: string): LoggedViewing {
  return {
    uid,
    title,
    start: `2026-03-${day}T19:00:00.000Z`,
    end: `2026-03-${day}T21:00:00.000Z`,
    medium: "Cinema",
    roomType,
  };
}

const VIEWINGS = [
  viewing("v1", "Dune", "01", "IMAX"),
  viewing("v2", "Arrival", "02", "imax"),
  viewing("v3", "Sicario", "03", "Laser Ultra"),
  viewing("v4", "Enemy", "04", "laser ultra"),
  viewing("v5", "Incendies", "05", "Dome, 360"),
  viewing("v6", "Prisoners", "06"),
];

async function connect(page: Page) {
  mockCaldavServer(page, CREDENTIALS["caldav-url"], VIEWINGS, { media: [], venues: [] });
  await page.goto("/");
  await page.locator("#caldav-url").fill(CREDENTIALS["caldav-url"]);
  await page.locator("#caldav-username").fill(CREDENTIALS["caldav-username"]);
  await page.locator("#caldav-password").fill(CREDENTIALS["caldav-password"]);
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("button", { name: "Log a viewing" })).toBeVisible();
}

const violations = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()).violations;

const breadcrumb = (page: Page) => page.getByRole("navigation", { name: "Breadcrumb" });

test("lists each room type once with its number of viewings", async ({ page }) => {
  await connect(page);
  await page.goto("/room-types");

  await expect(page.getByRole("heading", { name: "Room types" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("3 room types.");
  await expect(page.locator("tbody tr")).toHaveText([
    /IMAX\s*2/,
    /Laser Ultra\s*2/,
    /Dome, 360\s*1/,
  ]);
  await expect(breadcrumb(page)).toHaveText(/Home.*Room types/);
  expect(await violations(page)).toEqual([]);
});

test("shows one room type's viewings, whatever their capitals", async ({ page }) => {
  await connect(page);
  await page.goto("/room-types");
  await page.getByRole("link", { name: "Laser Ultra" }).click();

  await expect(page).toHaveURL(/\/room-type\/?\?roomType=Laser%20Ultra/);
  await expect(page.getByRole("heading", { name: "Laser Ultra" })).toBeVisible();
  await expect(page.getByText("2 logged viewings.")).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveText([/Enemy/, /Sicario/]);
  await expect(page.getByLabel("Results per page")).toHaveValue("25");
  await expect(breadcrumb(page).getByRole("link", { name: "Room types" })).toHaveAttribute(
    "href",
    "/room-types",
  );
  expect(await violations(page)).toEqual([]);
});

test("the details page links the room type to its page", async ({ page }) => {
  await connect(page);
  await page.goto("/movie?uid=v2");
  await page.getByRole("link", { name: "IMAX", exact: true }).click();

  await expect(page.getByRole("heading", { name: "IMAX" })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(2);
});

test("the page and breadcrumb use the list's spelling, however the link spells it", async ({
  page,
}) => {
  await connect(page);
  await page.goto("/movie?uid=v4");
  await page.getByRole("link", { name: "laser ultra", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Laser Ultra", exact: true })).toHaveText(
    "Laser Ultra",
  );
  await expect(breadcrumb(page).locator("[aria-current=page]")).toHaveText("Laser Ultra");
  await expect(page).toHaveTitle("Laser Ultra — Room types — Movie Planner");
});
