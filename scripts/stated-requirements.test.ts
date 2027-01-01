import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// #1146: what a new contributor is told to install, and what the site says it's built with.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const { packageManager } = JSON.parse(read("package.json")) as { packageManager: string };
const minimum = packageManager.replace(/^bun@(\d+\.\d+).*$/, "$1");

describe("stated requirements", () => {
  test.each(["README.md", "CONTRIBUTING.md"])(
    "%s names the bun that packageManager pins",
    (doc) => {
      expect(read(doc)).toContain(`[bun](https://bun.sh) ${minimum} or newer.`);
    },
  );

  test("humans.txt lists Svelte", () => {
    expect(read("public/humans.txt")).toMatch(/Components:.*\bSvelte\b/);
  });
});
