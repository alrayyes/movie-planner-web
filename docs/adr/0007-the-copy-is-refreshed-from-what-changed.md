# 7. The browser's copy is refreshed from what changed

Status: accepted

## Context

[ADR 6](0006-viewings-are-cached-in-the-browser.md) shows pages from a copy in
the browser, but every page load still downloaded the whole calendar behind it.

## Decision

The copy keeps the server's sync token and the address of each viewing. A
refresh sends one `sync-collection` REPORT (RFC 6578) and applies the events
that were added, edited or removed. Without a token it asks for everything,
which also gets a token.

- A server that refuses the token gets asked once more with none.
- A server that can't do `sync-collection` gets the full `calendar-query`, as
  before. Authentication, rate-limit and server errors are reported, not hidden
  by a second request.
- The activity-log sync reads the server's state as the copy plus the changes.
  Export, import's duplicate check and the WebMCP search ignore the copy and
  read everything.
- A server may name a changed event without sending it. That read is full.
- A delete the server answers with 404 drops the token, so the next read is
  full.
- A copy written by another parser version keeps its viewings but not its token.

## Consequences

- A refresh with nothing new carries a token and no event data.
- The copy now includes events dated outside the range the full read asks for.
- A mistake in the copy lasts until it's cleared, because a refresh no longer
  replaces it. The Settings button that clears it also drops the token.
- A token from the server's future, as after restoring a calendar from a backup,
  may get an empty answer rather than a refusal (sabre/dav 4.7.0 does this).
  Clearing the copy fixes it.

Source: issue #1138 and `src/lib/caldav/sync-changes.ts`.
