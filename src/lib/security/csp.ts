import { createHash } from "node:crypto";

const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
const SRC = /\ssrc\s*=/;

// Cloudflare ignores a longer line in _headers, which would drop the policy
// without a word.
const MAX_LINE = 2000;

export function inlineScriptHashes(pages: string[]): string[] {
  const hashes = new Set<string>();
  for (const page of pages) {
    for (const match of page.matchAll(INLINE_SCRIPT)) {
      const [, attributes, body] = match as unknown as [string, string, string];
      if (!body || SRC.test(attributes)) continue;
      hashes.add(`'sha256-${createHash("sha256").update(body).digest("base64")}'`);
    }
  }
  return [...hashes].sort();
}

// Cloudflare can add its Web Analytics beacon to the pages it serves. Whoever
// builds the site says whether it does, since other hosts don't. The beacon
// reports to this origin or cloudflareinsights.com, both within connect-src.
const ANALYTICS = "https://static.cloudflareinsights.com";

export function cloudflareAnalyticsEnabled(env: Record<string, string | undefined>): boolean {
  return env.CLOUDFLARE_WEB_ANALYTICS === "true";
}

// The calendar server is whatever the visitor enters, so connect-src and
// img-src allow any HTTPS host. Scripts are the part that stays closed.
// Styles stay open to inline: the sheet is inlined and Leaflet positions by
// style attribute.
export function contentSecurityPolicy(
  scriptHashes: string[],
  { cloudflareAnalytics = false }: { cloudflareAnalytics?: boolean } = {},
): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...(cloudflareAnalytics ? [ANALYTICS] : []), ...scriptHashes].join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' https:",
    "frame-src https://www.youtube-nocookie.com https://www.youtube.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function withSecurityHeaders(headers: string, policy: string): string {
  const lines = [
    "/*",
    `  Content-Security-Policy: ${policy}`,
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  X-Content-Type-Options: nosniff",
  ];
  const long = lines.find((line) => line.length > MAX_LINE);
  if (long) throw new Error(`a _headers line is over ${MAX_LINE} characters: ${long.length}`);
  return [headers, ...lines, ""].join("\n");
}
