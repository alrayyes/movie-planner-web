import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { lighthouseSpec } from "./lighthouse-pin";

// #1148: the version has to sit in a manifest Dependabot reads, or it drifts.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("runs the exact version the stub manifest pins", () => {
  const { devDependencies } = JSON.parse(read(".github/lighthouse/package.json"));
  expect(devDependencies.lighthouse).toMatch(/^\d+\.\d+\.\d+$/);
  expect(lighthouseSpec).toBe(`lighthouse@${devDependencies.lighthouse}`);
});

test("Dependabot watches the stub manifest", () => {
  expect(read(".github/dependabot.yml")).toMatch(
    /package-ecosystem: npm\n {4}directory: \/\.github\/lighthouse\n/,
  );
});
