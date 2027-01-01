import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { LoggedViewing } from "../src/lib/caldav/types";
import { mockCaldavServer } from "./support/mock-caldav";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const CREDENTIALS = {
  "caldav-url": "https://caldav.example.com/calendars/me/movies/",
  "caldav-username": "me",
  "caldav-password": "secret",
};

const ONE_MONTH_AGO = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

function dune(extra: Partial<LoggedViewing> = {}): LoggedViewing {
  return {
    uid: "dune-uid",
    title: "Dune",
    start: ONE_MONTH_AGO.toISOString(),
    end: new Date(ONE_MONTH_AGO.getTime() + 60 * 60 * 1000).toISOString(),
    medium: "Cinema",
    ...extra,
  };
}

async function connect(page: Page, viewings: LoggedViewing[]) {
  const server = mockCaldavServer(page, CREDENTIALS["caldav-url"], viewings, {
    media: ["Netflix"],
    venues: [],
  });
  await page.goto("/");
  await page.locator("#caldav-url").fill(CREDENTIALS["caldav-url"]);
  await page.locator("#caldav-username").fill(CREDENTIALS["caldav-username"]);
  await page.locator("#caldav-password").fill(CREDENTIALS["caldav-password"]);
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("button", { name: "Log a viewing" })).toBeVisible();
  return server;
}

async function openWizardDetails(page: Page) {
  await page.getByRole("button", { name: "Log a viewing" }).click();
  const dialog = page.getByRole("dialog", { name: "Log a viewing" });
  await page.locator("#wizard-title").fill("Paddington");
  await dialog.getByRole("button", { name: "Next" }).click();
  await page.locator("#wizard-date").fill("2026-02-01");
  return dialog;
}

const roomType = (scope: Page | Locator) =>
  scope.getByRole("combobox", { name: "Room type (optional)" });

async function addRoomType(page: Page, scope: Locator, name: string) {
  await scope.getByRole("button", { name: "Add room type" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a new room type" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Name" }).press("Enter");
  await expect(dialog).toBeHidden();
}

async function openDetails(page: Page) {
  await page.getByRole("link", { name: "Dune", exact: true }).click();
  await page.waitForURL(/\/movie\/\?uid=/);
}

test.describe("room type when logging", () => {
  test("offers the built-in types and those in use, and saves the chosen one", async ({ page }) => {
    const server = await connect(page, [dune({ roomType: "Premium" })]);
    const dialog = await openWizardDetails(page);

    await expect(roomType(dialog).locator("option")).toHaveText([
      "No room type",
      "IMAX",
      "Dolby Cinema",
      "Dolby Atmos",
      "4DX",
      "ScreenX",
      "Premium",
    ]);
    await roomType(dialog).selectOption("IMAX");
    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await expect(dialog).toBeHidden();

    expect(server.creates[0]?.roomType).toBe("IMAX");
  });

  test("hides the field for another medium and saves no room type", async ({ page }) => {
    const server = await connect(page, []);
    const dialog = await openWizardDetails(page);

    await roomType(dialog).selectOption("IMAX");
    await dialog.getByRole("combobox", { name: "Medium" }).selectOption("Netflix");
    await expect(roomType(dialog)).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Add room type" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await expect(dialog).toBeHidden();

    expect(server.creates[0]?.roomType).toBeUndefined();
  });

  test("adds a new room type and selects it", async ({ page }) => {
    const server = await connect(page, []);
    const dialog = await openWizardDetails(page);

    await addRoomType(page, dialog, " Laser ");
    await expect(roomType(dialog)).toHaveValue("Laser");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await expect(dialog).toBeHidden();

    expect(server.creates[0]?.roomType).toBe("Laser");
  });

  test("brings the choice back when the medium is switched back", async ({ page }) => {
    await connect(page, []);
    const dialog = await openWizardDetails(page);
    const medium = dialog.getByRole("combobox", { name: "Medium" });

    await roomType(dialog).selectOption("ScreenX");
    await medium.selectOption("Netflix");
    await medium.selectOption("Cinema");

    await expect(roomType(dialog)).toHaveValue("ScreenX");
  });

  test("offers an added type again once a viewing is saved with it", async ({ page }) => {
    await connect(page, []);
    const dialog = await openWizardDetails(page);
    await addRoomType(page, dialog, "Laser");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await expect(dialog).toBeHidden();

    const again = await openWizardDetails(page);

    await expect(roomType(again).locator("option", { hasText: "Laser" })).toHaveCount(1);
  });

  test("saves it from the /log form too", async ({ page }) => {
    const server = await connect(page, []);
    await page.goto("/log");
    const form = page.getByRole("form", { name: "Log a viewing manually" });
    await page.locator("#log-title").fill("Paddington");
    await page.locator("#log-date").fill("2026-02-01");
    await roomType(form).selectOption("4DX");
    await form.getByRole("button", { name: "Log viewing" }).click();

    await expect.poll(() => server.creates[0]?.roomType).toBe("4DX");
    await expect(roomType(form)).toHaveValue("");
  });
});

test.describe("room type of a logged viewing", () => {
  test("shows it in the details, in the listed spelling", async ({ page }) => {
    await connect(page, [dune({ roomType: "imax" })]);
    await openDetails(page);

    await expect(page.locator("dt:text-is('Room type') + dd")).toHaveText("IMAX");
  });

  test("shows no row when there is none", async ({ page }) => {
    await connect(page, [dune()]);
    await openDetails(page);

    await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(page.locator("dt:text-is('Room type')")).toHaveCount(0);
  });

  // Only a real layout can tell, so no lower layer catches it.
  test("keeps the add button against its select, like the other pickers", async ({ page }) => {
    await connect(page, [dune()]);
    await openDetails(page);
    await page.getByRole("button", { name: "Edit" }).click();

    const box = await roomType(page).boundingBox();
    const add = await page.getByRole("button", { name: "Add room type" }).boundingBox();
    expect(add?.y).toBeCloseTo((box?.y ?? 0) + (box?.height ?? 0), 0);
  });

  test("keeps the stored spelling when another field is edited", async ({ page }) => {
    const server = await connect(page, [dune({ roomType: "imax" })]);
    await openDetails(page);
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(roomType(page)).toHaveValue("IMAX");

    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("#movie-status")).toHaveText("Saved.");

    expect(server.updates[0]?.roomType).toBe("imax");
  });

  test("changes and removes it", async ({ page }) => {
    const server = await connect(page, [dune({ roomType: "IMAX" })]);
    await openDetails(page);

    await page.getByRole("button", { name: "Edit" }).click();
    await roomType(page).selectOption("ScreenX");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("dt:text-is('Room type') + dd")).toHaveText("ScreenX");

    await page.getByRole("button", { name: "Edit" }).click();
    await roomType(page).selectOption("");
    await page.getByRole("button", { name: "Save" }).click();
    // The details are hidden while editing, so wait for the write itself.
    await expect.poll(() => server.updates.length).toBe(2);
    await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();

    expect(server.updates[1]?.roomType).toBeUndefined();
    await expect(page.locator("dt:text-is('Room type')")).toHaveCount(0);
  });

  test("keeps the field for a non-cinema viewing that already has one", async ({ page }) => {
    const server = await connect(page, [dune({ medium: "Netflix", roomType: "IMAX" })]);
    await openDetails(page);

    await page.getByRole("button", { name: "Edit" }).click();
    await expect(roomType(page)).toHaveValue("IMAX");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("#movie-status")).toHaveText("Saved.");

    expect(server.updates[0]?.roomType).toBe("IMAX");
  });
});

test.describe("room types offered afterwards", () => {
  const laser = (scope: Page | Locator) => roomType(scope).locator("option", { hasText: "Laser" });

  test("the log dialog offers a type saved since it was last open", async ({ page }) => {
    await connect(page, [dune()]);
    await openWizardDetails(page);
    await page.keyboard.press("Escape");
    await openDetails(page);
    await page.getByRole("button", { name: "Edit" }).click();
    await addRoomType(page, page.locator("body"), "Laser");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.locator("#movie-status")).toHaveText("Saved.");

    await expect(laser(await openWizardDetails(page))).toHaveCount(1);
  });

  test("/log still offers a type it has just saved", async ({ page }) => {
    await connect(page, []);
    await page.goto("/log");
    const form = page.getByRole("form", { name: "Log a viewing manually" });
    await page.locator("#log-title").fill("Paddington");
    await page.locator("#log-date").fill("2026-02-01");
    await addRoomType(page, form, "Laser");
    await form.getByRole("button", { name: "Log viewing" }).click();
    await expect(roomType(form)).toHaveValue("");

    const medium = form.getByRole("combobox", { name: "Medium" });
    await medium.selectOption("Netflix");
    await medium.selectOption("Cinema");

    await expect(laser(form)).toHaveCount(1);
  });

  test("the next edit offers a type the last one saved", async ({ page }) => {
    const server = await connect(page, [dune()]);
    await openDetails(page);
    await page.getByRole("button", { name: "Edit" }).click();
    await addRoomType(page, page.locator("body"), "Laser");
    await page.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => server.updates.length).toBe(1);

    await page.getByRole("button", { name: "Edit" }).click();
    await roomType(page).selectOption("IMAX");

    await expect(laser(page)).toHaveCount(1);
  });

  test("keeps a just-added type while the field is hidden", async ({ page }) => {
    await connect(page, []);
    const dialog = await openWizardDetails(page);
    await addRoomType(page, dialog, "Laser");
    await roomType(dialog).selectOption("IMAX");

    const medium = dialog.getByRole("combobox", { name: "Medium" });
    await medium.selectOption("Netflix");
    await medium.selectOption("Cinema");

    await expect(laser(dialog)).toHaveCount(1);
  });

  for (const [stored, picked] of [
    ["Cinema", undefined],
    ["Netflix", ""],
  ] as const) {
    test(`removes the type from a ${stored} viewing`, async ({ page }) => {
      const server = await connect(page, [dune({ medium: stored, roomType: "IMAX" })]);
      await openDetails(page);
      await page.getByRole("button", { name: "Edit" }).click();
      if (picked === undefined) {
        await page.getByRole("combobox", { name: "Medium" }).selectOption("Netflix");
      } else {
        await roomType(page).selectOption(picked);
      }
      await page.getByRole("button", { name: "Save" }).click();

      await expect.poll(() => server.updates.length).toBe(1);
      expect(server.updates[0]?.roomType).toBeUndefined();
    });
  }

  test("the add dialog has no accessibility violations", async ({ page }) => {
    await connect(page, []);
    const dialog = await openWizardDetails(page);
    await dialog.getByRole("button", { name: "Add room type" }).click();
    await expect(page.getByRole("dialog", { name: "Add a new room type" })).toBeVisible();

    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });
});

test.describe("room type on the overview", () => {
  const viewings = [dune({ roomType: "imax" }), dune({ uid: "heat-uid", title: "Heat" })];

  test("badges the row and filters by the type", async ({ page }) => {
    await connect(page, viewings);
    const row = (title: string) => page.getByRole("row").filter({ hasText: title });
    await expect(row("Dune").getByText("IMAX").filter({ visible: true })).toHaveCount(1);
    await expect(row("Heat").getByText("IMAX")).toHaveCount(0);

    await page.getByText("Filters", { exact: true }).click();
    await page.getByText("More filters").click();
    const select = page.getByRole("combobox", { name: "Room type" });
    await expect(select.getByRole("option")).toHaveText(["Any", "IMAX"]);
    await select.selectOption("IMAX");
    await page.getByRole("button", { name: "Filter", exact: true }).click();

    await expect(row("Heat")).toHaveCount(0);
    await expect(row("Dune")).toHaveCount(1);
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(violations).toEqual([]);
  });

  test("badges the row at phone width", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await connect(page, viewings);
    const dune = page.getByRole("row").filter({ hasText: "Dune" });
    await expect(dune.getByText("IMAX").filter({ visible: true })).toHaveCount(1);
  });

  test("shows one spelling in the badges and the select a link fills", async ({ page }) => {
    await connect(page, [
      dune({ roomType: "laser ultra" }),
      dune({ uid: "heat-uid", title: "Heat", roomType: "Laser Ultra" }),
    ]);
    await page.goto("/?roomType=LASER%20ULTRA");

    await expect(page.getByRole("combobox", { name: "Room type" })).toHaveValue("Laser Ultra");
    const badges = page.getByRole("row").getByText("Laser Ultra", { exact: true });
    await expect(badges.filter({ visible: true })).toHaveCount(2);
  });
});
