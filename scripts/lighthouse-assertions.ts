// The Lighthouse 13 insight audits behind #799. Lighthouse CI 0.15 bundles
// Lighthouse 12, which has none of these IDs, so scripts/lighthouse.ts runs
// Lighthouse 13 through bunx, not as a devDependency (its tree carries
// advisories `bun audit` fails on), and checks them here. The version is pinned
// in .github/lighthouse/package.json.
//
// unused-javascript warns: how much of a bundle a page leaves unused is worth
// seeing, and no reason to fail a build (#1148).
//
// network-dependency-tree-insight stays at warn because it can't reach 1 on a
// page that has a script. Lighthouse fails it when any critical chain is two
// requests or longer, and the document counts as the first, so one high-priority
// script or manifest.json is enough. modulepreload links flatten the real
// module chain to one level and the audit still scores 0; bundling into one
// file would fail it the same way. It reports no LCP saving either (#942).
const ASSERTIONS: Record<string, "warn" | "error"> = {
  "cache-insight": "error",
  "document-latency-insight": "error",
  "render-blocking-insight": "error",
  "network-dependency-tree-insight": "warn",
  "unused-javascript": "warn",
};

export type AuditReport = Record<string, { score: number | null } | undefined>;
export type Finding = { id: string; level: "warn" | "error"; score: number | null };

export function checkAudits(audits: AuditReport): Finding[] {
  const findings: Finding[] = [];
  for (const [id, level] of Object.entries(ASSERTIONS)) {
    const score = audits[id]?.score ?? null;
    if (score === null || score < 1) findings.push({ id, level, score });
  }
  return findings;
}
