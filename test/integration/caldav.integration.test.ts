// Real Baikal, real WebDAV wire calls — the testing rule's "container /
// integration: real HTTP in containers, not mocks" layer, catching what
// src/lib/caldav/*.test.ts's mocked fetch can't: whether the REPORT/PUT/
// GET/DELETE calls and the iCalendar codec actually round-trip through a
// real CalDAV server.
//
// Requires `docker compose -f test/integration/compose.yaml up -d
// --wait && ./test/integration/provision-baikal.sh` first — see
// CONTRIBUTING.md's "Integration tests" section. Not run by `bun run test:unit`
// or in CI's default job; a separate `test:integration` script/job, since
// it needs Docker where the default suite doesn't.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createViewing,
  deleteViewing,
  getPicklists,
  getViewing,
  listViewings,
  syncChanges,
  updatePicklists,
  updateViewing,
} from "../../src/lib/caldav/client";
import { SIDECAR_UID } from "../../src/lib/caldav/ical";
import { type FetchedViewings, readIncrementally } from "../../src/lib/caldav/incremental-read";
import type { CaldavConfig, NewViewing } from "../../src/lib/caldav/types";

const CONFIG: CaldavConfig = {
  baseUrl:
    (process.env.BAIKAL_BASE_URL ?? "https://localhost:8443") +
    "/dav.php/calendars/moviewatcher/movies/",
  username: process.env.BAIKAL_CALDAV_USERNAME ?? "moviewatcher",
  password: process.env.BAIKAL_CALDAV_PASSWORD ?? "testpassword123",
};

// The picklist sidecar lives in the calendar and survives a run. A test that
// expects it empty has to remove it first, and leave it removed.
async function removeSidecar(): Promise<number> {
  const response = await fetch(`${CONFIG.baseUrl}${encodeURIComponent(SIDECAR_UID)}.ics`, {
    method: "DELETE",
    headers: { Authorization: `Basic ${btoa(`${CONFIG.username}:${CONFIG.password}`)}` },
  });
  return response.status;
}

beforeAll(() => {
  // Caddy terminates TLS for this container with its own internal
  // self-signed CA — never disable certificate verification outside test
  // code like this.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
});

afterAll(() => {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";
});

describe("caldav client against a real Baikal instance", () => {
  test("creates, gets, lists, updates and deletes a viewing", async () => {
    const viewing: NewViewing = {
      title: "Dune",
      start: "2026-01-01T19:00:00.000Z",
      end: "2026-01-01T21:30:00.000Z",
      medium: "cinema",
      venue: "Grand Vista Cinema",
      director: "Denis Villeneuve",
      actors: "Timothée Chalamet, Zendaya",
      ratingImdb: "8.0",
    };

    const created = await createViewing(CONFIG, viewing);
    expect(created.uid).toBeTruthy();

    const fetched = await getViewing(CONFIG, created.uid);
    // #432: every write this app makes now attributes itself via
    // X-LAST-MODIFIED-BY, forced by client.ts's putViewing.
    expect(fetched).toEqual({ uid: created.uid, ...viewing, lastModifiedBy: "web" });

    const listed = await listViewings(CONFIG, {
      from: "2025-12-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
    });
    expect(listed.some((v) => v.uid === created.uid)).toBe(true);

    const updated = await updateViewing(CONFIG, created.uid, {
      ...viewing,
      title: "Dune: Part Two",
    });
    expect(updated.title).toBe("Dune: Part Two");
    expect((await getViewing(CONFIG, created.uid))?.title).toBe("Dune: Part Two");

    await deleteViewing(CONFIG, created.uid);
    expect(await getViewing(CONFIG, created.uid)).toBeNull();
  }, 20_000);

  test("round-trips the location-management sidecar picklists", async () => {
    // 404 is a calendar that never had one.
    expect([204, 404]).toContain(await removeSidecar());
    try {
      expect(await getPicklists(CONFIG)).toEqual({ media: [], venues: [] });

      await updatePicklists(CONFIG, () => ({
        media: ["cinema", "netflix"],
        venues: [{ name: "Grand Vista Cinema" }],
      }));

      expect(await getPicklists(CONFIG)).toEqual({
        media: ["cinema", "netflix"],
        venues: [{ name: "Grand Vista Cinema" }],
      });
    } finally {
      // Best effort and unasserted: a failure here must not hide the test's own.
      await removeSidecar().catch(() => undefined);
    }
  }, 20_000);
});

// caldav-client spec, "Cross-origin access requires the visitor's own
// server to opt in": there's no proxy any more, so the browser talks to
// this Caddy+Baikal stack directly — this is what actually proves the
// CORS config README.md tells visitors to add in front of their own
// CalDAV server is sufficient, not just plausible-looking.
describe("CORS, for the browser-side client talking to this server directly", () => {
  const FOREIGN_ORIGIN = "https://movie-planner-web.example";

  test("answers a preflight OPTIONS without ever reaching Baikal's own auth", async () => {
    const response = await fetch(CONFIG.baseUrl, {
      method: "OPTIONS",
      headers: {
        Origin: FOREIGN_ORIGIN,
        "Access-Control-Request-Method": "REPORT",
        "Access-Control-Request-Headers": "authorization,content-type,depth",
      },
    });

    expect(response.status).toBeLessThan(300);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toContain("REPORT");
    expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
      "authorization",
    );
  });

  test("carries the same CORS headers on a real, authenticated request", async () => {
    const listed = await fetch(CONFIG.baseUrl, {
      method: "REPORT",
      headers: {
        Origin: FOREIGN_ORIGIN,
        Authorization: `Basic ${Buffer.from(`${CONFIG.username}:${CONFIG.password}`).toString("base64")}`,
        Depth: "1",
        "Content-Type": "application/xml; charset=utf-8",
      },
      body: `<?xml version="1.0" encoding="utf-8" ?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><C:calendar-data/></D:prop>
  <C:filter><C:comp-filter name="VCALENDAR"/></C:filter>
</C:calendar-query>`,
    });

    expect(listed.status).toBe(207);
    expect(listed.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("incremental sync against Baikal", () => {
  const read = (copy: FetchedViewings | null) =>
    readIncrementally(copy, {
      changesSince: (token) => syncChanges(CONFIG, token),
      readAll: () => {
        throw new Error("fell back to a full read");
      },
    });

  test("follows an add, an edit and a delete made elsewhere", async () => {
    const first = await read(null);
    expect(first.sync?.token).toBeString();

    const added = await createViewing(CONFIG, {
      title: "Sync probe",
      start: "2026-05-01T19:00:00.000Z",
      end: "2026-05-01T21:00:00.000Z",
      medium: "cinema",
    });
    const second = await read(first);
    const probe = (copy: FetchedViewings) => copy.viewings.find((v) => v.uid === added.uid);
    expect(probe(second)?.title).toBe("Sync probe");

    await updateViewing(CONFIG, added.uid, { ...added, title: "Sync probe, edited" });
    const third = await read(second);
    expect(probe(third)?.title).toBe("Sync probe, edited");

    await deleteViewing(CONFIG, added.uid);
    const fourth = await read(third);
    expect(probe(fourth)).toBeUndefined();
    expect(fourth.viewings).toHaveLength(first.viewings.length);
  });

  test("sends no event data when nothing changed", async () => {
    const { sync } = await read(null);
    const delta = await syncChanges(CONFIG, sync?.token ?? "");
    expect(delta).toEqual({ token: sync?.token ?? "", changed: [], removed: [] });
  });

  test("refuses a token it never issued", async () => {
    expect(await syncChanges(CONFIG, "not-a-token")).toBeNull();
  });

  test("a whole first sync matches the full read, leaving the picklists out", async () => {
    await updatePicklists(CONFIG, () => ({ media: ["cinema"], venues: [] }));
    const full = await listViewings(CONFIG, {
      from: "2000-01-01T00:00:00.000Z",
      to: "2100-01-01T00:00:00.000Z",
    });
    const synced = await read(null);
    expect(synced.viewings.map((v) => v.uid).sort()).toEqual(full.map((v) => v.uid).sort());
    await removeSidecar();
  });
});
