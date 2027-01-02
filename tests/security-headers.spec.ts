import { expect, type Page, test } from "@playwright/test";

// Only a browser enforces a content security policy, so nothing below this
// layer can tell that a script is blocked or that the app's own still run.

async function recordViolations(page: Page): Promise<string[]> {
  const violations: string[] = [];
  await page.exposeFunction("reportViolation", (violation: string) => violations.push(violation));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      const report = window as unknown as { reportViolation(violation: string): void };
      report.reportViolation(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  return violations;
}

test("every page is sent with the security headers", async ({ request }) => {
  for (const path of ["/", "/docs/", "/no-such-page"]) {
    const headers = (await request.get(path)).headers();
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  }
});

test("an injected third-party script is blocked", async ({ page }) => {
  const violations = await recordViolations(page);
  await page.route("https://evil.example/x.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "window.injected = true;" }),
  );
  await page.goto("/");
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.src = "https://evil.example/x.js";
    document.body.append(script);
  });

  await expect.poll(() => violations).toEqual(["script-src-elem https://evil.example/x.js"]);
  expect(await page.evaluate(() => "injected" in window)).toBe(false);
});

test("the Cloudflare Web Analytics beacon runs", async ({ page }) => {
  const violations = await recordViolations(page);
  const beacon = "https://static.cloudflareinsights.com/beacon.min.js/v1";
  await page.route(beacon, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "window.beaconRan = true;" }),
  );
  await page.goto("/");
  await page.addScriptTag({ url: beacon });

  expect(await page.evaluate(() => "beaconRan" in window)).toBe(true);
  expect(violations).toEqual([]);
});

test("the privacy page says the site is measured", async ({ page }) => {
  await page.goto("/privacy");

  await expect(page.getByRole("main")).toContainText("Cloudflare Web Analytics");
  await expect(page.getByRole("main")).toContainText("largest image on the page");
  await expect(page.getByRole("main")).not.toContainText("analytics service of any kind");
});

test("the app's own inline scripts and the docs run without violations", async ({ page }) => {
  const violations = await recordViolations(page);
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  // A soft navigation runs the next page's scripts under this page's policy.
  await page.getByRole("navigation").getByRole("link", { name: "Settings" }).first().click();
  await expect(page).toHaveURL(/\/settings/);
  await page.waitForLoadState("networkidle");
  await page.goto("/docs/logging/");
  await page.waitForLoadState("networkidle");

  expect(violations).toEqual([]);
});
