# 8. The build hashes its inline scripts for the security policy

Status: accepted

## Context

The app keeps calendar passwords in the browser, so a script that gets into a
page can read them. It had no content security policy.

## Decision

After the build, an integration hashes every inline script in the built pages
and adds one `Content-Security-Policy` header to `_headers`, beside `nosniff`
and a `Referrer-Policy`.

Astro's own `security.csp` was rejected. It writes a `<meta>` tag per page,
which its client router doesn't support and which can't set `frame-ancestors`.

## Consequences

- Only this site's scripts and the hashed inline ones run.
- `connect-src` and `img-src` allow any HTTPS host, because the calendar server
  is whatever the visitor enters. The policy doesn't stop a script that does run
  from sending data out.
- Inline styles stay allowed.
- A script the host adds at the edge is blocked. The exception is Cloudflare's
  Web Analytics beacon, in a build with `CLOUDFLARE_WEB_ANALYTICS=true`
  (#1180, #1183).

Source: issues #1142, #1180 and #1183, and `src/lib/security/csp.ts`.
