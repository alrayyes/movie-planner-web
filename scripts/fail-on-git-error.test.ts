import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// gitleaks logs whatever git writes to stderr as a `[git]` error and still
// exits 0, having read part of the history or none of it
// (alrayyes/hush-hush#1186).
const guard = "scripts/fail-on-git-error.sh";

function run(script: string) {
  const result = Bun.spawnSync(["sh", guard, "sh", "-c", script]);
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

describe("the guard around the secret scan", () => {
  // As gitleaks prints it, colour codes and all.
  const gitError = "printf '\\033[31mERR\\033[0m \\033[1m[git] error: no objects\\033[0m\\n'";

  test("fails on a git error the command exited 0 over", () => {
    const { code, output } = run(`${gitError} >&2`);
    expect(output).toContain("[git] error: no objects");
    expect(code).toBe(1);
  });

  test("fails on a git error written to stdout", () => {
    expect(run(gitError).code).toBe(1);
  });

  test("passes a clean run and keeps its output", () => {
    const { code, output } = run("echo 'no leaks found' >&2");
    expect(output).toContain("no leaks found");
    expect(code).toBe(0);
  });

  test("keeps the command's own failure", () => {
    expect(run("exit 3").code).toBe(3);
  });

  test("wraps the scan the workflow runs", () => {
    const workflow = readFileSync(".github/workflows/gitleaks.yml", "utf8");
    expect(workflow).toMatch(/run: \|\n +\.\/scripts\/fail-on-git-error\.sh docker run /);
  });
});
