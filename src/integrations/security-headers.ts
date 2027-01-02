import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import {
  cloudflareAnalyticsEnabled,
  contentSecurityPolicy,
  inlineScriptHashes,
  withSecurityHeaders,
} from "../lib/security/csp";

// Astro's own `security.csp` writes a <meta> tag per page, which the client
// router doesn't support and which can't carry frame-ancestors. So the build
// hashes what it produced and sends one policy as a header.
export function securityHeaders(): AstroIntegration {
  return {
    name: "security-headers",
    hooks: {
      "astro:build:done": async ({ dir }) => {
        const root = fileURLToPath(dir);
        const files = await readdir(root, { recursive: true });
        const pages = await Promise.all(
          files.filter((f) => f.endsWith(".html")).map((f) => readFile(join(root, f), "utf8")),
        );
        const headers = join(root, "_headers");
        const policy = contentSecurityPolicy(inlineScriptHashes(pages), {
          cloudflareAnalytics: cloudflareAnalyticsEnabled(process.env),
        });
        await writeFile(headers, withSecurityHeaders(await readFile(headers, "utf8"), policy));
      },
    },
  };
}
