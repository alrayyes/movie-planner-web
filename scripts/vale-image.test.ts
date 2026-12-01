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
    expect(read("scripts/vale.sh")).toContain(".github/vale/Dockerfile");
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
    for (const path of [".github/workflows/prose.yml", "scripts/lint-prose.sh"]) {
      expect(read(path)).not.toContain("jdkato/vale");
      expect(read(path)).not.toContain("ghcr.io/alrayyes/vale:");
    }
  });

  test("is bumped by Dependabot", () => {
    expect(read(".github/dependabot.yml")).toContain("directory: /.github/vale\n");
  });

  test("is what contributors are told about", () => {
    expect(read("CONTRIBUTING.md")).toContain("scripts/vale.sh");
    expect(read("CONTRIBUTING.md")).not.toContain("jdkato/vale");
  });
});
