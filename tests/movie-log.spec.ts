import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import { SIDECAR_UID } from "../src/lib/caldav/ical";
import { VIEWING_SAVED_EVENT } from "../src/lib/movie-log/log-viewing";
import { openOptionalIntegrations } from "./support/connect-form";
import { mockCaldavServer, mockPicklistWriteRejected } from "./support/mock-caldav";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const CREDENTIALS = {
  "caldav-url": "https://caldav.example.com/calendars/me/movies/",
  "caldav-username": "me",
  "caldav-password": "secret",
};

async function connect(page: Page, omdbApiKey?: string, omdbPaused = false) {
  const server = mockCaldavServer(page, CREDENTIALS["caldav-url"], []);
  await page.goto("/");
  await page.locator("#caldav-url").fill(CREDENTIALS["caldav-url"]);
  await page.locator("#caldav-username").fill(CREDENTIALS["caldav-username"]);
  await page.locator("#caldav-password").fill(CREDENTIALS["caldav-password"]);
  if (omdbApiKey) {
    await openOptionalIntegrations(page);
    await page.locator("#omdb-api-key").fill(omdbApiKey);
  }
  if (omdbPaused) {
    await openOptionalIntegrations(page);
    await page.locator("#omdb-paused").check();
  }
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("button", { name: "Log a viewing" })).toBeVisible();
  // #603: the header button now opens the wizard dialog, not /log —
  // this file's own "manual log form" describe
  // exercises /log's own LogViewingForm.svelte directly, which stays
  // unaffected and reachable by URL; the wizard's own tests are below.
  await page.goto("/log");
  return server;
}

async function mockOmdbChoice(page: Page) {
  await page.route("https://www.omdbapi.com/**", async (route: Route) => {
    const url = new URL(route.request().url());
    const body = url.searchParams.get("i")
      ? {
          Response: "True",
          Director: "David Lynch",
          imdbID: "tt0087182",
          Ratings: [],
        }
      : url.searchParams.get("s")
        ? {
            Response: "True",
            Search: [
              { Title: "Dune", Year: "1984", imdbID: "tt0087182", Poster: "N/A" },
              { Title: "Dune", Year: "2021", imdbID: "tt1160419", Poster: "N/A" },
            ],
          }
        : { Response: "False", Error: "Movie not found!" };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
}

// #1019: the update that attaches a picked match reads the event first.
async function failEventReads(page: Page) {
  const events = `${CREDENTIALS["caldav-url"]}**`;
  await page.route(events, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ status: 500, body: "" });
  });
  return () => page.unroute(events);
}

const NOT_ATTACHED =
  "Logged, but the match wasn't attached. Your change wasn't saved, so try again.";

test.describe("manual log form", () => {
  test("says the viewing was logged when attaching the picked match fails, and can retry", async ({
    page,
  }) => {
    const server = await connect(page, "test-omdb-key");
    await mockOmdbChoice(page);
    await page.locator("#log-title").fill("Dune");
    await page.locator("#log-date").fill("2026-02-01");
    await page.getByRole("button", { name: "Log viewing" }).click();
    const picker = page.getByLabel("Choose the matching title");
    await expect(picker).toBeVisible();
    const restore = await failEventReads(page);

    await picker.getByRole("button", { name: "Dune (1984)" }).click();

    await expect(page.getByRole("alert")).toContainText(NOT_ATTACHED);
    expect(server.updates).toHaveLength(0);
    await restore();
    await picker.getByRole("button", { name: "Dune (1984)" }).click();
    await expect(page.getByRole("status")).toHaveText("Logged and matched.");
    await expect(picker).toHaveCount(0);
    expect(server.updates).toHaveLength(1);
    expect(server.creates).toHaveLength(1);
  });

  test("submits and creates the resulting CalDAV event", async ({ page }) => {
    const server = await connect(page);

    await page.locator("#log-title").fill("Paddington");
    await page.locator("#log-date").fill("2026-02-01");
    await page.locator("#log-start-time").fill("18:00");
    await page.locator("#log-end-time").fill("19:40");
    // #600: a real selection, not just the default "Cinema" — proves the
    // select actually drives what gets logged, not just its own default.
    await page.getByRole("button", { name: "Add medium" }).click();
    await page.locator("#log-add-medium-name").fill("Netflix");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.locator("#log-medium")).toHaveValue("Netflix");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(server.creates).toHaveLength(1);
    expect(server.creates[0]?.title).toBe("Paddington");
    expect(server.creates[0]?.medium).toBe("Netflix");
  });

  // #893: logging works with OMDb down, and says why no metadata was added.
  test("logs the viewing and says OMDb didn't answer when OMDb refuses", async ({ page }) => {
    const server = await connect(page, "test-omdb-key");
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ Response: "False", Error: "Request limit reached!" }),
      });
    });

    await page.locator("#log-title").fill("Paddington");
    await page.locator("#log-date").fill("2026-02-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText(
      "Logged without metadata. OMDb refused the request: Request limit reached!",
    );
    expect(server.creates).toHaveLength(1);
    expect(server.creates[0]?.title).toBe("Paddington");
  });

  test("logs with just a date — start and end time are both optional", async ({ page }) => {
    const server = await connect(page);

    await page.locator("#log-title").fill("Paddington");
    await page.locator("#log-date").fill("2026-02-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(server.creates).toHaveLength(1);
    // No time given defaults to midnight; no end time given defaults to
    // the (also-defaulted) start time — same rule the CSV/JSON importer
    // already applies to a row with no times at all.
    expect(server.creates[0]?.start).toBe(new Date("2026-02-01T00:00:00").toISOString());
    expect(server.creates[0]?.end).toBe(server.creates[0]?.start);
  });

  test("a11y scan on the log screen", async ({ page }) => {
    await connect(page);
    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });
});

test.describe("OMDb enrichment", () => {
  test("attaches a best-effort match when a key is set, without a disambiguation prompt", async ({
    page,
  }) => {
    const server = await connect(page, "test-omdb-key");
    page.route("https://www.omdbapi.com/**", async (route: Route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get("apikey")).toBe("test-omdb-key");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          Response: "True",
          Director: "Denis Villeneuve",
          Ratings: [{ Source: "Internet Movie Database", Value: "8.0/10" }],
        }),
      });
    });

    await page.locator("#log-title").fill("Dune");
    await page.locator("#log-date").fill("2026-01-01");
    await page.locator("#log-start-time").fill("19:00");
    await page.locator("#log-end-time").fill("21:30");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(server.creates[0]?.ratingImdb).toBe("8.0/10");
    expect(server.creates[0]?.director).toBe("Denis Villeneuve");
    // No disambiguation UI of any kind should appear.
    await expect(page.getByText(/which movie/i)).toHaveCount(0);
  });

  test("logs successfully with no OMDb key set", async ({ page }) => {
    const server = await connect(page);

    await page.locator("#log-title").fill("Paddington");
    await page.locator("#log-date").fill("2026-02-01");
    await page.locator("#log-start-time").fill("18:00");
    await page.locator("#log-end-time").fill("19:40");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(server.creates[0]?.ratingImdb).toBeUndefined();
  });

  // #80: a stored key that's paused makes no OMDb call at all — this
  // asserts the network side, not just the resulting fields, since a
  // fetch that happens to find nothing would look identical from the
  // saved viewing alone.
  test("makes no OMDb request while lookups are paused, even with a key set", async ({ page }) => {
    const server = await connect(page, "test-omdb-key", true);
    let omdbCalls = 0;
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      omdbCalls++;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ Response: "False" }),
      });
    });

    await page.locator("#log-title").fill("Dune");
    await page.locator("#log-date").fill("2026-01-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(omdbCalls).toBe(0);
    expect(server.creates[0]?.ratingImdb).toBeUndefined();
    await expect(page.getByLabel("Choose the matching title")).toHaveCount(0);
  });

  test("offers a disambiguation picker when there's no confident match, and attaches the chosen candidate", async ({
    page,
  }) => {
    const server = await connect(page, "test-omdb-key");
    page.route("https://www.omdbapi.com/**", async (route: Route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("t")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ Response: "False" }),
        });
        return;
      }
      if (url.searchParams.get("s")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            Response: "True",
            Search: [
              {
                Title: "Dune",
                Year: "2021",
                imdbID: "tt1160419",
                Poster: "https://example.com/dune-2021.jpg",
              },
              {
                Title: "Dune",
                Year: "1984",
                imdbID: "tt0087182",
                Poster: "https://example.com/dune-1984.jpg",
              },
            ],
          }),
        });
        return;
      }
      // i=<imdbID>: the chosen candidate's full details.
      expect(url.searchParams.get("i")).toBe("tt1160419");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          Response: "True",
          Director: "Denis Villeneuve",
          Year: "2021",
          imdbID: "tt1160419",
          Ratings: [{ Source: "Internet Movie Database", Value: "8.0/10" }],
        }),
      });
    });

    await page.locator("#log-title").fill("Dune");
    await page.locator("#log-date").fill("2026-01-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(server.creates[0]?.ratingImdb).toBeUndefined();

    const picker = page.getByLabel("Choose the matching title");
    await expect(picker.getByRole("button", { name: "Dune (2021)" })).toBeVisible();
    await expect(picker.getByRole("button", { name: "Dune (1984)" })).toBeVisible();
    await picker.getByRole("button", { name: "Dune (2021)" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged and matched.");
    expect(server.updates).toHaveLength(1);
    expect(server.updates[0]?.director).toBe("Denis Villeneuve");
    expect(server.updates[0]?.ratingImdb).toBe("8.0/10");
    await expect(picker).toHaveCount(0);
  });

  test("dismissing the disambiguation picker leaves the entry without metadata", async ({
    page,
  }) => {
    const server = await connect(page, "test-omdb-key");
    page.route("https://www.omdbapi.com/**", async (route: Route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("s")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            Response: "True",
            Search: [
              {
                Title: "Dune",
                Year: "2021",
                imdbID: "tt1160419",
                Poster: "https://example.com/dune.jpg",
              },
            ],
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ Response: "False" }),
      });
    });

    await page.locator("#log-title").fill("Dune");
    await page.locator("#log-date").fill("2026-01-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    const picker = page.getByLabel("Choose the matching title");
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Continue without metadata" }).click();

    await expect(picker).toHaveCount(0);
    expect(server.updates).toHaveLength(0);
    expect(server.creates[0]?.ratingImdb).toBeUndefined();
  });

  test("no picker appears when OMDb's search also finds no candidates", async ({ page }) => {
    const server = await connect(page, "test-omdb-key");
    page.route("https://www.omdbapi.com/**", async (route: Route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ Response: "False" }),
      });
    });

    await page.locator("#log-title").fill("Not A Real Movie");
    await page.locator("#log-date").fill("2026-01-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    await expect(page.getByLabel("Choose the matching title")).toHaveCount(0);
    expect(server.creates[0]?.ratingImdb).toBeUndefined();
  });
});

// #593: unlike the automatic best-effort lookup above (which only offers
// a picker after logging, and only when it found no single confident
// match), this lets a visitor search and pick the exact title *before*
// logging — the same "Search OMDb" pattern movie-details.spec.ts already
// covers for fixing an existing match.
test.describe("Search OMDb before logging", () => {
  test("no Search OMDb button appears without an OMDb key set", async ({ page }) => {
    await connect(page);
    await expect(page.getByRole("button", { name: "Search OMDb" })).toHaveCount(0);
  });

  test("no Search OMDb button appears while OMDb lookups are paused", async ({ page }) => {
    await connect(page, "test-omdb-key", true);
    await expect(page.getByRole("button", { name: "Search OMDb" })).toHaveCount(0);
  });

  test("searching and picking a match attaches it directly, with no post-log disambiguation", async ({
    page,
  }) => {
    const server = await connect(page, "test-omdb-key");
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("s") === "Dune 1984") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            Response: "True",
            Search: [
              {
                Title: "Dune",
                Year: "1984",
                imdbID: "tt0087182",
                Poster: "https://example.com/dune-1984.jpg",
              },
            ],
          }),
        });
        return;
      }
      // The automatic t= lookup must never run for this submission — only
      // the chosen candidate's own i=<imdbID> detail fetch.
      expect(url.searchParams.get("i")).toBe("tt0087182");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          Response: "True",
          Director: "David Lynch",
          Year: "1984",
          imdbID: "tt0087182",
          Poster: "https://example.com/dune-1984.jpg",
          Ratings: [{ Source: "Internet Movie Database", Value: "7.6/10" }],
        }),
      });
    });

    const dialog = page.getByRole("dialog", { name: "Search OMDb" });
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Search OMDb" }).click();
    await expect(dialog).toBeVisible();

    await page.locator("#omdb-search-query").fill("Dune 1984");
    await page.getByRole("button", { name: "Search", exact: true }).click();

    const picker = page.getByLabel("Choose the matching title");
    await expect(picker.getByRole("button", { name: "Dune (1984)" })).toBeVisible();

    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);

    await picker.getByRole("button", { name: "Dune (1984)" }).click();
    await expect(dialog).toBeHidden();
    await expect(picker).toHaveCount(0);
    await expect(page.locator("#log-title")).toHaveValue("Dune");

    await page.locator("#log-date").fill("2026-01-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(server.creates).toHaveLength(1);
    expect(server.creates[0]?.director).toBe("David Lynch");
    expect(server.creates[0]?.ratingImdb).toBe("7.6/10");
    expect(server.creates[0]?.posterUrl).toBe("https://example.com/dune-1984.jpg");
    expect(server.updates).toHaveLength(0);
    await expect(page.getByLabel("Choose the matching title")).toHaveCount(0);
  });

  test("canceling the search dialog makes no OMDb request and leaves the title untouched", async ({
    page,
  }) => {
    await connect(page, "test-omdb-key");
    let omdbCalls = 0;
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      omdbCalls++;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ Response: "False" }),
      });
    });

    const dialog = page.getByRole("dialog", { name: "Search OMDb" });
    await page.locator("#log-title").fill("Dune");
    await page.getByRole("button", { name: "Search OMDb" }).click();
    await expect(page.locator("#omdb-search-query")).toHaveValue("Dune");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await expect(dialog).toBeHidden();
    expect(omdbCalls).toBe(0);
    await expect(page.locator("#log-title")).toHaveValue("Dune");

    // #596: the query resets, ready for a fresh search — not left
    // showing whatever was typed (or searched for) last time.
    await page.getByRole("button", { name: "Search OMDb" }).click();
    await expect(page.locator("#omdb-search-query")).toHaveValue("Dune");
  });

  test("pressing Escape closes the search dialog the same as Cancel", async ({ page }) => {
    await connect(page, "test-omdb-key");
    const dialog = page.getByRole("dialog", { name: "Search OMDb" });
    await page.getByRole("button", { name: "Search OMDb" }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("dismissing the picker falls back to normal automatic enrichment on submit", async ({
    page,
  }) => {
    const server = await connect(page, "test-omdb-key");
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("s")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            Response: "True",
            Search: [
              {
                Title: "Dune",
                Year: "1984",
                imdbID: "tt0087182",
                Poster: "https://example.com/dune-1984.jpg",
              },
            ],
          }),
        });
        return;
      }
      // The normal automatic t= lookup that runs on submit, since no
      // candidate was picked.
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ Response: "False" }),
      });
    });

    await page.getByRole("button", { name: "Search OMDb" }).click();
    await page.locator("#omdb-search-query").fill("Dune 1984");
    await page.getByRole("button", { name: "Search", exact: true }).click();

    const picker = page.getByLabel("Choose the matching title");
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Cancel" }).click();
    await expect(picker).toHaveCount(0);

    await page.locator("#log-title").fill("Dune");
    await page.locator("#log-date").fill("2026-01-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(server.creates[0]?.director).toBeUndefined();
  });
});

// #8/#203/#452: a venue's own coordinates now live on its picklist
// entry, attached automatically when it's selected, or captured via an
// address-search lookup while adding a genuinely new venue — this
// form's venue field is a closed <select> (structured-venue-picklist),
// not free text, so that coverage now lives in
// location-management.spec.ts's "structured venue picklist" describe,
// alongside the rest of the picklist behaviour it exercises.

// #442: a genuine log failure gets a distinct, assertively announced
// error toast — not the same quiet role="status" line "Logged." uses.
test.describe("error toasts", () => {
  test("a failed manual log shows a distinct error toast, unaffected routine status, no auto-dismiss", async ({
    page,
  }) => {
    await connect(page);

    await page.route(`${new URL(CREDENTIALS["caldav-url"]).origin}/**`, async (route: Route) => {
      if (route.request().method() === "PUT") {
        await route.fulfill({ status: 500, body: "Internal Server Error" });
        return;
      }
      await route.fallback();
    });

    await page.locator("#log-title").fill("Paddington");
    await page.locator("#log-date").fill("2026-02-01");
    await page.locator("#log-medium").selectOption("Cinema");
    await page.clock.install();
    await page.getByRole("button", { name: "Log viewing" }).click();

    const toast = page.getByRole("alert");
    await expect(toast).toBeVisible();
    await expect(toast).toContainText(/the CalDAV server responded 500/);
    await expect(page.getByRole("status")).not.toHaveText("Logged.");

    // No auto-dismiss timer — still visible after any short
    // success-confirmation-style delay would have cleared it.
    await page.clock.fastForward(1000);
    await expect(toast).toBeVisible();

    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);

    await page.getByRole("button", { name: "Dismiss error" }).click();
    await expect(toast).toHaveCount(0);
  });

  // movie-planner-web#656: a calendar that rejects VJOURNAL (Baikal with
  // "Notes" unticked, confirmed live against a real instance) makes
  // every picklist write fail — previously swallowed silently
  // (`catch {}`), so a visitor's venue/medium lists quietly never
  // remembered anything with nothing on screen to explain why. This
  // stays best-effort (the new medium is still selectable and the log
  // itself still succeeds), just no longer silent.
  test("a rejected venue/medium picklist write shows a distinct error toast, without failing the log itself", async ({
    page,
  }) => {
    const server = await connect(page);
    await mockPicklistWriteRejected(page, CREDENTIALS["caldav-url"]);

    await page.getByRole("button", { name: "Add medium" }).click();
    await page.locator("#log-add-medium-name").fill("Netflix");
    await page.getByRole("button", { name: "Add", exact: true }).click();

    const toast = page.getByRole("alert");
    await expect(toast).toBeVisible();
    await expect(toast).toContainText(/403/);

    // Best-effort: the new medium is still usable for this log, even
    // though the server never actually remembered it.
    await expect(page.locator("#log-medium")).toHaveValue("Netflix");

    await page.locator("#log-title").fill("Paddington");
    await page.locator("#log-date").fill("2026-02-01");
    await page.getByRole("button", { name: "Log viewing" }).click();

    await expect(page.getByRole("status")).toHaveText("Logged.");
    expect(server.creates[0]?.medium).toBe("Netflix");
  });
});

// #603: the header's "Log a viewing" button no longer navigates to /log
// (that stays reachable directly, unaffected) — it opens LogViewingWizard.svelte's own two-step
// <dialog> in place instead: step one is search-and-select-first (a
// title has to be picked before date/medium/venue even appear), step
// two is everything else, reusing MediumPicker/VenuePicker and
// logManualViewing exactly as /log's own form does.
test.describe("log a viewing wizard (header button)", () => {
  async function connectOnCurrentPage(
    page: Page,
    omdbApiKey?: string,
    existing: Parameters<typeof mockCaldavServer>[2] = [],
  ) {
    const server = mockCaldavServer(page, CREDENTIALS["caldav-url"], existing);
    await page.goto("/");
    await page.locator("#caldav-url").fill(CREDENTIALS["caldav-url"]);
    await page.locator("#caldav-username").fill(CREDENTIALS["caldav-username"]);
    await page.locator("#caldav-password").fill(CREDENTIALS["caldav-password"]);
    if (omdbApiKey) {
      await openOptionalIntegrations(page);
      await page.locator("#omdb-api-key").fill(omdbApiKey);
    }
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByRole("button", { name: "Log a viewing" })).toBeVisible();
    return server;
  }

  test("step one is search-and-select only — date/medium/venue don't appear until Next", async ({
    page,
  }) => {
    await connectOnCurrentPage(page);
    await page.getByRole("button", { name: "Log a viewing" }).click();

    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await expect(dialog).toBeVisible();
    await expect(page.locator("#wizard-title")).toBeVisible();
    await expect(page.locator("#wizard-date")).toHaveCount(0);
    await expect(dialog.getByRole("combobox", { name: "Medium" })).toHaveCount(0);

    await expect(dialog.getByRole("button", { name: "Next" })).toBeDisabled();
    await page.locator("#wizard-title").fill("Paddington");
    await expect(dialog.getByRole("button", { name: "Next" })).toBeEnabled();

    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(page.locator("#wizard-date")).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "Medium" })).toBeVisible();
  });

  test("the overview on the page behind the dialog shows the new viewing without a reload", async ({
    page,
  }) => {
    await connectOnCurrentPage(page);
    await expect(page.getByText("Paddington")).toHaveCount(0);

    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Paddington");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole("link", { name: "Paddington" }).first()).toBeVisible();
  });

  // The first load adopts the earliest and latest viewing dates as From/To, so a
  // viewing logged after the latest one lies outside that range.
  test("the overview shows a viewing logged after its latest one, which is outside the range it loaded", async ({
    page,
  }) => {
    const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await connectOnCurrentPage(page, undefined, [
      {
        uid: "dune-uid",
        title: "Dune",
        start: monthAgo.toISOString(),
        end: new Date(monthAgo.getTime() + 2 * 60 * 60 * 1000).toISOString(),
        medium: "cinema",
      },
    ]);
    await expect(page.getByRole("link", { name: "Dune" }).first()).toBeVisible();

    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Paddington");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill(new Date().toISOString().slice(0, 10));
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole("link", { name: "Paddington" }).first()).toBeVisible();
  });

  // #900: a log that fails leaves the form as it was, ready for a retry.
  test("a failed log keeps the form and its button for another try", async ({ page }) => {
    const server = await connectOnCurrentPage(page);
    await page.route(`${CREDENTIALS["caldav-url"]}**`, async (route: Route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await route.fulfill({ status: 500, body: "" });
    });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Paddington");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");

    await dialog.getByRole("button", { name: "Log viewing" }).click();

    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Log viewing" })).toBeEnabled();
    await expect(page.locator("#wizard-date")).toHaveValue("2026-02-01");
    expect(server.creates).toHaveLength(0);
    // #1031: the title is only named for a wizard that has since moved on.
    await expect(page.getByRole("alert")).not.toContainText("saved.");
  });

  // #900: after logging with candidates to choose from, the form gives way to the
  // picker, and picking one keeps everything that was logged.
  test("after logging with candidates to choose from, only the picker is left, and the pick keeps the logged viewing", async ({
    page,
  }) => {
    const server = await connectOnCurrentPage(page, "test-omdb-key");
    await mockOmdbChoice(page);
    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");

    await dialog.getByRole("button", { name: "Log viewing" }).click();

    const picker = dialog.getByLabel("Choose the matching title");
    await expect(picker).toBeVisible();
    await expect(dialog.getByRole("status")).toHaveText(
      "Logged. Pick the matching title to add its details.",
    );
    await expect(picker.getByRole("button").first()).toBeFocused();
    const scan = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(scan.violations).toEqual([]);
    // Logged already: no way to log it a second time from here.
    await expect(dialog.getByRole("button", { name: "Log viewing" })).toHaveCount(0);
    expect(server.creates).toHaveLength(1);

    await picker.getByRole("button", { name: "Dune (1984)" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => server.updates.length).toBe(1);
    expect(server.updates[0]?.director).toBe("David Lynch");
    // What was logged is still there after the pick.
    expect(server.updates[0]?.title).toBe("Dune");
    expect(server.updates[0]?.medium).toBe("Cinema");
    expect(server.updates[0]?.start).toBeTruthy();
    expect(server.creates).toHaveLength(1);
  });

  test("stays open and says so when attaching the picked match fails, and can retry", async ({
    page,
  }) => {
    const server = await connectOnCurrentPage(page, "test-omdb-key");
    await mockOmdbChoice(page);
    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    const picker = dialog.getByLabel("Choose the matching title");
    await expect(picker).toBeVisible();
    const restore = await failEventReads(page);

    await picker.getByRole("button", { name: "Dune (1984)" }).click();

    await expect(dialog.getByRole("alert")).toContainText(NOT_ATTACHED);
    const scan = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(scan.violations).toEqual([]);
    expect(server.updates).toHaveLength(0);
    await restore();
    await picker.getByRole("button", { name: "Dune (1984)" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => server.updates.length).toBe(1);
    expect(server.creates).toHaveLength(1);
  });

  // Logs a viewing and picks a match whose lookup stays unanswered until release().
  async function pickAndHold(page: Page) {
    await connectOnCurrentPage(page, "test-omdb-key");
    await mockOmdbChoice(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("https://www.omdbapi.com/**", async (route) => {
      if (new URL(route.request().url()).searchParams.has("i")) await held;
      await route.fallback();
    });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await dialog.getByRole("button", { name: "Dune (1984)" }).click();

    return { dialog, release };
  }

  // #1029
  test("a pick still being attached leaves a reopened wizard alone", async ({ page }) => {
    const { dialog, release } = await pickAndHold(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Paddington");
    // The match still has to reach the viewing it was picked for.
    const attached = page.waitForResponse((response) => response.request().method() === "PUT");
    release();
    await (await attached).finished();
    // The old pick carries on after the update; give it the chance to act.
    await page.waitForTimeout(500);

    await expect(dialog).toBeVisible();
    await expect(page.locator("#wizard-title")).toHaveValue("Paddington");
  });

  test("a pick that fails late says nothing in a reopened wizard", async ({ page }) => {
    const { dialog, release } = await pickAndHold(page);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await failEventReads(page);
    const failed = page.waitForResponse((response) => response.status() >= 400);
    release();
    await (await failed).finished();
    await page.waitForTimeout(500);

    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
  });

  test("continuing without metadata drops a pick still being looked up", async ({ page }) => {
    const { dialog, release } = await pickAndHold(page);
    let saves = 0;
    page.on("request", (request) => {
      if (request.method() === "PUT") saves += 1;
    });
    await dialog.getByRole("button", { name: "Continue without metadata" }).click();
    await expect(dialog).toBeHidden();
    const answered = page.waitForResponse((response) => response.url().includes("i=tt0087182"));
    release();
    await (await answered).finished();
    await page.waitForTimeout(500);

    expect(saves).toBe(0);
  });

  // #1031: submits, holds the save, then closes and reopens on a new title.
  async function submitAndReopen(
    page: Page,
    answer: (route: Route) => Promise<void>,
    beforeSubmit: () => Promise<void> = async () => {},
  ) {
    await connectOnCurrentPage(page);
    await beforeSubmit();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`${CREDENTIALS["caldav-url"]}**`, async (route) => {
      const url = route.request().url();
      if (route.request().method() !== "PUT" || url.includes(SIDECAR_UID)) return route.fallback();
      await held;
      await answer(route);
    });
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    const saving = page.waitForRequest((request) => request.method() === "PUT");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await saving;
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Paddington");
    const answered = page.waitForResponse((response) => response.request().method() === "PUT");
    release();
    await (await answered).finished();
    // The old submit carries on after the save; give it the chance to act.
    await page.waitForTimeout(500);
    return dialog;
  }

  test("a submit still saving leaves a reopened wizard alone", async ({ page }) => {
    const dialog = await submitAndReopen(page, (route) => route.fallback());

    await expect(dialog).toBeVisible();
    await expect(page.locator("#wizard-title")).toHaveValue("Paddington");
  });

  test("a save that fails late names the viewing that was lost", async ({ page }) => {
    const dialog = await submitAndReopen(page, (route) => route.fulfill({ status: 500, body: "" }));

    await expect(dialog.getByRole("alert")).toContainText("\u201cDune\u201d wasn\u2019t saved.");
    await expect(page.locator("#wizard-title")).toHaveValue("Paddington");
  });

  // #1034
  test("a lost viewing is still named after the wizard is closed, until dismissed", async ({
    page,
  }) => {
    const dialog = await submitAndReopen(page, (route) => route.fulfill({ status: 500, body: "" }));
    const alert = page.getByRole("alert");
    const lost = "\u201cDune\u201d wasn\u2019t saved.";

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(alert).toContainText(lost);

    // A new session doesn't clear it either.
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await expect(dialog.getByRole("alert")).toContainText(lost);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Dismiss error" }).click();
    await expect(alert).toHaveCount(0);
  });

  // #1034: closed before the save fails, and never reopened.
  test("a save that fails with the wizard closed names the viewing", async ({ page }) => {
    await connectOnCurrentPage(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`${CREDENTIALS["caldav-url"]}**`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await held;
      await route.fulfill({ status: 500, body: "" });
    });
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    const saving = page.waitForRequest((request) => request.method() === "PUT");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await saving;
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    release();

    await expect(page.getByRole("alert")).toContainText("\u201cDune\u201d wasn\u2019t saved.");
    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });

  // Submits a viewing, closes the wizard and leaves the save waiting; the
  // returned function fails it.
  async function submitAndClose(page: Page, title: string) {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let taken = false;
    await page.route(`${CREDENTIALS["caldav-url"]}**`, async (route) => {
      if (taken || route.request().method() !== "PUT") return route.fallback();
      taken = true;
      await held;
      await route.fulfill({ status: 500, body: "" });
    });
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill(title);
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    const saving = page.waitForRequest((request) => request.method() === "PUT");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await saving;
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    return async () => {
      const answered = page.waitForResponse((response) => response.request().method() === "PUT");
      release();
      await (await answered).finished();
    };
  }

  // #1049: an alert added behind a modal is inert, so nothing announces it. A
  // fresh element once the modal closes is announced.
  test("a save that fails behind another dialog is announced once it closes", async ({ page }) => {
    await connectOnCurrentPage(page);
    const fail = await submitAndClose(page, "Dune");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await page.keyboard.press("?");
    await expect(help).toBeVisible();
    await fail();
    const toast = page.locator('[role="alert"]');
    await expect(toast).toContainText("\u201cDune\u201d wasn\u2019t saved.");
    await toast.evaluate((element) => element.setAttribute("data-behind-dialog", ""));

    await help.getByRole("button", { name: "Close" }).click();

    await expect(page.locator("[data-behind-dialog]")).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText("\u201cDune\u201d wasn\u2019t saved.");
    await page.getByRole("button", { name: "Dismiss error" }).click();
    await expect(toast).toHaveCount(0);
  });

  // #1049
  test("a message already shown isn\u2019t announced again by a later dialog", async ({ page }) => {
    await connectOnCurrentPage(page);
    const fail = await submitAndClose(page, "Dune");
    await fail();
    const toast = page.locator('[role="alert"]');
    await expect(toast).toContainText("\u201cDune\u201d wasn\u2019t saved.");
    await toast.evaluate((element) => element.setAttribute("data-first", ""));

    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await page.keyboard.press("?");
    await help.getByRole("button", { name: "Close" }).click();
    await expect(help).toBeHidden();

    await expect(page.locator("[data-first]")).toHaveCount(1);
  });

  // #1049
  test("dismissing one lost save leaves the other", async ({ page }) => {
    await connectOnCurrentPage(page);
    await (await submitAndClose(page, "Dune"))();
    await expect(page.getByRole("alert")).toHaveCount(1);
    await (await submitAndClose(page, "Paddington"))();
    const alerts = page.getByRole("alert");
    await expect(alerts).toHaveCount(2);

    await alerts.filter({ hasText: "Dune" }).getByRole("button", { name: "Dismiss error" }).click();

    await expect(alerts).toHaveCount(1);
    await expect(alerts).toContainText("\u201cPaddington\u201d wasn\u2019t saved.");
  });

  // Submits a viewing whose save fails while the given dialogs are open, and
  // marks the message it leaves, to tell it apart from a re-added one.
  async function failBehind(page: Page, openDialogs: () => Promise<void>) {
    const fail = await submitAndClose(page, "Dune");
    await openDialogs();
    await fail();
    const toast = page.locator('[role="alert"]');
    await expect(toast).toContainText("\u201cDune\u201d wasn\u2019t saved.");
    await toast.evaluate((element) => element.setAttribute("data-behind-dialog", ""));
  }

  // #1061: navigation removes an open dialog without a close event.
  test("a save that fails behind a dialog navigation removes is announced", async ({ page }) => {
    await connectOnCurrentPage(page);
    await page.locator('site-nav a[href="/venues"]').click();
    await expect(page).toHaveURL(/\/venues/);
    await failBehind(page, async () => {
      await page.keyboard.press("?");
      await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    });

    await page.goBack();

    await expect(page.locator("[data-behind-dialog]")).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText("\u201cDune\u201d wasn\u2019t saved.");
  });

  // #1068: without moveBefore(), Astro's swap detaches the persisted wizard,
  // which leaves the dialog open but no longer modal.
  async function openWizardBeforeBack(page: Page) {
    await page.addInitScript(() => {
      delete (Element.prototype as { moveBefore?: unknown }).moveBefore;
    });
    await connectOnCurrentPage(page);
    await page.locator('site-nav a[href="/venues"]').click();
    await expect(page).toHaveURL(/\/venues/);
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Dune");
    return page.getByRole("dialog", { name: "Log a viewing" });
  }

  async function goBackAndAwaitSwap(page: Page) {
    await page.evaluate(() => document.body.setAttribute("data-before-back", ""));
    await page.goBack();
    await expect(page.locator("body[data-before-back]")).toHaveCount(0);
  }

  const isModal = (element: Element) => element.matches(":modal");

  test("Back leaves an open wizard modal, with what was typed", async ({ page }) => {
    const dialog = await openWizardBeforeBack(page);

    await page.locator("#wizard-search-year").focus();

    await goBackAndAwaitSwap(page);

    await expect.poll(() => dialog.evaluate(isModal)).toBe(true);
    await expect(page.locator("#wizard-title")).toHaveValue("Dune");
    await expect(page.locator("#wizard-search-year")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("Back keeps a panel over the wizard on top of it", async ({ page }) => {
    const dialog = await openWizardBeforeBack(page);
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByRole("button", { name: "Add medium" }).click();
    const panel = dialog.locator("dialog[open]");
    await expect(panel).toBeVisible();

    await goBackAndAwaitSwap(page);

    await expect.poll(() => panel.evaluate(isModal)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect.poll(() => dialog.evaluate(isModal)).toBe(true);
  });

  // #1061: the wizard doesn't count as being in the way of its own messages.
  test("a save that fails behind the add medium panel is announced when it closes", async ({
    page,
  }) => {
    await connectOnCurrentPage(page);
    const wizard = page.getByRole("dialog", { name: "Log a viewing" });
    const panel = page.getByRole("dialog", { name: "Add a new medium" });
    await failBehind(page, async () => {
      await page.getByRole("button", { name: "Log a viewing" }).click();
      await page.locator("#wizard-title").fill("Paddington");
      await wizard.getByRole("button", { name: "Next" }).click();
      await wizard.getByRole("button", { name: "Add medium" }).click();
      await expect(panel).toBeVisible();
    });

    await panel.getByRole("button", { name: "Cancel" }).click();

    await expect(page.locator("[data-behind-dialog]")).toHaveCount(0);
    await expect(wizard.getByRole("alert")).toContainText("\u201cDune\u201d wasn\u2019t saved.");
  });

  // #1061
  test("a message stays blocked until the last dialog over it closes", async ({ page }) => {
    await connectOnCurrentPage(page);
    // The manual form there has an add medium panel that isn’t inside the wizard.
    await page.goto("/log");
    const panel = page.getByRole("dialog", { name: "Add a new medium" });
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await failBehind(page, async () => {
      await page.getByRole("button", { name: "Add medium" }).click();
      await panel.getByRole("button", { name: "Cancel" }).focus();
      await page.keyboard.press("?");
      await expect(help).toBeVisible();
    });

    await help.getByRole("button", { name: "Close" }).click();
    await expect(help).toBeHidden();
    await expect(page.locator("[data-behind-dialog]")).toHaveCount(1);
    await panel.getByRole("button", { name: "Cancel" }).click();

    await expect(page.locator("[data-behind-dialog]")).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText("\u201cDune\u201d wasn\u2019t saved.");
  });

  // #1064: a calendar that always rejects a write repeats itself.
  test("a repeated lost save is shown once, and announced again", async ({ page }) => {
    await connectOnCurrentPage(page);
    await (await submitAndClose(page, "Dune"))();
    const alerts = page.getByRole("alert");
    await expect(alerts).toHaveCount(1);
    const failRepeat = await submitAndClose(page, "Dune");
    await alerts.evaluate((element) => element.setAttribute("data-first", ""));

    await failRepeat();

    await expect(page.locator("[data-first]")).toHaveCount(0);
    await expect(alerts).toHaveCount(1);
  });

  // #1064
  test("lost saves that don\u2019t fit the screen can each be dismissed", async ({ page }) => {
    await connectOnCurrentPage(page);
    const titles = ["Dune", "Paddington", "Arrival", "Heat"];
    const alerts = page.getByRole("alert");
    await page.setViewportSize({ width: 800, height: 300 });
    for (const [index, title] of titles.entries()) {
      await (await submitAndClose(page, title))();
      await expect(alerts).toHaveCount(index + 1);
    }
    await expect(alerts.filter({ hasText: "Heat" })).toBeInViewport({ ratio: 1 });

    for (const [index, title] of titles.entries()) {
      const dismiss = alerts
        .filter({ hasText: title })
        .getByRole("button", { name: "Dismiss error" });
      await dismiss.click({ timeout: 2000 });
      await expect(alerts).toHaveCount(titles.length - index - 1);
    }
  });

  test("a search still running leaves a reopened wizard alone", async ({ page }) => {
    await connectOnCurrentPage(page, "test-omdb-key");
    await mockOmdbChoice(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("https://www.omdbapi.com/**", async (route) => {
      await held;
      await route.fallback();
    });
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Dune");
    const asked = page.waitForRequest("https://www.omdbapi.com/**");
    await dialog.getByRole("button", { name: "Search OMDb" }).click();
    await asked;
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Paddington");
    const answered = page.waitForResponse("https://www.omdbapi.com/**");
    release();
    await (await answered).finished();
    await page.waitForTimeout(500);

    await expect(page.locator("#wizard-title")).toHaveValue("Paddington");
    await expect(dialog.getByRole("button", { name: "Dune (1984)" })).toHaveCount(0);
  });

  test("a stale submit still announces and learns, reporting the lost list as such", async ({
    page,
  }) => {
    let learned = 0;
    const dialog = await submitAndReopen(
      page,
      (route) => route.fallback(),
      async () => {
        await mockPicklistWriteRejected(page, CREDENTIALS["caldav-url"]);
        page.on("request", (request) => {
          if (request.method() === "PUT" && request.url().includes(SIDECAR_UID)) learned += 1;
        });
        await page.evaluate((name) => {
          window.addEventListener(name, () => {
            document.documentElement.dataset.announced = "yes";
          });
        }, VIEWING_SAVED_EVENT);
      },
    );

    await expect(page.locator("html")).toHaveAttribute("data-announced", "yes");
    expect(learned).toBe(1);
    // #1045: not the new session's own error, but not silent either.
    await expect(dialog.getByRole("alert")).toContainText("Failed to save your venue/medium list.");
  });

  // #1031: holds one kind of OMDb request across a close and reopen.
  async function searchAndHold(page: Page, held: "s" | "i", status: 200 | 500) {
    await connectOnCurrentPage(page, "test-omdb-key");
    await mockOmdbChoice(page);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = true;
    await page.route("https://www.omdbapi.com/**", async (route) => {
      if (!holding || !new URL(route.request().url()).searchParams.has(held)) {
        return route.fallback();
      }
      holding = false;
      await gate;
      if (status === 500) return route.fulfill({ status, body: "" });
      await route.fallback();
    });
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Dune");
    const asked = page.waitForRequest((request) => request.url().includes(`&${held}=`));
    await dialog.getByRole("button", { name: "Search OMDb" }).click();
    if (held === "i") await dialog.getByRole("button", { name: "Dune (1984)" }).click();
    await asked;
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Paddington");
    const finish = async () => {
      const answered = page.waitForResponse((response) => response.url().includes(`&${held}=`));
      release();
      await (await answered).finished();
      await page.waitForTimeout(500);
    };
    return { dialog, finish };
  }

  test("a match still being fetched leaves a new search alone", async ({ page }) => {
    const { dialog, finish } = await searchAndHold(page, "i", 200);
    await dialog.getByRole("button", { name: "Search OMDb" }).click();
    await expect(dialog.getByRole("button", { name: "Dune (1984)" })).toBeVisible();
    await finish();

    await expect(page.locator("#wizard-title")).toHaveValue("Paddington");
    await expect(dialog.getByRole("button", { name: "Dune (1984)" })).toBeVisible();
  });

  for (const [held, name] of [
    ["i", "match"],
    ["s", "search"],
  ] as const) {
    test(`a ${name} that fails late says nothing in a reopened wizard`, async ({ page }) => {
      const { dialog, finish } = await searchAndHold(page, held, 500);
      await finish();

      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("alert")).toHaveCount(0);
    });
  }

  // #1045: and #1035, it's reported, but not as the new session's own error.
  for (const reopen of [true, false]) {
    test(`a medium save that fails late is reported with the wizard ${reopen ? "reopened" : "closed"}`, async ({
      page,
    }) => {
      await connectOnCurrentPage(page);
      await mockPicklistWriteRejected(page, CREDENTIALS["caldav-url"]);
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(`${CREDENTIALS["caldav-url"]}**`, async (route) => {
        const request = route.request();
        if (request.method() === "PUT" && request.url().includes(SIDECAR_UID)) await gate;
        await route.fallback();
      });
      const dialog = page.getByRole("dialog", { name: "Log a viewing" });
      await page.getByRole("button", { name: "Log a viewing" }).click();
      await page.locator("#wizard-title").fill("Dune");
      await dialog.getByRole("button", { name: "Next" }).click();
      await dialog.getByRole("button", { name: "Add medium" }).click();
      await page.locator("#wizard-add-medium-name").fill("Netflix");
      const saving = page.waitForRequest((request) => request.method() === "PUT");
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await saving;
      // Closes the wizard itself, whatever panel is open inside it.
      await dialog.evaluate((element: HTMLDialogElement) => element.close());
      await expect(dialog).toBeHidden();
      // The close event, which resets the wizard, can trail the dialog hiding.
      await expect(page.locator("#wizard-title")).toHaveValue("");
      if (reopen) await page.getByRole("button", { name: "Log a viewing" }).click();
      const answered = page.waitForResponse((response) => response.request().method() === "PUT");
      release();
      await (await answered).finished();

      const alert = (reopen ? dialog : page).getByRole("alert");
      await expect(alert).toContainText("Failed to save your medium list.");
      await alert.getByRole("button", { name: "Dismiss" }).click();
      await expect(page.getByRole("alert")).toHaveCount(0);
    });
  }

  // #1053
  test("a list save that fails during a successful log is still reported", async ({ page }) => {
    await connectOnCurrentPage(page);
    await mockPicklistWriteRejected(page, CREDENTIALS["caldav-url"]);
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByLabel("Date").fill("2026-02-01");
    await dialog.getByRole("button", { name: "Log viewing" }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByRole("alert")).toContainText("Failed to save your venue/medium list.");
  });

  // #1058: logging doesn't save the list again, so this message is the only one.
  test("a medium save that fails while the log is saving is still reported", async ({ page }) => {
    await connectOnCurrentPage(page);
    let failList = () => {};
    const listHeld = new Promise<void>((resolve) => {
      failList = resolve;
    });
    let finishLog = () => {};
    const logHeld = new Promise<void>((resolve) => {
      finishLog = resolve;
    });
    await page.route(`${CREDENTIALS["caldav-url"]}**`, async (route) => {
      const request = route.request();
      if (request.method() !== "PUT") return route.fallback();
      if (request.url().includes(SIDECAR_UID)) {
        await listHeld;
        return route.fulfill({ status: 500, body: "" });
      }
      await logHeld;
      return route.fallback();
    });
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByLabel("Date").fill("2026-02-01");
    await dialog.getByRole("button", { name: "Add medium" }).click();
    await page.locator("#wizard-add-medium-name").fill("Netflix");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    const alert = page.getByRole("alert");

    failList();
    await expect(alert).toContainText("saving the picklist sidecar failed");
    finishLog();
    await expect(dialog).toBeHidden();

    await expect(alert).toContainText("saving the picklist sidecar failed");
  });

  // #1041
  test("a medium added in a reopened wizard keeps one still being saved", async ({ page }) => {
    await connectOnCurrentPage(page);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const written: string[] = [];
    await page.route(`${CREDENTIALS["caldav-url"]}**`, async (route) => {
      const request = route.request();
      if (request.method() === "PUT" && request.url().includes(SIDECAR_UID)) {
        written.push(request.postData() ?? "");
        await gate;
      }
      await route.fallback();
    });
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    const addMedium = async (name: string) => {
      await page.getByRole("button", { name: "Log a viewing" }).click();
      await page.locator("#wizard-title").fill("Dune");
      await dialog.getByRole("button", { name: "Next" }).click();
      await dialog.getByRole("button", { name: "Add medium" }).click();
      await page.locator("#wizard-add-medium-name").fill(name);
      await page.getByRole("button", { name: "Add", exact: true }).click();
    };

    await addMedium("Netflix");
    await expect.poll(() => written.length).toBe(1);
    await dialog.evaluate((element: HTMLDialogElement) => element.close());
    await expect(page.locator("#wizard-title")).toHaveValue("");
    await addMedium("VHS");
    release();

    await expect.poll(() => written.length).toBe(2);
    expect(written[1]).toContain("Netflix");
    expect(written[1]).toContain("VHS");
  });

  // #1038
  for (const kind of ["medium", "venue"] as const) {
    test(`a ${kind} save that finishes late keeps a reopened wizard's selection`, async ({
      page,
    }) => {
      await connectOnCurrentPage(page);
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(`${CREDENTIALS["caldav-url"]}**`, async (route) => {
        const request = route.request();
        if (request.method() === "PUT" && request.url().includes(SIDECAR_UID)) await gate;
        await route.fallback();
      });
      const dialog = page.getByRole("dialog", { name: "Log a viewing" });
      const select = page.locator(`#wizard-${kind}`);
      const openStepTwo = async () => {
        await page.getByRole("button", { name: "Log a viewing" }).click();
        await page.locator("#wizard-title").fill("Dune");
        await dialog.getByRole("button", { name: "Next" }).click();
      };
      await openStepTwo();
      const before = await select.inputValue();
      await dialog.getByRole("button", { name: `Add ${kind}` }).click();
      await page.locator(`[id^="wizard-"][id$="add-${kind}-name"]`).fill("Netflix");
      const saving = page.waitForRequest((request) => request.method() === "PUT");
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await saving;
      await dialog.evaluate((element: HTMLDialogElement) => element.close());
      await openStepTwo();
      const answered = page.waitForResponse((response) => response.request().method() === "PUT");
      release();
      await (await answered).finished();
      await page.waitForTimeout(500);

      await expect.soft(select).toHaveValue(before);
      // A blank-looking select can still hold the old name, so check what is logged.
      await page.locator("#wizard-date").fill("2026-02-01");
      const logged = page.waitForRequest(
        (request) => request.method() === "PUT" && !request.url().includes(SIDECAR_UID),
      );
      await dialog.getByRole("button", { name: "Log viewing" }).click();
      expect((await logged).postData()).not.toContain("Netflix");
    });
  }

  // #1038: the panel now closes during the keydown, which mustn't reopen it.
  test("Enter adds a medium and leaves its panel closed", async ({ page }) => {
    await connectOnCurrentPage(page);
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await page.locator("#wizard-title").fill("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByRole("button", { name: "Add medium" }).click();
    await page.locator("#wizard-add-medium-name").fill("Netflix");
    await page.locator("#wizard-add-medium-name").press("Enter");

    await expect(page.locator("#wizard-medium")).toHaveValue("Netflix");
    await expect(page.locator("#wizard-add-medium-name")).toBeHidden();
    await expect(dialog).toBeVisible();
  });

  // #893
  test("logs the viewing and keeps the dialog open to say why when OMDb refuses", async ({
    page,
  }) => {
    const server = await connectOnCurrentPage(page, "test-omdb-key");
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      await route.fulfill({ status: 429, body: "" });
    });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Paddington");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");

    await dialog.getByRole("button", { name: "Log viewing" }).click();

    await expect(dialog.getByRole("status")).toHaveText(
      "Logged without metadata. OMDb isn't answering (HTTP 429). Try again in a moment.",
    );
    const scan = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(scan.violations).toEqual([]);

    // The form is gone: the only thing left is the way out, so no second log.
    await expect(dialog.getByRole("button", { name: "Log viewing" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    expect(server.creates).toHaveLength(1);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();

    // Reopening starts clean, with no notice left over, also after Escape.
    await page.getByRole("button", { name: "Log a viewing" }).click();
    await expect(dialog.getByRole("status")).toHaveText("");
    await expect(page.locator("#wizard-title")).toBeVisible();
  });

  test("Escape closes the notice and the next opening is clean", async ({ page }) => {
    await connectOnCurrentPage(page, "test-omdb-key");
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      await route.fulfill({ status: 429, body: "" });
    });
    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Paddington");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    await dialog.getByRole("button", { name: "Log viewing" }).click();
    await expect(dialog.getByRole("status")).toContainText("Logged without metadata.");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Log a viewing" }).click();

    await expect(dialog.getByRole("status")).toHaveText("");
    await expect(page.locator("#wizard-title")).toBeVisible();
  });

  test("searching OMDb and picking a candidate carries the exact match into step two", async ({
    page,
  }) => {
    const server = await connectOnCurrentPage(page, "test-omdb-key");
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("s") === "Dune 1984") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            Response: "True",
            Search: [{ Title: "Dune", Year: "1984", imdbID: "tt0087182", Poster: "N/A" }],
          }),
        });
        return;
      }
      // No automatic t= best-guess lookup should ever run for this
      // submission — only the picked candidate's own i=<imdbID> fetch.
      expect(url.searchParams.get("i")).toBe("tt0087182");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          Response: "True",
          Director: "David Lynch",
          Year: "1984",
          imdbID: "tt0087182",
          Ratings: [{ Source: "Internet Movie Database", Value: "7.6/10" }],
        }),
      });
    });

    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });

    await page.locator("#wizard-title").fill("Dune 1984");
    await dialog.getByRole("button", { name: "Search OMDb" }).click();
    const picker = dialog.getByLabel("Choose the matching title");
    await expect(picker.getByRole("button", { name: "Dune (1984)" })).toBeVisible();
    await picker.getByRole("button", { name: "Dune (1984)" }).click();

    await expect(page.locator("#wizard-title")).toHaveValue("Dune");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-01-01");
    await dialog.getByRole("combobox", { name: "Medium" }).selectOption("Cinema");
    await dialog.getByRole("button", { name: "Log viewing" }).click();

    await expect(dialog).toBeHidden();
    expect(server.creates).toHaveLength(1);
    expect(server.creates[0]?.title).toBe("Dune");
    expect(server.creates[0]?.director).toBe("David Lynch");
    expect(server.creates[0]?.ratingImdb).toBe("7.6/10");
  });

  // #634: a direct IMDb ID/URL match (#626) resolves straight to
  // selectedOmdbMatch, skipping the picker entirely — the confirmation
  // that state renders needs its own poster, same as a picked candidate
  // would show in the picker.
  test("a direct IMDb ID match shows the matched poster in step one, not just text", async ({
    page,
  }) => {
    await connectOnCurrentPage(page, "test-omdb-key");
    await page.route("https://www.omdbapi.com/**", async (route: Route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get("i")).toBe("tt35538033");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          Response: "True",
          Title: "Resident Evil",
          Year: "2026",
          imdbID: "tt35538033",
          Poster: "https://example.com/resident-evil-2026.jpg",
          Ratings: [],
        }),
      });
    });

    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });

    await page.locator("#wizard-title").fill("tt35538033");
    await dialog.getByRole("button", { name: "Search OMDb" }).click();

    await expect(page.locator("#wizard-title")).toHaveValue("Resident Evil");
    await expect(dialog.getByText("Matched: Resident Evil")).toBeVisible();
    await expect(dialog.getByRole("img", { name: "Resident Evil poster" })).toHaveAttribute(
      "src",
      "https://example.com/resident-evil-2026.jpg",
    );
  });

  test("Back returns to step one without losing anything already typed in step two", async ({
    page,
  }) => {
    await connectOnCurrentPage(page);
    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });

    await page.locator("#wizard-title").fill("Paddington");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    await page.locator("#wizard-start-time").fill("18:00");

    await dialog.getByRole("button", { name: "Back" }).click();
    await expect(page.locator("#wizard-title")).toBeVisible();
    await expect(page.locator("#wizard-title")).toHaveValue("Paddington");

    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(page.locator("#wizard-date")).toHaveValue("2026-02-01");
    await expect(page.locator("#wizard-start-time")).toHaveValue("18:00");
  });

  test("stays on whatever page it was opened from, after logging", async ({ page }) => {
    const server = await connectOnCurrentPage(page);
    await page.goto("/venues");

    await page.getByRole("button", { name: "Log a viewing" }).click();
    const dialog = page.getByRole("dialog", { name: "Log a viewing" });
    await page.locator("#wizard-title").fill("Paddington");
    await dialog.getByRole("button", { name: "Next" }).click();
    await page.locator("#wizard-date").fill("2026-02-01");
    await dialog.getByRole("combobox", { name: "Medium" }).selectOption("Cinema");
    await dialog.getByRole("button", { name: "Log viewing" }).click();

    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/venues\/?$/);
    expect(server.creates).toHaveLength(1);
  });

  test("a11y scan of both steps", async ({ page }) => {
    await connectOnCurrentPage(page);
    await page.getByRole("button", { name: "Log a viewing" }).click();

    let results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);

    await page.locator("#wizard-title").fill("Paddington");
    await page
      .getByRole("dialog", { name: "Log a viewing" })
      .getByRole("button", { name: "Next" })
      .click();

    results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });
});
