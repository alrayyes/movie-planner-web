import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// #729: the lint config as linting.md and browser-compat.md describe it.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("lefthook.yml", () => {
  const lefthook = Bun.YAML.parse(read("lefthook.yml")) as {
    output?: string[];
    "pre-commit"?: { jobs?: { name: string; glob?: string }[] };
  };

  test("prints only failures", () => {
    expect(lefthook.output).toEqual(["failure"]);
  });

  test("the pre-commit biome job covers CSS too", () => {
    const biome = lefthook["pre-commit"]?.jobs?.find((job) => job.name === "biome");
    expect(biome?.glob).toMatch(/\bcss\b/);
  });
});

describe("biome.json", () => {
  const biome = JSON.parse(read("biome.json")) as {
    $schema: string;
    linter: { rules: { suspicious?: { useBaseline?: string } } };
  };
  const pkg = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> };

  test("warns on CSS outside Baseline widely available, and never fails the build for it", () => {
    expect(biome.linter.rules.suspicious?.useBaseline).toBe("warn");
  });

  // #837: a URL pinned to a version had to be edited by hand on every Biome
  // bump, which failed Dependabot's pull request. The package ships its own
  // schema, so pointing at that can't drift from what's installed.
  test("its $schema is the schema file inside the installed Biome package", () => {
    expect(biome.$schema).toBe("./node_modules/@biomejs/biome/configuration_schema.json");
    expect(existsSync(new URL(`../${biome.$schema}`, import.meta.url))).toBe(true);
  });
});

// #1145: rules beyond the recommended set, checked by running Biome itself.
const root = fileURLToPath(new URL("..", import.meta.url));

const lint = (code: string, name: string) => {
  const dir = mkdtempSync(join(root, "scripts/lint-probe-"));
  try {
    writeFileSync(join(dir, name), code);
    return Bun.spawnSync(["bunx", "biome", "lint", join(dir, name)], { cwd: root }).exitCode;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const branches = Array.from({ length: 16 }, (_, i) => `  if (n === ${i}) return ${i};`).join("\n");

const EXCUSED: Record<string, number> = {
  "scripts/claude-md.test.ts": 1,
  "scripts/playwright-image.ts": 1,
  "src/components/CalendarOverview.svelte": 1,
  "src/components/LogViewingWizard.svelte": 1,
  "src/lib/caldav/ical.ts": 2,
  "src/lib/changelog/parse.ts": 1,
  "src/lib/movie-log/filter-viewings.ts": 1,
  "src/lib/movie-log/import-rows.ts": 2,
  "src/lib/movie-log/run-import.ts": 1,
  "src/lib/venue/refresh-maps.ts": 1,
  "src/lib/webmcp/tools/import-viewings-tool.ts": 1,
  "tests/docs.spec.ts": 2,
  "tests/support/mock-caldav.ts": 1,
};

describe("lint rules", () => {
  test("passes clean code, so a failure below is the rule's", () => {
    expect(lint("export const a = 1;\n", "a.ts")).toBe(0);
  });

  test.each([
    [
      "a function over complexity 15",
      `export function f(n: number) {\n${branches}\n  return n;\n}\n`,
      "a.ts",
    ],
    ["a thrown string", 'export function f() {\n  throw "text";\n}\n', "a.ts"],
    ["a skipped test", 'test.skip("a", () => {});\n', "a.test.ts"],
    ["an export from a test file", 'export const a = 1;\ntest("a", () => {});\n', "a.test.ts"],
  ])("fails on %s", (_name, code, path) => {
    expect(lint(code, path)).not.toBe(0);
  });

  // The functions that were over the limit when the rule landed. A number here
  // only ever goes down.
  test("no new function is excused from the complexity limit", () => {
    const excused: Record<string, number> = {};
    for (const path of new Bun.Glob("{scripts,src,tests,test}/**/*.{ts,svelte,astro}").scanSync(
      root,
    )) {
      const count = read(path).match(
        /^\s*\/\/ biome-ignore(-all|-start)? lint\/complexity\/noExcessiveCognitiveComplexity/gm,
      )?.length;
      if (count) excused[path] = count;
    }
    expect(excused).toEqual(EXCUSED);
  });
});

describe("CONTRIBUTING.md", () => {
  test("lists every lint script in package.json", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    const contributing = read("CONTRIBUTING.md");
    for (const script of Object.keys(pkg.scripts).filter((name) => name.startsWith("lint:"))) {
      expect(contributing).toContain(`bun run ${script}`);
    }
  });
});
