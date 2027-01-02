import { describe, expect, test } from "bun:test";
import {
  cloudflareAnalyticsEnabled,
  contentSecurityPolicy,
  inlineScriptHashes,
  withSecurityHeaders,
} from "./csp";

// sha256 of "alert(1)".
const ALERT = "'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI='";

describe("inlineScriptHashes", () => {
  test("hashes each inline script once, whatever its attributes", () => {
    const pages = [
      '<script>alert(1)</script><script type="module">alert(1)</script>',
      '<script data-src="x">alert(1)</script>',
    ];
    expect(inlineScriptHashes(pages)).toEqual([ALERT]);
  });

  test("leaves out external and empty scripts", () => {
    const pages = ['<script type="module" src="/_astro/a.js"></script><script></script>'];
    expect(inlineScriptHashes(pages)).toEqual([]);
  });

  test("sees src however it's written", () => {
    const pages = ['<script src = "/a.js">x()</script><script defer src="/b.js">x()</script>'];
    expect(inlineScriptHashes(pages)).toEqual([]);
  });

  test("isn't fooled by a name that only ends or starts like src", () => {
    const pages = ['<script datasrc="x" srcset="y">alert(1)</script>'];
    expect(inlineScriptHashes(pages)).toEqual([ALERT]);
  });

  test("keeps them in a stable order, over several lines", () => {
    const pages = ["<script>\nb()\n</script>", "<script>a()</script>"];
    const hashes = inlineScriptHashes(pages);
    expect(hashes).toHaveLength(2);
    expect(inlineScriptHashes([...pages].reverse())).toEqual(hashes);
  });
});

describe("contentSecurityPolicy", () => {
  const directives = new Map(
    contentSecurityPolicy([ALERT])
      .split("; ")
      .map((directive) => {
        const [name, ...values] = directive.split(" ");
        return [name, values];
      }),
  );

  test("runs only this site's scripts and the hashed inline ones", () => {
    expect(directives.get("script-src")).toEqual(["'self'", ALERT]);
    expect(directives.get("default-src")).toEqual(["'self'"]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
    expect(directives.get("form-action")).toEqual(["'self'"]);
  });

  test("also runs Cloudflare's beacon where the build asks for analytics", () => {
    const policy = contentSecurityPolicy([ALERT], { cloudflareAnalytics: true });
    expect(policy).toContain(`script-src 'self' https://static.cloudflareinsights.com ${ALERT};`);
  });

  test("refuses to be framed", () => {
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
  });

  test("reaches any HTTPS server, since the calendar is the visitor's own", () => {
    expect(directives.get("connect-src")).toEqual(["'self'", "https:"]);
    expect(directives.get("img-src")).toEqual(["'self'", "https:", "data:", "blob:"]);
  });

  test("allows inline styles and embedded fonts", () => {
    expect(directives.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directives.get("font-src")).toEqual(["'self'", "data:"]);
  });

  test("shows trailers from YouTube only", () => {
    expect(directives.get("frame-src")).toEqual([
      "https://www.youtube-nocookie.com",
      "https://www.youtube.com",
    ]);
  });
});

describe("cloudflareAnalyticsEnabled", () => {
  test("is off unless the variable is exactly true", () => {
    expect(cloudflareAnalyticsEnabled({})).toBe(false);
    expect(cloudflareAnalyticsEnabled({ CLOUDFLARE_WEB_ANALYTICS: "" })).toBe(false);
    expect(cloudflareAnalyticsEnabled({ CLOUDFLARE_WEB_ANALYTICS: "false" })).toBe(false);
    expect(cloudflareAnalyticsEnabled({ CLOUDFLARE_WEB_ANALYTICS: "true" })).toBe(true);
  });
});

describe("withSecurityHeaders", () => {
  const result = withSecurityHeaders("/_astro/*\n  Cache-Control: x\n", "default-src 'self'");

  test("adds the headers for every path and keeps what was there", () => {
    expect(result).toBe(
      [
        "/_astro/*",
        "  Cache-Control: x",
        "",
        "/*",
        "  Content-Security-Policy: default-src 'self'",
        "  Referrer-Policy: strict-origin-when-cross-origin",
        "  X-Content-Type-Options: nosniff",
        "",
      ].join("\n"),
    );
  });

  test("keeps a line of exactly the limit", () => {
    const room = 2000 - "  Content-Security-Policy: ".length;
    expect(() => withSecurityHeaders("", "x".repeat(room))).not.toThrow();
    expect(() => withSecurityHeaders("", "x".repeat(room + 1))).toThrow("2001");
  });

  test("refuses a line Cloudflare would drop", () => {
    expect(() => withSecurityHeaders("", "x".repeat(2000))).toThrow("2000");
  });
});
