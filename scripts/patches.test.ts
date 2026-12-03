import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// `bun install` only warns when a patch's version no longer matches, and
// installs the package unpatched. This is what fails instead.
describe("patched dependencies", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));

  test("Starlight's patch is for the installed version, and applied (#1090)", () => {
    const version = pkg.dependencies["@astrojs/starlight"];
    expect(Object.keys(pkg.patchedDependencies ?? {})).toContain(`@astrojs/starlight@${version}`);
    const toc = readFileSync(
      "node_modules/@astrojs/starlight/dist/components-internals/TableOfContents/starlight-toc.js",
      "utf8",
    );
    expect(toc).toContain("movie-planner-web#1090");
  });
});
