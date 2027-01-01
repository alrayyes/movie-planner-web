import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// #1143: a flaky test has to show up, the suite runs again only when its server
// died, results don't depend on the machine, and a push starts no browser.
const root = join(import.meta.dir, "..");

async function ciConfig() {
  const script = `const { default: c } = await import("./playwright.config.ts");
    console.log(JSON.stringify({ ...c, tz: process.env.TZ }));`;
  const run = Bun.spawn(["bun", "-e", script], {
    cwd: root,
    env: { ...process.env, CI: "true", TZ: "Pacific/Auckland" },
    stdout: "pipe",
  });
  return JSON.parse(await new Response(run.stdout).text());
}

// Runs scripts/e2e-ci.sh against a stand-in `bun` that fails `failures` times.
async function e2eCi(output: string, failures: number) {
  const dir = await mkdtemp(join(tmpdir(), "e2e-ci-"));
  try {
    const calls = join(dir, "calls");
    await writeFile(calls, "");
    await writeFile(join(dir, "output"), output);
    await writeFile(
      join(dir, "bun"),
      `#!/bin/sh\necho run >> "${calls}"\n[ "$(wc -l < "${calls}")" -gt ${failures} ] && exit 0\ncat "${dir}/output"\nexit 1\n`,
    );
    await chmod(join(dir, "bun"), 0o755);
    const run = Bun.spawn([join(root, "scripts", "e2e-ci.sh")], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      stdout: "ignore",
      stderr: "ignore",
    });
    const status = await run.exited;
    const runs = (await readFile(calls, "utf8")).trim().split("\n").length;
    return { status, runs };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("end-to-end policy", () => {
  test("CI fails a test that passed only on retry", async () => {
    expect((await ciConfig()).failOnFlakyTests).toBe(true);
  });

  test("the time zone and locale don't come from the machine", async () => {
    const config = await ciConfig();
    expect(config.tz).toBe("UTC");
    expect(config.use).toMatchObject({ timezoneId: "UTC", locale: "en-US" });
  });

  test("a failing assertion doesn't run the suite again", async () => {
    expect(await e2eCi("Error: expect(locator).toBeVisible() failed\n", 1)).toEqual({
      status: 1,
      runs: 1,
    });
  });

  test("a dead web server gets the suite one more run", async () => {
    const dead = "page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:4321/\n";
    expect(await e2eCi(dead, 1)).toEqual({ status: 0, runs: 2 });
    expect(await e2eCi(dead, 2)).toEqual({ status: 1, runs: 2 });
  });

  test("CI runs the suite through that script", async () => {
    const workflow = await readFile(join(root, ".github", "workflows", "ci.yml"), "utf8");
    expect(workflow).toContain("./scripts/e2e-ci.sh");
    expect(workflow).not.toMatch(/test:e2e \|\|/);
  });

  test("a push starts no browser", async () => {
    const hooks = Bun.YAML.parse(await readFile(join(root, "lefthook.yml"), "utf8"));
    const commands = JSON.stringify((hooks as Record<string, unknown>)["pre-push"]);
    expect(commands).toContain("test:unit");
    expect(commands).not.toMatch(/test:e2e|playwright test|bun run test(?![:\w])/);
  });
});
