import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// On a pull request actions/checkout leaves a detached merge ref and no local
// branch, so `--branches --tags` alone never reaches the pull request's own
// commits (alrayyes/hush-hush#1182). This runs the workflow's log options
// against a repository in that state.
const workflow = readFileSync(".github/workflows/gitleaks.yml", "utf8");
const logOpts = /--log-opts="([^"]*)"/.exec(workflow)?.[1]?.split(" ") ?? [];

const dir = mkdtempSync(join(tmpdir(), "gitleaks-scan-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A git hook exports GIT_DIR and friends, which would point at this checkout.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: dir, env });
  if (!result.success) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}
function commit(message: string): string {
  git("commit", "--quiet", "--allow-empty", "--message", message);
  return git("rev-parse", "HEAD");
}

describe("the secret scan's log options", () => {
  git("init", "--quiet", "--initial-branch=main");
  const base = commit("base");
  const tagged = commit("on a tag only");
  git("tag", "v1.0.0");
  git("reset", "--quiet", "--hard", base);
  const branched = commit("on a branch");
  git("branch", "other");
  git("checkout", "--quiet", "--detach");
  git("branch", "--quiet", "--delete", "--force", "main");
  const head = commit("a pull request's own commit");

  const scanned = () => git("log", "--format=%H", ...logOpts).split("\n");

  test("reach a detached commit that is on no branch or tag", () => {
    expect(scanned()).toContain(head);
  });

  test("still reach what branches and tags hold", () => {
    git("checkout", "--quiet", "--detach", base);
    expect(scanned()).toContain(branched);
    expect(scanned()).toContain(tagged);
  });

  // `git log -p` prints no patch for a merge commit unless asked to, so a line
  // typed in while resolving one went unread (alrayyes/hush-hush#1185).
  test("read the lines only a merge resolution adds", () => {
    git("checkout", "--quiet", "--detach", base);
    commit("ours");
    git("merge", "--quiet", "--no-ff", "--no-commit", "other");
    writeFileSync(join(dir, "resolution.txt"), "typed while merging\n");
    git("add", "resolution.txt");
    commit("merge");
    expect(git("log", "--patch", ...logOpts)).toContain("+typed while merging");
  });
});
