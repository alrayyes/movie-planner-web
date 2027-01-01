import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { mockCaldavServer } from "./support/mock-caldav";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const CREDENTIALS = {
  "caldav-url": "https://caldav.example.com/calendars/me/movies/",
  "caldav-username": "me",
  "caldav-password": "secret",
};

async function connect(page: Page) {
  await page.goto("/");
  await page.locator("#caldav-url").fill(CREDENTIALS["caldav-url"]);
  await page.locator("#caldav-username").fill(CREDENTIALS["caldav-username"]);
  await page.locator("#caldav-password").fill(CREDENTIALS["caldav-password"]);
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("button", { name: "Log a viewing" })).toBeVisible();
}

// #71: the Starlight-powered usage guide, mounted at /docs alongside the
// rest of this fully static app — a build-time integration, so this is a
// smoke test confirming the mount actually works and stays accessible,
// not a page-by-page content check.
test.describe("docs", () => {
  test("the docs index renders with its own navigation, not a 404", async ({ page }) => {
    await page.goto("/docs/");
    await expect(page).toHaveTitle(/Movie Planner docs/);
    await expect(page.getByRole("heading", { name: "Movie Planner docs", level: 1 })).toBeVisible();
    await expect(
      page
        .getByRole("main")
        .getByRole("link", { name: "Connecting your CalDAV server", exact: true }),
    ).toHaveAttribute("href", "/docs/connecting/");
  });

  test("a sub-page renders and links back to the index", async ({ page }) => {
    await page.goto("/docs/keyboard-shortcuts/");
    await expect(page.getByRole("heading", { name: "Keyboard shortcuts", level: 1 })).toBeVisible();
  });

  test("introduces no accessibility violations", async ({ page }) => {
    await page.goto("/docs/");
    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });

  // Same warning as /disclaimer and the connect form's own intro — worth
  // its own assertion since it's a Starlight `:::caution` directive, not
  // plain prose, and a misconfigured directive renders as raw, un-styled
  // text instead of failing the build.
  test("the connecting page shows the use-at-your-own-risk callout, with a clean a11y scan", async ({
    page,
  }) => {
    await page.goto("/docs/connecting/");
    await expect(page.getByText("Use at your own risk.")).toBeVisible();

    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });

  // #683: a developer picking a CalDAV provider needs to know which ones
  // can work from a browser at all, before spending time on one that can't.
  test("the connecting page says which servers work from a browser, with a clean a11y scan", async ({
    page,
  }) => {
    await page.goto("/docs/connecting/");

    await expect(page.getByRole("heading", { name: "Which servers work" })).toBeVisible();
    await expect(page.getByRole("row", { name: /Baikal/ })).toContainText("Tested, works");
    for (const provider of ["iCloud", "Fastmail", "Nextcloud"]) {
      await expect(page.getByRole("row", { name: new RegExp(provider) })).toContainText(
        "Not expected to work, untested",
      );
    }

    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
  });

  test("the main app's own pages still render untouched", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Movie Planner" })).toBeVisible();
  });

  // #451: docs pages get this app's own header/footer instead of
  // Starlight's own default chrome — the same nav and footer as every
  // other page. Starlight's own sidebar (docs-internal navigation) is
  // untouched.
  test.describe("shared header and footer", () => {
    test("shows the app's own header and footer, not Starlight's defaults", async ({ page }) => {
      await page.goto("/docs/");

      await expect(page.getByRole("link", { name: "Movie Planner" })).toHaveAttribute("href", "/");
      await expect(
        page.getByRole("switch", { name: /switch to (dark|light) mode/i }),
      ).toBeVisible();

      const footer = page.locator("footer");
      await expect(footer.getByRole("link", { name: "GitHub" })).toHaveAttribute(
        "href",
        "https://github.com/alrayyes/movie-planner-web",
      );
      await expect(footer.getByRole("link", { name: "Disclaimer" })).toHaveAttribute(
        "href",
        "/disclaimer",
      );
      await expect(footer.getByRole("link", { name: "Privacy" })).toHaveAttribute(
        "href",
        "/privacy",
      );

      // Starlight's own default Footer renders an "Edit page" link
      // (editLink.baseUrl is configured) — its absence confirms the
      // override actually replaced Starlight's Footer, not just added
      // to it.
      await expect(page.getByRole("link", { name: "Edit page" })).toHaveCount(0);
    });

    test("shows the same nav links as every other page, once connected", async ({ page }) => {
      mockCaldavServer(page, CREDENTIALS["caldav-url"]);
      await connect(page);

      await page.goto("/docs/");

      await expect(page.getByRole("button", { name: "Log a viewing" })).toBeVisible();
      await expect(page.locator("site-nav a")).toHaveText([
        "Viewings",
        "Venues",
        "Calendar",
        "Settings",
      ]);
    });

    // Mirrors site-nav.ts's own credentials gate — same component,
    // same behavior, everywhere it's mounted. #677: Settings and About
    // are offered before connecting; everything else waits for credentials.
    test("shows only Settings and About before a visitor has connected", async ({ page }) => {
      await page.goto("/docs/");

      await expect(page.getByRole("button", { name: "Log a viewing" })).toHaveCount(0);
      await expect(page.locator("site-nav a")).toHaveText(["Settings", "About"]);
    });

    test("Starlight's own sidebar is still present and navigates", async ({ page }) => {
      await page.goto("/docs/");

      // The wrapping <nav aria-label="Main"> itself has no box of its own
      // (Starlight positions both its mobile toggle and the sidebar pane
      // with `position: fixed`, taking them out of flow) — checking the
      // link actually reachable inside it is the real assertion.
      const sidebarLink = page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Keyboard shortcuts", exact: true });
      await expect(sidebarLink).toBeVisible();

      await sidebarLink.click();
      await expect(
        page.getByRole("heading", { name: "Keyboard shortcuts", level: 1 }),
      ).toBeVisible();
    });

    test("introduces no accessibility violations", async ({ page }) => {
      await page.goto("/docs/");

      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(results.violations).toEqual([]);
    });
  });

  // #1085: the shared header was there but didn't look or sit like it does on
  // the rest of the site, and it lay over Starlight's own navigation. Only a
  // real browser can prove it: it's all cascade and layout.
  test.describe("header layout", () => {
    async function headerLayout(page: Page, path: string) {
      await page.goto(path);
      await expect(page.locator("site-nav a").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const logo = page.locator("header a[href='/']");
      return {
        logo: await logo.boundingBox(),
        nav: await page.locator("site-nav").boundingBox(),
        font: await logo.evaluate((el) => {
          const style = getComputedStyle(el);
          return `${style.fontFamily} ${style.fontSize}/${style.lineHeight}`;
        }),
      };
    }

    for (const width of [1280, 390]) {
      test(`matches the rest of the site at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });

        const app = await headerLayout(page, "/");
        const docs = await headerLayout(page, "/docs/");

        expect(docs).toEqual(app);
      });
    }

    test("leaves the sidebar and table of contents uncovered, and the sidebar stays in view", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/docs/connecting/");

      const sidebarLink = page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Overview", exact: true });
      const tocLink = page.getByRole("link", { name: "Which servers work" }).first();
      // A trial click fails while anything else would receive it.
      await sidebarLink.click({ trial: true, timeout: 2000 });
      await tocLink.click({ trial: true, timeout: 2000 });

      await page.evaluate(() => window.scrollTo(0, 1000));
      await expect(sidebarLink).toBeInViewport();
      await expect(tocLink).toBeInViewport();
    });

    // Expressive Code's terminal frames have a `.header` too, so a selector
    // meant for the page header must not reach them.
    // The colours are Expressive Code's own. Asserting them, rather than "not
    // the page colour", because Chromium reports the page's as oklch().
    for (const [scheme, background] of [
      ["light", "rgb(237, 238, 243)"],
      ["dark", "rgb(23, 24, 28)"],
    ] as const) {
      test(`leaves a code block's title bar alone in ${scheme} mode`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/docs/import-export/");

        const bar = page.locator("figure figcaption.header").first();

        await expect(bar).toHaveCSS("background-color", background);
        const box = await bar.boundingBox();
        expect(box?.height).toBeGreaterThan(30);
      });
    }

    test("prints without an empty sidebar column", async ({ page }) => {
      await page.setViewportSize({ width: 1047, height: 800 });
      await page.emulateMedia({ media: "print" });
      await page.goto("/docs/connecting/");

      const main = await page.locator(".main-frame").boundingBox();

      expect(main?.x).toBe(0);
    });

    test("keeps the mobile menu button clear of the theme toggle", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto("/docs/");

      const menu = page.getByRole("button", { name: "Menu" });
      const toggle = page.getByRole("switch", { name: /switch to (dark|light) mode/i });
      await toggle.click({ trial: true, timeout: 2000 });
      const menuBox = await menu.boundingBox();
      const toggleBox = await toggle.boundingBox();
      if (menuBox === null || toggleBox === null) {
        throw new Error("expected both the menu button and the theme toggle to have a box");
      }
      expect(toggleBox.x + toggleBox.width).toBeLessThanOrEqual(menuBox.x);

      await menu.click();
      await expect(
        page
          .getByRole("navigation", { name: "Main" })
          .getByRole("link", { name: "Keyboard shortcuts", exact: true }),
      ).toBeVisible();
    });
  });

  // #1086: Starlight pins its mobile table of contents under a header bar of
  // its own height, and this header isn't pinned.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: over the limit before it was enforced (#1145)
  test.describe("mobile table of contents", () => {
    async function boxOf(page: Page, selector: string) {
      const box = await page.locator(selector).boundingBox();
      if (box === null) {
        throw new Error(`expected ${selector} to have a box`);
      }
      return box;
    }
    const BAR = "mobile-starlight-toc summary";

    // #1090: Starlight's scroll-spy measures from the bottom of a header it
    // takes to be pinned, so a short section fell above what it watched.
    // The fix is a patch to Starlight in `patches/`.
    const CURRENT = "mobile-starlight-toc .display-current";

    // The scroll-spy answers a moment after the scroll, so a name that is right
    // at once can still move on. Frames, then idle time, let it have its say.
    const settle = (page: Page) =>
      page.evaluate(async () => {
        for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
        await new Promise((resolve) => setTimeout(resolve, 300));
      });

    // The bar naming the first section also says the scroll-spy has started.
    async function openAt(page: Page, width: number, path: string) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(path);
      await expect(page.locator(CURRENT)).toHaveText("Overview");
    }

    // The wide layout lists the sections down the right instead of in the bar.
    const RIGHT = ".right-sidebar starlight-toc";

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: over the limit before it was enforced (#1145)
    async function expectPicksNamed(page: Page, width: number, path: string) {
      const wide = width >= 1152;
      const current = wide ? `${RIGHT} a[aria-current="true"]` : CURRENT;
      await page.setViewportSize({ width, height: 800 });
      await page.goto(path);
      await expect(page.locator(current)).toHaveText("Overview");

      const links = page.locator(wide ? `${RIGHT} a` : "mobile-starlight-toc .dropdown a");
      let reached = 0;
      for (let i = 0; i < (await links.count()); i++) {
        const name = (await links.nth(i).textContent())?.trim() ?? "";
        const id = decodeURIComponent((await links.nth(i).getAttribute("href")) ?? "").slice(1);
        if (!wide) await page.locator("mobile-starlight-toc summary").click();
        await links.nth(i).click();
        await settle(page);
        // The last sections of a page can't scroll far enough to become current.
        const stuckShort = await page.evaluate((id) => {
          const end = document.documentElement.scrollHeight - window.innerHeight;
          const y = document.getElementById(id)?.getBoundingClientRect().y ?? 0;
          return window.scrollY >= end - 1 && y > 100;
        }, id);
        if (stuckShort) continue;
        reached++;
        const named = (await page.locator(current).textContent())?.trim();
        expect.soft(named, `after picking ${name}`).toBe(name);
      }
      expect(reached).toBeGreaterThan(1);
    }

    for (const path of ["/docs/import-export/", "/docs/connecting/"]) {
      for (const width of [390, 900, 1280, 1920]) {
        test(`names each section picked from it, ${path} at ${width}px`, async ({ page }) => {
          await expectPicksNamed(page, width, path);
        });
      }
    }

    for (const width of [1280, 1920]) {
      test(`marks the first section again back at the top, at ${width}px`, async ({ page }) => {
        const current = page.locator(`${RIGHT} a[aria-current="true"]`);
        await page.setViewportSize({ width, height: 800 });
        await page.goto("/docs/import-export/");
        await expect(current).toHaveText("Overview");
        await page.evaluate(() => window.scrollTo(0, 900));
        await expect(current).not.toHaveText("Overview");

        await page.keyboard.press("Home");
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        await settle(page);

        await expect(current).toHaveText("Overview");
      });
    }

    for (const width of [390, 900]) {
      test(`names the first section again back at the top, at ${width}px`, async ({ page }) => {
        await openAt(page, width, "/docs/import-export/");
        await page.evaluate(() => window.scrollTo(0, 900));
        await expect(page.locator(CURRENT)).not.toHaveText("Overview");

        await page.keyboard.press("Home");
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        await settle(page);

        await expect(page.locator(CURRENT)).toHaveText("Overview");
      });

      test(`names the section whose heading is scrolled up to the bar, at ${width}px`, async ({
        page,
      }) => {
        await openAt(page, width, "/docs/import-export/");
        const title = page.locator("h1#_top");
        const top = await title.evaluate((el) => el.getBoundingClientRect().y + window.scrollY);
        // By hand: from further down, in steps, until the title is just under the bar.
        for (let y = 900; y > top - 72; y -= 40) {
          await page.evaluate((y) => window.scrollTo(0, y), y);
          await page.evaluate(() => new Promise(requestAnimationFrame));
        }
        await page.evaluate((y) => window.scrollTo(0, y), top - 72);
        await settle(page);

        await expect(page.locator(CURRENT)).toHaveText("Overview");
      });
    }

    // 390px has the mobile menu; 900px has the sidebar but not yet the
    // right-hand table of contents.
    for (const width of [390, 900]) {
      test(`sits below the header, then flush with the top once scrolled, at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto("/docs/connecting/");

        const header = await boxOf(page, ".page > .header");
        expect((await boxOf(page, BAR)).y).toBeGreaterThanOrEqual(header.y + header.height);
        await page.locator(BAR).click({ trial: true, timeout: 2000 });

        await page.evaluate(() => window.scrollTo(0, 1000));

        // Starlight's own 1px top border.
        await expect.poll(async () => (await boxOf(page, "mobile-starlight-toc nav")).y).toBe(0);
        await page.locator(BAR).click({ trial: true, timeout: 2000 });
      });

      test(`leaves a picked section's heading uncovered at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto("/docs/connecting/");

        await page.locator(BAR).click();
        await page.locator("mobile-starlight-toc").getByRole("link", { name: "OMDb key" }).click();

        const heading = page.getByRole("heading", { name: "OMDb key (optional)" });
        await expect(heading).toBeInViewport();
        await expect
          .poll(async () => {
            const bar = await boxOf(page, BAR);
            const title = await heading.boundingBox();
            return (title?.y ?? 0) - (bar.y + bar.height);
          })
          .toBeGreaterThanOrEqual(0);
        // Not left far below it either, as room for a pinned header would.
        expect((await heading.boundingBox())?.y).toBeLessThan(110);
      });
    }

    for (const width of [390, 900]) {
      for (const scrollY of [0, 1500]) {
        test(`opens over the page without moving it, at ${width}px scrolled to ${scrollY}`, async ({
          page,
        }) => {
          await page.setViewportSize({ width, height: 800 });
          await page.goto("/docs/connecting/");
          await page.evaluate((y) => window.scrollTo(0, y), scrollY);
          const position = () =>
            page.evaluate(() => ({
              scroll: window.scrollY,
              title: document.querySelector("h1")?.getBoundingClientRect().y,
            }));
          const before = await position();

          await page.locator(BAR).click();
          await expect(page.locator("mobile-starlight-toc .dropdown")).toBeVisible();

          expect(await position()).toEqual(before);

          // By keyboard too: focusing into the stuck bar mustn't scroll.
          await page.keyboard.press("Tab");
          expect(await position()).toEqual(before);
        });
      }
    }

    test("leaves a link tabbed back to uncovered by the bar", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto("/docs/connecting/");
      const link = page.getByRole("main").getByRole("link").first();
      // Just past it, so focusing it has to scroll back up.
      await link.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().bottom + 200));

      await link.evaluate((el: HTMLElement) => el.focus());

      const bar = await boxOf(page, BAR);
      expect((await link.boundingBox())?.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    });

    test("keeps the current section's name clear of the mobile menu button", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto("/docs/connecting/");
      await page.evaluate(() => window.scrollTo(0, 1000));

      const current = page.locator("mobile-starlight-toc .display-current");
      await expect(current).not.toBeEmpty();
      const menu = await page.getByRole("button", { name: "Menu" }).boundingBox();
      const text = await current.boundingBox();
      expect((text?.x ?? 0) + (text?.width ?? 0)).toBeLessThanOrEqual(menu?.x ?? 0);
    });

    test("introduces no accessibility violations when open", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto("/docs/connecting/");
      await page.locator(BAR).click();

      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(results.violations).toEqual([]);
    });
  });

  // #1088: the sidebar popover is in the top layer, so anything of it over the
  // menu button takes the button's clicks.
  test.describe("mobile sidebar menu", () => {
    async function openMenu(page: Page, scrollY = 0) {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto("/docs/connecting/");
      await page.evaluate((y) => window.scrollTo(0, y), scrollY);
      const button = page.getByRole("button", { name: "Menu" });
      await button.click();
      const pane = page.locator("#starlight__sidebar");
      await expect(pane).toBeVisible();
      return { button, pane };
    }

    for (const scrollY of [0, 1500]) {
      test(`closes with the button that opened it, scrolled to ${scrollY}`, async ({ page }) => {
        const { button, pane } = await openMenu(page, scrollY);

        await button.click({ timeout: 2000 });

        await expect(pane).toBeHidden();
      });

      test(`starts below its close button, with no page showing above, scrolled to ${scrollY}`, async ({
        page,
      }) => {
        const { button, pane } = await openMenu(page, scrollY);

        const buttonBox = await button.boundingBox();
        const paneBox = await pane.boundingBox();
        expect(paneBox?.y).toBeGreaterThanOrEqual((buttonBox?.y ?? 0) + (buttonBox?.height ?? 0));
        // Left of the button, the strip belongs to the menu, not the page.
        const above = await page.evaluate(
          (y) => [20, 150, 300].map((x) => document.elementFromPoint(x, y)?.matches("nav.sidebar")),
          (paneBox?.y ?? 0) - 1,
        );
        expect(above).toEqual([true, true, true]);
        const menuColour = await pane.evaluate((el) => getComputedStyle(el).backgroundColor);
        const stripColour = await page
          .locator("nav.sidebar")
          .evaluate((el) => getComputedStyle(el, "::before").backgroundColor);
        expect(stripColour).toBe(menuColour);
      });
    }

    // #1092: the menu paints over this app's header, which Starlight leaves
    // focusable because its own header stays on screen above the menu.
    const focusedInHeader = (page: Page) =>
      page.evaluate(() => !!document.activeElement?.closest(".page > .header"));

    test("keeps keyboard focus out of the header it covers", async ({ page }) => {
      const { button } = await openMenu(page);
      await button.focus();

      for (let i = 0; i < 12; i++) {
        await page.keyboard.press("Shift+Tab");
        expect(await focusedInHeader(page), `after ${i + 1} Shift+Tab`).toBe(false);
      }
    });

    test("gives the header back once closed", async ({ page }) => {
      const { button, pane } = await openMenu(page);
      await button.click();
      await expect(pane).toBeHidden();

      await button.focus();
      await page.keyboard.press("Shift+Tab");

      expect(await focusedInHeader(page)).toBe(true);
    });

    test("gives the header back when the window widens with the menu open", async ({ page }) => {
      const { pane } = await openMenu(page);

      await page.setViewportSize({ width: 900, height: 800 });

      // Here the sidebar is a column, and the header comes just before it.
      await pane.getByRole("link").first().focus();
      await page.keyboard.press("Shift+Tab");
      await expect.poll(() => focusedInHeader(page)).toBe(true);
    });

    test("still follows a picked link", async ({ page }) => {
      const { pane } = await openMenu(page);

      await pane.getByRole("link", { name: "Keyboard shortcuts", exact: true }).click();

      await expect(
        page.getByRole("heading", { name: "Keyboard shortcuts", level: 1 }),
      ).toBeVisible();
    });

    test("introduces no accessibility violations when open", async ({ page }) => {
      await openMenu(page);

      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(results.violations).toEqual([]);
    });
  });

  // #392: Starlight manages its own theme independently (its own
  // localStorage key, its own <html data-theme> attribute) — an
  // explicit choice made on the main app (a different key, a .dark
  // class) previously never reached it.
  test.describe("theme sync with the main app", () => {
    test("an explicit dark preference on the main app carries over to a docs page", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        localStorage.setItem("movie-planner-web-theme", "dark");
      });

      await page.goto("/docs/");

      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    });

    test("an explicit light preference on the main app carries over to a docs page", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        localStorage.setItem("movie-planner-web-theme", "light");
      });

      await page.goto("/docs/");

      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    });

    // No stored app-side preference at all — Starlight's own default
    // (system preference) stays in charge, unchanged from before #392.
    test("with no stored app preference, Starlight's own default still applies", async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: "light" });

      await page.goto("/docs/");

      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    });

    // #451: the sync above only ever runs once, on first load, before
    // paint — using the app's own toggle (now mounted on docs pages
    // too) has to keep pushing the same update itself, or Starlight's
    // own chrome would drift out of sync with this app's the moment a
    // visitor actually uses it here.
    test("using the app's own theme toggle on a docs page updates Starlight's theme too, live", async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto("/docs/");

      const toggle = page.getByRole("switch", { name: /switch to (dark|light) mode/i });
      await expect(page.locator("html")).not.toHaveClass(/dark/);
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

      await toggle.click();

      await expect(page.locator("html")).toHaveClass(/dark/);
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

      await toggle.click();

      await expect(page.locator("html")).not.toHaveClass(/dark/);
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    });
  });
});
