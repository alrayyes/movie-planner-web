import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// A late `edited` event carries the old head. Unless the concurrency group
// names the head, it cancels the new head's run and the required check never
// reports.
test("pr-title only cancels runs of the same head", () => {
  const { concurrency } = Bun.YAML.parse(
    readFileSync(new URL("../.github/workflows/pr-title.yml", import.meta.url), "utf8"),
  ) as { concurrency: { group: string } };
  expect(concurrency.group).toContain(`\${{ github.event.pull_request.head.sha }}`);
});
