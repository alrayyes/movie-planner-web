import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// #1078: a step that diffs the pull request has to fail when the diff does.
// Swallowed, it reads as "nothing changed", the checks it gates are skipped and
// ci-status counts a skip as a pass. Each step runs here as GitHub would run it,
// against a stub git.
type Step = { id?: string; run?: string; shell?: string };

const root = join(import.meta.dir, "..");
const { jobs } = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, { steps: Step[] }>;
};

function runStep(job: string, id: string, git: string) {
  const step = jobs[job]?.steps.find((s) => s.id === id);
  const dir = mkdtempSync(join(tmpdir(), "diff-step-"));
  writeFileSync(join(dir, "git"), `#!/bin/sh\n${git}\n`, { mode: 0o755 });
  const output = join(dir, "output");
  writeFileSync(output, "");
  // GitHub's default shell is `bash -e`; `shell: bash` adds `-o pipefail`.
  const flags = step?.shell === "bash" ? ["-eo", "pipefail"] : ["-e"];
  const { exitCode } = Bun.spawnSync(["bash", ...flags, "-c", step?.run ?? "exit 127"], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_OUTPUT: output,
      BASE: "base",
      HEAD: "head",
    },
  });
  return { exitCode, output: readFileSync(output, "utf8") };
}

const failingDiff = '[ "$1" != diff ]';
const diffPrinting = (lines: string[]) =>
  `[ "$1" != diff ] || printf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")}`;

describe("changes: which groups changed", () => {
  test("fails when the diff fails", () => {
    expect(runStep("changes", "groups", failingDiff).exitCode).not.toBe(0);
  });

  test("writes the groups a working diff wakes", () => {
    const { exitCode, output } = runStep("changes", "groups", diffPrinting(["README.md"]));
    expect(exitCode).toBe(0);
    expect(output).toContain("test=true\n");
    expect(output).toContain("lint=false\n");
  });
});

describe("mutation: changed lines in src/lib", () => {
  test("fails when the diff fails", () => {
    expect(runStep("mutation", "ranges", failingDiff).exitCode).not.toBe(0);
  });

  test("writes the lines a working diff changed", () => {
    const diff = ["+++ b/src/lib/example.ts", "@@ -1 +1,2 @@"];
    const { exitCode, output } = runStep("mutation", "ranges", diffPrinting(diff));
    expect(exitCode).toBe(0);
    expect(output).toBe("ranges=src/lib/example.ts:1-2\n");
  });
});
