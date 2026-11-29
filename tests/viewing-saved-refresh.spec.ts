import { expect, type Page, test } from "@playwright/test";
import { mockCaldavServer } from "./support/mock-caldav";

const CREDENTIALS = {
  "caldav-url": "https://caldav.example.com/calendars/me/movies/",
  "caldav-username": "me",
  "caldav-password": "secret",
};

const MONTH_AGO = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
const DUNE = {
  uid: "dune-uid",
  title: "Dune",
  start: MONTH_AGO.toISOString(),
  end: new Date(MONTH_AGO.getTime() + 2 * 60 * 60 * 1000).toISOString(),
  medium: "cinema",
};

async function connect(page: Page) {
  await page.goto("/");
  await page.locator("#caldav-url").fill(CREDENTIALS["caldav-url"]);
  await page.locator("#caldav-username").fill(CREDENTIALS["caldav-username"]);
  await page.locator("#caldav-password").fill(CREDENTIALS["caldav-password"]);
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("button", { name: "Log a viewing" })).toBeVisible();
}

async function logPaddingtonFromWizard(page: Page) {
  await page.getByRole("button", { name: "Log a viewing" }).click();
  const dialog = page.getByRole("dialog", { name: "Log a viewing" });
  await page.locator("#wizard-title").fill("Paddington");
  await dialog.getByRole("button", { name: "Next" }).click();
  await page.locator("#wizard-date").fill(new Date().toISOString().slice(0, 10));
  await dialog.getByRole("button", { name: "Log viewing" }).click();
  await expect(dialog).toBeHidden();
}

// #960: the header wizard sits apart from the page, so a list on that page
// has to hear about a saved viewing to show it without a reload.
test.describe("a viewing logged from the header wizard shows on the page behind it", () => {
  test("the calendar heatmap counts it", async ({ page }) => {
    mockCaldavServer(page, CREDENTIALS["caldav-url"], [DUNE]);
    await connect(page);
    await page.goto("/calendar");
    await expect(page.getByRole("status").first()).toHaveText("1 logged viewing.");

    await logPaddingtonFromWizard(page);

    await expect(page.getByRole("status").first()).toHaveText("2 logged viewings.");
  });

  test("the mediums list counts it", async ({ page }) => {
    mockCaldavServer(page, CREDENTIALS["caldav-url"], [DUNE]);
    await connect(page);
    await page.goto("/mediums");
    const cinema = page.locator("tbody tr").filter({ hasText: "cinema" });
    await expect(cinema.locator("td").nth(1)).toHaveText("1");

    await logPaddingtonFromWizard(page);

    await expect(cinema.locator("td").nth(1)).toHaveText("2");
  });

  test("the missing-data list includes it", async ({ page }) => {
    mockCaldavServer(page, CREDENTIALS["caldav-url"], [DUNE]);
    await connect(page);
    await page.goto("/missing-data");
    await expect(page.getByText("Paddington")).toHaveCount(0);

    await logPaddingtonFromWizard(page);

    await expect(page.getByText("Paddington").first()).toBeVisible();
  });
});

// #968: a day's popup that is open while the wizard saves a viewing for that
// day lists it too. The popup reads the same data the grid does.
test("an open day popup on the heatmap lists a viewing logged for that day", async ({ page }) => {
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  mockCaldavServer(page, CREDENTIALS["caldav-url"], [
    {
      ...DUNE,
      start: now.toISOString(),
      end: new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    },
  ]);
  await connect(page);
  await page.goto("/calendar");
  await page.getByRole("button", { name: `${today}: 1 viewing` }).click();
  const popup = page.getByRole("dialog", { name: `Viewings on ${today}` });
  await expect(popup).toContainText("Dune");

  // A click pins the popup, so it stays open under the wizard. A hover popup
  // closes 150 ms after the pointer leaves the cell, and the wizard's own
  // clicks move it (#976). The pinned popup is a modal, which makes the page
  // behind it inert, so the button takes a dispatched click, not a real one.
  await page.getByRole("button", { name: "Log a viewing" }).dispatchEvent("click");
  const wizard = page.getByRole("dialog", { name: "Log a viewing" });
  await page.locator("#wizard-title").fill("Paddington");
  await wizard.getByRole("button", { name: "Next" }).click();
  await page.locator("#wizard-date").fill(today);
  await wizard.getByRole("button", { name: "Log viewing" }).click();
  await expect(wizard).toBeHidden();

  await expect(popup).toContainText("Paddington");
});

// #967: a load that is still waiting on its response when a newer one starts
// must not overwrite the newer data when that response finally arrives.
test.describe("a late response to an older load doesn't overwrite a newer one", () => {
  const LATE = {
    uid: "late-uid",
    title: "Paddington",
    start: new Date(MONTH_AGO.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    end: new Date(MONTH_AGO.getTime() + 26 * 60 * 60 * 1000).toISOString(),
    medium: "dvd",
    venue: "Odeon",
  };

  async function loadThenSupersede(page: Page, path: string, beforeRelease: () => Promise<void>) {
    const server = mockCaldavServer(page, CREDENTIALS["caldav-url"], [DUNE]);
    await connect(page);
    const release = server.holdNextReport();
    const requestsBefore = server.listRequests.length;
    await page.goto(path);
    // Its request means the page has hydrated and is listening for the event.
    await expect.poll(() => server.listRequests.length).toBeGreaterThan(requestsBefore);
    // The page's first load is now waiting on a response that still shows
    // only Dune. Another viewing lands and a second load answers at once.
    server.viewings.set(LATE.uid, LATE);
    await page.evaluate(() => window.dispatchEvent(new Event("movie-planner-web:viewing-saved")));
    await beforeRelease();
    release();
    // Give the late response time to land. A guard that fails shows up as
    // the page going back to Dune alone, so the check after it is the real one.
    await page.waitForTimeout(500);
  }

  test("the calendar heatmap keeps both viewings", async ({ page }) => {
    await loadThenSupersede(page, "/calendar", () =>
      expect(page.getByRole("status").first()).toHaveText("2 logged viewings."),
    );
    await expect(page.getByRole("status").first()).toHaveText("2 logged viewings.");
  });

  test("the mediums list keeps the newer medium", async ({ page }) => {
    const row = page.locator("tbody tr").filter({ hasText: "dvd" });
    await loadThenSupersede(page, "/mediums", () => expect(row).toContainText("1"));
    await expect(row).toBeVisible();
    await expect(row.locator("td").nth(1)).toHaveText("1");
  });

  test("the venues list keeps the newer venue", async ({ page }) => {
    await loadThenSupersede(page, "/venues", () =>
      expect(page.getByRole("status").first()).toHaveText("1 venue."),
    );
    await expect(page.getByRole("status").first()).toHaveText("1 venue.");
  });
});

// A venue from the picklist carries its location as an object, which the
// browser's cache has to be able to store like any other field.
test("a viewing at a venue with a location is in the cache before the server answers", async ({
  page,
}) => {
  const server = mockCaldavServer(page, CREDENTIALS["caldav-url"], [DUNE], {
    media: ["cinema"],
    venues: [{ name: "Eye", geo: { lat: 52.3842, lon: 4.9009 } }],
  });
  await connect(page);
  await expect(page.getByRole("link", { name: "Dune" }).first()).toBeVisible();

  await page.getByRole("button", { name: "Log a viewing" }).click();
  const dialog = page.getByRole("dialog", { name: "Log a viewing" });
  await page.locator("#wizard-title").fill("Paddington");
  await dialog.getByRole("button", { name: "Next" }).click();
  await page.locator("#wizard-date").fill(new Date().toISOString().slice(0, 10));
  await page.locator("#wizard-venue").selectOption("Eye");
  // The server never answers from here on, so only the cache can show the row.
  server.holdNextReport();
  await dialog.getByRole("button", { name: "Log viewing" }).click();
  await expect(dialog).toBeHidden();

  expect(server.creates[0]?.geo).toEqual({ lat: 52.3842, lon: 4.9009 });
  await expect(page.getByRole("link", { name: "Paddington" }).first()).toBeVisible();
});

// The From/To the page filled in itself aren't dates the visitor chose, so a
// submitted filter must not bring them back as a range after a reload.
test("an auto-filled range doesn't hide a later viewing after a reload", async ({ page }) => {
  mockCaldavServer(page, CREDENTIALS["caldav-url"], [DUNE]);
  await connect(page);
  await page.getByText("Filters", { exact: true }).click();
  await expect(page.locator("#overview-to")).not.toHaveValue("");
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("link", { name: "Dune" }).first()).toBeVisible();

  await logPaddingtonFromWizard(page);

  await expect(page.getByRole("link", { name: "Paddington" }).first()).toBeVisible();
});
