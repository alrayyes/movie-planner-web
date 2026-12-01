import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// #1066: Vale and its style packages come from one image, pinned in one stub
// Dockerfile. scripts/vale.sh reads that line for the hooks, the package
// script and CI, so nothing downloads Vale or its styles.
const IMAGE = /^FROM ghcr\.io\/alrayyes\/vale:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/m;

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("Vale image", () => {
  test("is pinned by tag and digest", () => {
    expect(read(".github/vale/Dockerfile")).toMatch(IMAGE);
  });

  test("is read from that pin by the wrapper", () => {
    expect(read("scripts/vale.sh")).toContain(
      "image=$(sed -n 's/^FROM //p' .github/vale/Dockerfile)",
    );
  });

  test("is what the lint script and the commit hook run", () => {
    expect(read("scripts/lint-prose.sh")).toContain("./scripts/vale.sh");
    expect(read("lefthook.yml")).toContain("run: ./scripts/vale.sh {staged_files}");
  });

  test("carries the styles, so none are downloaded", () => {
    expect(read(".vale.ini")).not.toMatch(/^Packages/m);
    expect(read("scripts/lint-prose.sh")).not.toContain("vale sync");
  });

  test("is not pinned a second time", () => {
    for (const path of [
      ".github/workflows/ci.yml",
      ".github/workflows/prose.yml",
      "lefthook.yml",
      "scripts/lint-prose.sh",
      "scripts/vale.sh",
    ]) {
      expect(read(path)).not.toContain("jdkato/vale");
      expect(read(path)).not.toContain("ghcr.io/alrayyes/vale:");
    }
  });

  test("wakes the style job when the pin or the wrapper changes", () => {
    const { on } = Bun.YAML.parse(read(".github/workflows/prose.yml")) as {
      on: Record<"push" | "pull_request", { paths: string[] }>;
    };
    for (const { paths } of [on.push, on.pull_request]) {
      expect(paths).toContain(".github/vale/Dockerfile");
      expect(paths).toContain("scripts/vale.sh");
    }
  });

  // Dependabot merges on the required checks alone, and prose.yml isn't one: a
  // bad image bump has to fail a job ci-status waits for.
  test("runs in a job the merge gate waits for", () => {
    const { jobs } = Bun.YAML.parse(read(".github/workflows/ci.yml")) as {
      jobs: Record<string, { needs?: string[]; steps: { run?: string }[] }>;
    };
    expect(jobs.prose?.steps.map((step) => step.run)).toContain("./scripts/lint-prose.sh");
    expect(jobs["ci-status"]?.needs).toContain("prose");
  });

  test("is bumped by Dependabot", () => {
    expect(read(".github/dependabot.yml")).toContain("directory: /.github/vale\n");
  });

  test("is what contributors are told about", () => {
    expect(read("CONTRIBUTING.md")).toContain("scripts/vale.sh");
    expect(read("CONTRIBUTING.md")).not.toContain("jdkato/vale");
  });
});
