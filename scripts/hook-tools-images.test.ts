import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// #1082: ltex, gitleaks and ShellCheck run from images pinned in stub
// Dockerfiles, the one place each version is written and the one a dependency
// bot reads. Nothing downloads or installs them.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const PINS = {
  ".github/ltex/Dockerfile":
    /^FROM ghcr\.io\/alrayyes\/ltex-cli-plus:\d+\.\d+\.\d+(-fix\d+)?@sha256:[0-9a-f]{64}$/m,
  ".github/gitleaks/Dockerfile":
    /^FROM ghcr\.io\/gitleaks\/gitleaks:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/m,
  ".github/shellcheck/Dockerfile":
    /^FROM koalaman\/shellcheck:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/m,
} as const;

describe("hook tool images", () => {
  for (const [path, pattern] of Object.entries(PINS)) {
    test(`${path} pins by tag and digest`, () => {
      expect(read(path)).toMatch(pattern);
    });

    test(`${path} is bumped by Dependabot, with a cooldown and a major group`, () => {
      const { updates } = Bun.YAML.parse(read(".github/dependabot.yml")) as {
        updates: {
          "package-ecosystem": string;
          directory?: string;
          cooldown?: unknown;
          groups?: Record<string, { "update-types": string[] }>;
        }[];
      };
      const dir = path.replace("/Dockerfile", "");
      const entry = updates.find(
        (u) => u["package-ecosystem"] === "docker" && u.directory === `/${dir}`,
      );
      expect(entry).toBeDefined();
      expect(entry?.cooldown).toBeDefined();
      const types = Object.values(entry?.groups ?? {}).map((g) => g["update-types"].join());
      expect(types).toContain("minor,patch");
      expect(types).toContain("major");
    });
  }

  test("ltex is not downloaded", () => {
    const script = read("scripts/lint-mechanics.sh");
    expect(script).not.toContain("curl");
    expect(script).not.toContain("VERSION=");
    expect(script).not.toContain(".cache");
  });

  test("gitleaks is not installed with Go", () => {
    const workflow = read(".github/workflows/gitleaks.yml");
    expect(workflow).not.toContain("go install");
    expect(workflow).not.toContain("setup-go");
    expect(workflow).not.toContain("GITLEAKS_VERSION");
    expect(workflow).toContain("docker build --tag gitleaks .github/gitleaks");
  });

  test("ShellCheck runs through the hook wrapper, never from PATH", () => {
    for (const path of ["lefthook.yml", ".github/workflows/prose.yml"]) {
      expect(read(path)).toContain("./scripts/hook-tool.sh shellcheck");
      expect(read(path)).not.toMatch(/(^|&& )shellcheck /m);
    }
  });

  test("the wrapper's own cases run in the pre-push hook", () => {
    expect(read("lefthook.yml")).toContain("./scripts/test-hook-tool.sh");
  });

  test("a change to a pin or a wrapper wakes the jobs that use it", () => {
    const { on } = Bun.YAML.parse(read(".github/workflows/prose.yml")) as {
      on: Record<"push" | "pull_request", { paths: string[] }>;
    };
    for (const { paths } of [on.push, on.pull_request]) {
      for (const path of [
        ".github/ltex/Dockerfile",
        ".github/shellcheck/Dockerfile",
        "scripts/hook-tool.sh",
        "scripts/test-hook-tool.sh",
      ]) {
        expect(paths).toContain(path);
      }
    }
  });

  test("contributors are not told to expect a download", () => {
    expect(read("CONTRIBUTING.md")).not.toContain("300 MB");
  });

  test("lists each path filter once", () => {
    const { on } = Bun.YAML.parse(read(".github/workflows/prose.yml")) as {
      on: Record<"push" | "pull_request", { paths: string[] }>;
    };
    for (const { paths } of [on.push, on.pull_request]) {
      expect(new Set(paths).size).toBe(paths.length);
    }
  });

  test("CI runs the wrapper's cases and ShellChecks it", () => {
    const prose = read(".github/workflows/prose.yml");
    expect(prose).toContain("./scripts/test-hook-tool.sh");
    expect(prose).toContain("scripts/hook-tool.sh scripts/test-hook-tool.sh");
  });

  test("the wrapper reads pins from .github and nowhere else", () => {
    const script = read("scripts/hook-tool.sh");
    expect(script).toContain(".github 2>/dev/null");
    expect(script).not.toMatch(/grep[^\n]*\s\.(?!github\b)[a-z]+\s/);
  });
});
