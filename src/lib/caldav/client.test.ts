import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { getCaldavSnapshotStore } from "../activity-log/snapshot-store";
import { getActivityLogStore } from "../activity-log/store";
import {
  createViewing,
  deleteViewing,
  getPicklists,
  getViewing,
  listViewingResources,
  listViewings,
  syncChanges,
  updatePicklists,
  updateViewing,
} from "./client";
import {
  CaldavRequestFailedError,
  CaldavRequestTimeoutError,
  InvalidCaldavUrlError,
} from "./errors";
import {
  parsePicklistsFromVJournal,
  serializePicklistsToVJournal,
  serializeViewingToVEvent,
} from "./ical";
import { addMedium } from "./picklist-changes";
import type { CaldavConfig, NewViewing, Picklists } from "./types";
import { IndexedDbViewingsCacheStore } from "./viewings-cache";

const CONFIG: CaldavConfig = {
  baseUrl: "https://caldav.example.com/calendars/me/movies/",
  username: "me",
  password: "secret",
};

const VIEWING: NewViewing = {
  title: "Dune",
  start: "2026-01-01T19:00:00.000Z",
  end: "2026-01-01T21:30:00.000Z",
  medium: "cinema",
};

let originalFetch: typeof fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("syncChanges", () => {
  function answering(status: number, xml = "") {
    const sent: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(xml || null, { status });
    }) as unknown as typeof fetch;
    return sent;
  }

  test("sends one sync-collection REPORT for the token, uncached", async () => {
    const sent = answering(207, "<d:multistatus><d:sync-token>t2</d:sync-token></d:multistatus>");

    const delta = await syncChanges(CONFIG, "a<b>&c");

    expect(delta).toEqual({ token: "t2", changed: [], removed: [] });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(CONFIG.baseUrl);
    expect(sent[0]?.init).toMatchObject({
      method: "REPORT",
      cache: "no-store",
      headers: {
        Authorization: `Basic ${btoa("me:secret")}`,
        Depth: "0",
        "Content-Type": "application/xml; charset=utf-8",
      },
    });
    const body = sent[0]?.init.body as string;
    expect(body).toContain("<D:sync-collection");
    expect(body).toContain("<D:sync-token>a&lt;b&gt;&amp;c</D:sync-token>");
    expect(body).toContain("<C:calendar-data/>");
  });

  test.each([400, 403, 404, 405, 409, 412, 415, 422, 501, 507])(
    "says it can't when the server answers %i",
    async (status) => {
      answering(status);
      expect(await syncChanges(CONFIG, "t1")).toBeNull();
    },
  );

  test.each([401, 429, 500])("reports a %i instead of hiding it", async (status) => {
    answering(status);
    await expect(syncChanges(CONFIG, "t1")).rejects.toThrow("syncing events failed");
  });

  test("refuses an address it wouldn't send a password to", async () => {
    const sent = answering(207);
    await expect(syncChanges({ ...CONFIG, baseUrl: "nonsense" }, "")).rejects.toThrow(
      InvalidCaldavUrlError,
    );
    expect(sent).toHaveLength(0);
  });

  test("stops when the caller gives up", async () => {
    globalThis.fetch = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const controller = new AbortController();
    const pending = syncChanges(CONFIG, "t1", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow("aborted");
  });
});

describe("listViewings", () => {
  test("sends a REPORT calendar-query and parses the multistatus response", async () => {
    const eventIcal = serializeViewingToVEvent("uid-1", VIEWING);
    const xml = `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response><D:propstat><D:prop>
    <C:calendar-data>${eventIcal.replace(/&/g, "&amp;")}</C:calendar-data>
  </D:prop></D:propstat></D:response>
</D:multistatus>`;

    const fetchMock = mock(async (_url: string, init: RequestInit) => {
      expect(init.method).toBe("REPORT");
      expect((init.headers as Record<string, string>).Authorization).toBe(
        `Basic ${btoa("me:secret")}`,
      );
      return new Response(xml, { status: 207 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const viewings = await listViewings(CONFIG, {
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(viewings).toHaveLength(1);
    expect(viewings[0]?.title).toBe("Dune");
  });

  test("aborts via a caller-supplied signal, so a superseded reload can cancel its own stale request", async () => {
    const fetchMock = mock(async (_url: string, init: RequestInit) => {
      const signal = init.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const controller = new AbortController();
    const pending = listViewings(
      CONFIG,
      { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
      { signal: controller.signal },
    );
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  test("rejects a non-https base URL before making any request", async () => {
    const fetchMock = mock(async () => new Response("", { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      listViewings(
        { ...CONFIG, baseUrl: "http://caldav.example.com/" },
        { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
      ),
    ).rejects.toThrow(InvalidCaldavUrlError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // #445: a REPORT is never cached by the browser itself (#418's own
  // reasoning), but that doesn't account for an intermediate cache — a
  // reverse proxy or CDN in front of a visitor's real CalDAV server —
  // which is exactly what let a just-deleted viewing's row keep showing
  // in the table until a full page reload. Confirmed live.
  test("forces the browser (and any intermediate cache) to skip a cached response", async () => {
    const fetchMock = mock(async (_url: string, init: RequestInit) => {
      expect(init.cache).toBe("no-store");
      return new Response('<D:multistatus xmlns:D="DAV:"/>', { status: 207 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await listViewings(CONFIG, {
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("sequential requests for different visitors use only each request's own credentials", async () => {
    const seenAuth: string[] = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      seenAuth.push((init.headers as Record<string, string>).Authorization);
      return new Response('<D:multistatus xmlns:D="DAV:"/>', { status: 207 });
    }) as unknown as typeof fetch;

    const range = { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" };
    await listViewings(CONFIG, range);
    await listViewings(
      { ...CONFIG, username: "someone-else", password: "different-secret" },
      range,
    );

    expect(seenAuth).toEqual([
      `Basic ${btoa("me:secret")}`,
      `Basic ${btoa("someone-else:different-secret")}`,
    ]);
  });
});

describe("getViewing", () => {
  test("returns null for a 404", async () => {
    globalThis.fetch = mock(
      async () => new Response("", { status: 404 }),
    ) as unknown as typeof fetch;
    expect(await getViewing(CONFIG, "missing-uid")).toBeNull();
  });

  test("parses a found event", async () => {
    const ical = serializeViewingToVEvent("uid-1", VIEWING);
    globalThis.fetch = mock(
      async () => new Response(ical, { status: 200 }),
    ) as unknown as typeof fetch;

    const viewing = await getViewing(CONFIG, "uid-1");
    expect(viewing?.title).toBe("Dune");
  });

  test("throws CaldavRequestFailedError on a server error", async () => {
    globalThis.fetch = mock(
      async () => new Response("", { status: 500 }),
    ) as unknown as typeof fetch;
    await expect(getViewing(CONFIG, "uid-1")).rejects.toThrow(CaldavRequestFailedError);
  });

  // A specific event's own resource URL, unlike REPORT's calendar-query,
  // is a real, cacheable GET — a CalDAV server's ETag/Last-Modified
  // headers can otherwise leave the browser serving last visit's stale
  // copy of just this one event even after it's genuinely changed
  // server-side, while listViewings's own REPORT (never cached by
  // browsers) always sees fresh data. Confirmed live: exactly one
  // venue's details page lagged behind a real server-side data refresh
  // that every other entry picked up immediately.
  test("forces the browser to skip its own HTTP cache for this event's resource", async () => {
    const ical = serializeViewingToVEvent("uid-1", VIEWING);
    const fetchMock = mock(async (_url: string, init: RequestInit) => {
      expect(init.cache).toBe("no-store");
      return new Response(ical, { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await getViewing(CONFIG, "uid-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("createViewing / updateViewing", () => {
  test("PUTs a serialized VEVENT and returns the viewing with its UID", async () => {
    const fetchMock = mock(async (url: string, init: RequestInit) => {
      expect(init.method).toBe("PUT");
      expect(url).toContain(CONFIG.baseUrl);
      expect(url.endsWith(".ics")).toBe(true);
      return new Response("", { status: 201 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const created = await createViewing(CONFIG, VIEWING);
    expect(created.uid).toBeTruthy();
    expect(created.title).toBe("Dune");
    // #432: every write this app makes attributes itself.
    expect(created.lastModifiedBy).toBe("web");
  });

  test("updateViewing PUTs to the given UID's resource", async () => {
    const fetchMock = mock(async (url: string) => {
      expect(url).toContain("existing-uid.ics");
      return new Response("", { status: 204 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const updated = await updateViewing(CONFIG, "existing-uid", {
      ...VIEWING,
      title: "Dune: Part Two",
    });
    expect(updated).toEqual({
      uid: "existing-uid",
      ...VIEWING,
      title: "Dune: Part Two",
      lastModifiedBy: "web",
    });
  });

  // #294: this app's own X_PROPERTIES allow-list can't know about every
  // movie-planner extension in advance — confirmed this was silently
  // dropping an unrecognized one on any edit, since updateViewing used
  // to PUT a VEVENT regenerated purely from its own known fields.
  test("updateViewing preserves an existing VEVENT's properties this app doesn't itself know", async () => {
    const existingIcal = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//movie-planner//EN",
      "BEGIN:VEVENT",
      "UID:existing-uid",
      "DTSTAMP:20260101T000000Z",
      "DTSTART:20260101T190000Z",
      "DTEND:20260101T213000Z",
      "SUMMARY:Dune",
      "LOCATION:Pathé De Munt, Amsterdam, Netherlands",
      "X-FUTURE-FIELD:some value",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const requests: { method: string }[] = [];
    let putBody = "";
    const fetchMock = mock(async (url: string, init?: RequestInit) => {
      expect(url).toContain("existing-uid.ics");
      const method = init?.method ?? "GET";
      requests.push({ method });
      if (method === "GET") return new Response(existingIcal, { status: 200 });
      putBody = String(init?.body ?? "");
      return new Response("", { status: 204 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await updateViewing(CONFIG, "existing-uid", { ...VIEWING, title: "Dune: Part Two" });

    expect(requests.map((r) => r.method)).toEqual(["GET", "PUT"]);
    expect(putBody).toContain("X-FUTURE-FIELD:some value");
    expect(putBody).toContain("SUMMARY:Dune: Part Two");
    // #432: written on every write this app makes.
    expect(putBody).toContain("X-LAST-MODIFIED-BY:web");
  });
});

describe("deleteViewing", () => {
  // #349: reads the resource first (best-effort, same pattern as
  // updateViewing's own preservation read) purely to grab a title for
  // the activity log — the DELETE itself doesn't need it.
  test("DELETEs the resource, after a best-effort read for the activity log", async () => {
    const requests: string[] = [];
    const fetchMock = mock(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      requests.push(method);
      if (method === "GET")
        return new Response(serializeViewingToVEvent("uid-1", VIEWING), {
          status: 200,
        });
      return new Response("", { status: 204 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await deleteViewing(CONFIG, "uid-1");
    expect(requests).toEqual(["GET", "DELETE"]);
  });

  // #842: a bulk import waits as long as the server asks before retrying.
  test("carries the server's Retry-After on a 429", async () => {
    globalThis.fetch = mock(async (_url: string, init?: RequestInit) =>
      init?.method === "GET"
        ? new Response("", { status: 404 })
        : new Response("", { status: 429, headers: { "Retry-After": "7" } }),
    ) as unknown as typeof fetch;
    const error = await deleteViewing(CONFIG, "uid-1").catch((e) => e);
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(7000);
  });

  test("treats a 404 as already deleted rather than an error", async () => {
    globalThis.fetch = mock(
      async () => new Response("", { status: 404 }),
    ) as unknown as typeof fetch;
    await expect(deleteViewing(CONFIG, "already-gone")).resolves.toBeUndefined();
  });

  // The row may sit under another file name, which no change list would report.
  test("drops the sync token on a 404, so the next read is full", async () => {
    const forget = spyOn(IndexedDbViewingsCacheStore.prototype, "forgetSync").mockResolvedValue();
    globalThis.fetch = mock(
      async () => new Response("", { status: 404 }),
    ) as unknown as typeof fetch;

    await deleteViewing(CONFIG, "already-gone");

    expect(forget).toHaveBeenCalledTimes(1);
    forget.mockRestore();
  });

  // #840: a caller that already has the title (the purge, from its listing)
  // skips the read, so each delete is one request to a slow server, not two.
  test("sends only the DELETE when the caller supplies the title", async () => {
    const requests: string[] = [];
    globalThis.fetch = mock(async (_url: string, init?: RequestInit) => {
      requests.push(init?.method ?? "GET");
      return new Response("", { status: 204 });
    }) as unknown as typeof fetch;

    await deleteViewing(CONFIG, "uid-1", { title: "Dune" });
    expect(requests).toEqual(["DELETE"]);
  });

  test("gives up on the DELETE after the timeout the caller asked for", async () => {
    globalThis.fetch = mock(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ) as unknown as typeof fetch;

    const error = await deleteViewing(CONFIG, "uid-1", { title: "Dune", timeoutMs: 20 }).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(CaldavRequestTimeoutError);
  });
});

// #859: an event another client stored under its own filename isn't at
// `<uid>.ics`, and a DELETE there answers 404, which reads as "already gone".
// The listing says where each event is, so the purge deletes there.
describe("deleting at the address the server listed", () => {
  const BASE_PATH = "/calendars/me/movies/";

  test("DELETEs the given address, resolved against the calendar's own origin", async () => {
    const urls: string[] = [];
    globalThis.fetch = mock(async (url: string) => {
      urls.push(url);
      return new Response("", { status: 204 });
    }) as unknown as typeof fetch;

    await deleteViewing(CONFIG, "uid-1", {
      title: "Dune",
      href: `${BASE_PATH}some-other-name.ics`,
    });

    expect(urls).toEqual(["https://caldav.example.com/calendars/me/movies/some-other-name.ics"]);
  });

  test("never sends the credentials to another origin the server names", async () => {
    const calls: { url: string; auth: string | null }[] = [];
    globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      return new Response("", { status: 204 });
    }) as unknown as typeof fetch;

    await deleteViewing(CONFIG, "uid-1", { title: "Dune", href: "https://evil.example/x.ics" });

    expect(calls.map((c) => c.url)).toEqual([
      "https://caldav.example.com/calendars/me/movies/uid-1.ics",
    ]);
  });

  test("won't delete outside the calendar it was configured for", async () => {
    const urls: string[] = [];
    globalThis.fetch = mock(async (url: string) => {
      urls.push(url);
      return new Response("", { status: 204 });
    }) as unknown as typeof fetch;

    await deleteViewing(CONFIG, "uid-1", { title: "Dune", href: "/calendars/someone-else/x.ics" });
    await deleteViewing(CONFIG, "uid-2", {
      title: "Dune",
      href: `${BASE_PATH}../someone-else/x.ics`,
    });

    expect(urls).toEqual([
      "https://caldav.example.com/calendars/me/movies/uid-1.ics",
      "https://caldav.example.com/calendars/me/movies/uid-2.ics",
    ]);
  });

  test("a foreign origin is refused even when it reuses the calendar's own path", async () => {
    const urls: string[] = [];
    globalThis.fetch = mock(async (url: string) => {
      urls.push(url);
      return new Response("", { status: 204 });
    }) as unknown as typeof fetch;

    await deleteViewing(CONFIG, "uid-1", {
      title: "Dune",
      href: "https://evil.example/calendars/me/movies/x.ics",
    });

    expect(urls).toEqual(["https://caldav.example.com/calendars/me/movies/uid-1.ics"]);
  });

  test("reads a calendar address written without its trailing slash", async () => {
    const urls: string[] = [];
    globalThis.fetch = mock(async (url: string) => {
      urls.push(url);
      return new Response("", { status: 204 });
    }) as unknown as typeof fetch;
    const noSlash = { ...CONFIG, baseUrl: "https://caldav.example.com/calendars/me/movies" };

    await deleteViewing(noSlash, "uid-1", { title: "Dune", href: `${BASE_PATH}elsewhere.ics` });
    // A sibling that only shares the calendar's name as a prefix is not inside it.
    await deleteViewing(noSlash, "uid-2", {
      title: "Dune",
      href: "/calendars/me/movies-evil/x.ics",
    });

    expect(urls).toEqual([
      "https://caldav.example.com/calendars/me/movies/elsewhere.ics",
      "https://caldav.example.com/calendars/me/movies/uid-2.ics",
    ]);
  });

  test("never deletes the calendar itself, however the address is written", async () => {
    const urls: string[] = [];
    globalThis.fetch = mock(async (url: string) => {
      urls.push(url);
      return new Response("", { status: 204 });
    }) as unknown as typeof fetch;
    const collections = [
      "./",
      BASE_PATH,
      `${BASE_PATH}.`,
      `${BASE_PATH}a/..`,
      BASE_PATH.slice(0, -1),
      `${BASE_PATH}sub/`,
    ];

    for (const [i, href] of collections.entries()) {
      await deleteViewing(CONFIG, `uid-${i}`, { title: "Dune", href });
    }

    expect(urls).toEqual(
      collections.map((_, i) => `https://caldav.example.com/calendars/me/movies/uid-${i}.ics`),
    );
  });

  test("falls back to the uid for an address it can't read", async () => {
    const urls: string[] = [];
    globalThis.fetch = mock(async (url: string) => {
      urls.push(url);
      return new Response("", { status: 204 });
    }) as unknown as typeof fetch;

    await deleteViewing(CONFIG, "uid-1", { title: "Dune", href: "http://[" });

    expect(urls).toEqual(["https://caldav.example.com/calendars/me/movies/uid-1.ics"]);
  });

  test("listViewingResources returns each viewing with its address", async () => {
    const ical = serializeViewingToVEvent("uid-1", VIEWING);
    globalThis.fetch = mock(
      async () =>
        new Response(
          `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:href>${BASE_PATH}elsewhere.ics</D:href><D:propstat><D:prop><C:calendar-data>${ical}</C:calendar-data></D:prop></D:propstat></D:response></D:multistatus>`,
          { status: 207 },
        ),
    ) as unknown as typeof fetch;

    const found = await listViewingResources(CONFIG, {
      from: "2025-01-01T00:00:00.000Z",
      to: "2027-01-01T00:00:00.000Z",
    });

    expect(found.map((f) => [f.href, f.viewing.uid])).toEqual([
      [`${BASE_PATH}elsewhere.ics`, "uid-1"],
    ]);
  });
});

describe("sidecar picklists", () => {
  test("getPicklists returns empty picklists when the sidecar doesn't exist yet", async () => {
    globalThis.fetch = mock(
      async () => new Response("", { status: 404 }),
    ) as unknown as typeof fetch;
    expect(await getPicklists(CONFIG)).toEqual({ media: [], venues: [] });
  });

  test("getPicklists parses an existing sidecar", async () => {
    const ical = serializePicklistsToVJournal({
      media: ["cinema"],
      venues: [{ name: "Grand Vista Cinema" }],
    });
    globalThis.fetch = mock(
      async () => new Response(ical, { status: 200 }),
    ) as unknown as typeof fetch;

    expect(await getPicklists(CONFIG)).toEqual({
      media: ["cinema"],
      venues: [{ name: "Grand Vista Cinema" }],
    });
  });

  test("getPicklists forces the browser to skip its own HTTP cache too, same as getViewing", async () => {
    const fetchMock = mock(async (_url: string, init: RequestInit) => {
      expect(init.cache).toBe("no-store");
      return new Response("", { status: 404 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await getPicklists(CONFIG);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("updatePicklists reads the sidecar at its well-known UID, then PUTs the change", async () => {
    const server = sidecarServer({ media: ["cinema"], venues: [] });
    const config = { ...CONFIG, username: "reads-then-writes" };

    await updatePicklists(config, addMedium("VHS"));

    expect(server.calls.map((call) => call.method)).toEqual(["GET", "PUT"]);
    for (const call of server.calls) expect(call.url).toContain("movie-planner-web-config.ics");
    expect(server.lists().media).toEqual(["cinema", "VHS"]);
  });
});

// A sidecar that remembers what was written to it, starting out missing when
// there are no lists yet.
function sidecarServer(initial?: Picklists, delays: number[] = []) {
  let stored = initial ? serializePicklistsToVJournal(initial) : null;
  const calls: { method: string; url: string }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ method: String(init.method), url });
    if (init.method === "GET") {
      return stored ? new Response(stored) : new Response("", { status: 404 });
    }
    await new Promise((resolve) => setTimeout(resolve, delays.shift() ?? 0));
    stored = String(init.body);
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  return { calls, lists: () => parsePicklistsFromVJournal(stored) };
}

// #1041: each write replaces the whole list, so one built from a list that
// lacks another's entry, or landing before it, would drop that entry.
describe("overlapping picklist writes", () => {
  test("keep both entries when neither change knows of the other", async () => {
    const server = sidecarServer({ media: ["cinema"], venues: [] }, [20]);

    await Promise.all([
      updatePicklists(CONFIG, addMedium("Netflix")),
      updatePicklists(CONFIG, addMedium("VHS")),
    ]);

    expect(server.lists().media).toEqual(["cinema", "Netflix", "VHS"]);
  });

  // Each of these needs a calendar of its own: a failed change is kept for it.
  test("send a failed change again, along with the next one", async () => {
    const config = { ...CONFIG, username: "after-a-failure" };
    const server = sidecarServer();
    const working = globalThis.fetch;
    let failures = 1;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (init.method === "PUT" && failures-- > 0) return new Response(null, { status: 500 });
      return working(url, init);
    }) as unknown as typeof fetch;

    const first = updatePicklists(config, addMedium("Netflix"));
    const second = updatePicklists(config, addMedium("VHS"));

    await expect(first).rejects.toBeInstanceOf(CaldavRequestFailedError);
    await second;
    expect(server.lists().media).toEqual(["Netflix", "VHS"]);

    // Once written it is not sent a third time.
    await updatePicklists(config, () => ({ media: [], venues: [] }));
    await updatePicklists(config, addMedium("cinema"));
    expect(server.lists().media).toEqual(["cinema"]);
  });

  test("don't carry a failed change over to another calendar", async () => {
    recordFetch(() => new Response("", { status: 500 }));
    await expect(
      updatePicklists({ ...CONFIG, username: "one" }, addMedium("Netflix")),
    ).rejects.toBeInstanceOf(CaldavRequestFailedError);
    const server = sidecarServer();

    await updatePicklists({ ...CONFIG, username: "two" }, addMedium("VHS"));

    expect(server.lists().media).toEqual(["VHS"]);
  });

  test("write nothing when the change adds nothing", async () => {
    const config = { ...CONFIG, username: "nothing-new" };
    const server = sidecarServer({ media: ["cinema"], venues: [] });

    await updatePicklists(config, addMedium("cinema"));

    expect(server.calls.map((call) => call.method)).toEqual(["GET"]);
  });

  test("write nothing when the lists can't be read first", async () => {
    const calls = recordFetch(() => new Response("", { status: 500, statusText: "Boom" }));

    const config = { ...CONFIG, username: "unreadable" };

    const error = await updatePicklists(config, addMedium("VHS")).catch((e) => e);

    expect(calls.map((call) => call.init.method)).toEqual(["GET"]);
    expect(error.message).toBe(
      "reading the picklist sidecar failed: the CalDAV server responded 500 Boom",
    );
  });
});

// #749: pins the details the tests above can't tell apart from a lucky pass:
// the exact URL, headers, bodies and error messages each call sends, that
// every call validates its config first, and what reaches the activity log.
interface Call {
  url: string;
  init: RequestInit;
}

function recordFetch(respond: (call: Call) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    return respond(call);
  }) as unknown as typeof fetch;
  return calls;
}

const AUTH = `Basic ${btoa("me:secret")}`;
const INSECURE: CaldavConfig = { ...CONFIG, baseUrl: "http://caldav.example.com/" };
const RANGE = { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T10:20:30.000Z" };

describe("request details", () => {
  test("adds the missing trailing slash to the base URL, and keeps an existing one", async () => {
    const calls = recordFetch(() => new Response("", { status: 404 }));
    await getViewing({ ...CONFIG, baseUrl: "https://caldav.example.com/cal" }, "a b");
    await getViewing(CONFIG, "uid-1");
    expect(calls.map((c) => c.url)).toEqual([
      "https://caldav.example.com/cal/a%20b.ics",
      "https://caldav.example.com/calendars/me/movies/uid-1.ics",
    ]);
  });

  test("listViewings sends the calendar-query with compact UTC timestamps", async () => {
    const calls = recordFetch(
      () => new Response('<D:multistatus xmlns:D="DAV:"/>', { status: 207 }),
    );
    await listViewings(CONFIG, RANGE);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(calls[0]?.url).toBe(CONFIG.baseUrl);
    expect(headers).toEqual({
      Authorization: AUTH,
      Depth: "1",
      "Content-Type": "application/xml; charset=utf-8",
    });
    const body = String(calls[0]?.init.body);
    expect(body).toContain('<?xml version="1.0" encoding="utf-8" ?>');
    expect(body).toContain("<C:calendar-query");
    expect(body).toContain('<C:comp-filter name="VCALENDAR">');
    expect(body).toContain('<C:comp-filter name="VEVENT">');
    expect(body).toContain('<C:time-range start="20260101T000000Z" end="20260201T102030Z"/>');
  });

  test("listViewings reports a failing server with its action and status", async () => {
    recordFetch(() => new Response("", { status: 503, statusText: "Unavailable" }));
    const error = await listViewings(CONFIG, RANGE).catch((e) => e);
    expect(error).toBeInstanceOf(CaldavRequestFailedError);
    expect(error.message).toBe(
      "listing events failed: the CalDAV server responded 503 Unavailable",
    );
    expect(error.status).toBe(503);
  });

  test("getViewing GETs with credentials, and names its action in a failure", async () => {
    const calls = recordFetch(() => new Response("", { status: 500, statusText: "Boom" }));
    const error = await getViewing(CONFIG, "uid-1").catch((e) => e);
    expect(calls[0]?.init.method).toBe("GET");
    expect(calls[0]?.init.headers).toEqual({ Authorization: AUTH });
    expect(error.message).toBe("getting event failed: the CalDAV server responded 500 Boom");
  });

  test("createViewing PUTs a body with no leftover lines, and names its action in a failure", async () => {
    const calls = recordFetch(() => new Response("", { status: 201 }));
    await createViewing(CONFIG, VIEWING);
    expect(calls[0]?.init.headers).toEqual({
      Authorization: AUTH,
      "Content-Type": "text/calendar; charset=utf-8",
    });
    expect(String(calls[0]?.init.body)).toContain("SUMMARY:Dune");
    expect(String(calls[0]?.init.body)).not.toContain("Stryker");

    recordFetch(() => new Response("", { status: 403, statusText: "Nope" }));
    const error = await createViewing(CONFIG, VIEWING).catch((e) => e);
    expect(error.message).toBe("saving event failed: the CalDAV server responded 403 Nope");
  });

  test("updateViewing writes nothing, and says to try again, when the read fails", async () => {
    const calls = recordFetch(
      () => new Response("", { status: 429, statusText: "Busy", headers: { "Retry-After": "7" } }),
    );
    const error = await updateViewing(CONFIG, "uid-1", VIEWING).catch((e) => e);

    expect(calls.map((c) => c.init.method)).toEqual(["GET"]);
    // The class and status stay, so a bulk import still waits and retries.
    expect(error).toBeInstanceOf(CaldavRequestFailedError);
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(7000);
    expect(error.message).toBe(
      "Your change wasn't saved, so try again. Reading the event first failed: getting event failed: the CalDAV server responded 429 Busy",
    );
  });

  test("updateViewing writes nothing when the read never gets an answer", async () => {
    const offline = new TypeError("Failed to fetch");
    const calls = recordFetch(() => {
      throw offline;
    });
    const error = await updateViewing(CONFIG, "uid-1", VIEWING).catch((e) => e);

    expect(calls).toHaveLength(1);
    expect(error.message).toBe(
      "Your change wasn't saved, so try again. Reading the event first failed: Failed to fetch",
    );
    expect(error.cause).toBe(offline);
  });

  test("updateViewing still writes an event that doesn't exist yet", async () => {
    const calls = recordFetch(
      ({ init }) => new Response(null, { status: init.method === "GET" ? 404 : 204 }),
    );
    await updateViewing(CONFIG, "uid-1", VIEWING);

    expect(calls.map((c) => c.init.method)).toEqual(["GET", "PUT"]);
    expect(String(calls[1]?.init.body)).not.toContain("Stryker");
  });

  test("updateViewing keeps the other properties of an event it can't parse", async () => {
    const calls = recordFetch(({ init }) =>
      init.method === "GET"
        ? new Response("BEGIN:VEVENT\r\nX-FUTURE:12\r\nEND:VEVENT\r\n")
        : new Response(null, { status: 204 }),
    );
    await updateViewing(CONFIG, "uid-1", VIEWING);

    expect(String(calls[1]?.init.body)).toContain("X-FUTURE:12");
  });

  test("deleteViewing sends credentials and names its action in a failure", async () => {
    const calls = recordFetch(({ init }) =>
      init.method === "GET"
        ? new Response("", { status: 404 })
        : new Response("", { status: 500, statusText: "Boom" }),
    );
    const error = await deleteViewing(CONFIG, "uid-1").catch((e) => e);
    expect(calls[1]?.init.method).toBe("DELETE");
    expect(calls[1]?.init.headers).toEqual({ Authorization: AUTH });
    expect(error.message).toBe("deleting event failed: the CalDAV server responded 500 Boom");
  });

  test("getPicklists GETs the sidecar with credentials", async () => {
    const calls = recordFetch(() => new Response("", { status: 404 }));
    await getPicklists(CONFIG);
    expect(calls[0]?.init.method).toBe("GET");
    expect(calls[0]?.init.headers).toEqual({ Authorization: AUTH });
  });

  test("getPicklists ignores the body of a failing response", async () => {
    const ical = serializePicklistsToVJournal({ media: ["cinema"], venues: [] });
    recordFetch(() => new Response(ical, { status: 500 }));
    expect(await getPicklists(CONFIG)).toEqual({ media: [], venues: [] });
  });

  test("updatePicklists sends credentials, never a cached read, and a calendar body", async () => {
    const calls = recordFetch(
      ({ init }) => new Response(null, { status: init.method === "GET" ? 404 : 204 }),
    );
    await updatePicklists(CONFIG, addMedium("cinema"));
    expect(calls[0]?.init.headers).toEqual({ Authorization: AUTH });
    expect(calls[0]?.init.cache).toBe("no-store");
    expect(calls[1]?.init.headers).toEqual({
      Authorization: AUTH,
      "Content-Type": "text/calendar; charset=utf-8",
    });
    expect(String(calls[1]?.init.body)).toBe(
      serializePicklistsToVJournal({ media: ["cinema"], venues: [] }),
    );

    recordFetch(({ init }) =>
      init.method === "GET"
        ? new Response("", { status: 404 })
        : new Response("", { status: 500, statusText: "Boom" }),
    );
    const error = await updatePicklists(CONFIG, addMedium("cinema")).catch((e) => e);
    expect(error.message).toBe(
      "saving the picklist sidecar failed: the CalDAV server responded 500 Boom",
    );
  });
});

describe("config validation", () => {
  test("every call rejects an insecure base URL before any request", async () => {
    const calls = recordFetch(() => new Response("", { status: 200 }));
    const attempts = [
      () => getViewing(INSECURE, "uid-1"),
      () => createViewing(INSECURE, VIEWING),
      () => updateViewing(INSECURE, "uid-1", VIEWING),
      () => deleteViewing(INSECURE, "uid-1"),
      () => getPicklists(INSECURE),
      () => updatePicklists(INSECURE, addMedium("VHS")),
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toThrow(InvalidCaldavUrlError);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("activity log", () => {
  let appended: Record<string, unknown>[];
  let removed: string[];
  let appendSpy: ReturnType<typeof spyOn>;
  let removeSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    appended = [];
    removed = [];
    appendSpy = spyOn(getActivityLogStore(), "append").mockImplementation((async (
      entry: Record<string, unknown>,
    ) => {
      appended.push(entry);
    }) as never);
    removeSpy = spyOn(getCaldavSnapshotStore(), "remove").mockImplementation((async (
      uid: string,
    ) => {
      removed.push(uid);
    }) as never);
  });

  afterEach(() => {
    appendSpy.mockRestore();
    removeSpy.mockRestore();
  });

  test("createViewing logs a web-made create", async () => {
    recordFetch(() => new Response("", { status: 201 }));
    const created = await createViewing(CONFIG, VIEWING);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      action: "created",
      uid: created.uid,
      title: "Dune",
      actor: "web",
    });
  });

  test("updateViewing logs a web-made update with its changes", async () => {
    const existing = serializeViewingToVEvent("uid-1", VIEWING);
    recordFetch(({ init }) =>
      init.method === "GET"
        ? new Response(existing, { status: 200 })
        : new Response("", { status: 204 }),
    );
    await updateViewing(CONFIG, "uid-1", { ...VIEWING, title: "Dune: Part Two" });
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      action: "updated",
      uid: "uid-1",
      title: "Dune: Part Two",
      actor: "web",
    });
    expect(appended[0]?.changes).toEqual([expect.objectContaining({ field: "title" })]);
  });

  test("updateViewing logs nothing when nothing changed", async () => {
    const existing = serializeViewingToVEvent("uid-1", VIEWING);
    recordFetch(({ init }) =>
      init.method === "GET"
        ? new Response(existing, { status: 200 })
        : new Response("", { status: 204 }),
    );
    await updateViewing(CONFIG, "uid-1", VIEWING);
    expect(appended).toHaveLength(0);
  });

  test("deleteViewing logs the title the caller supplied", async () => {
    recordFetch(() => new Response("", { status: 204 }));
    await deleteViewing(CONFIG, "uid-1", { title: "Anora" });
    expect(appended[0]).toMatchObject({ action: "deleted", uid: "uid-1", title: "Anora" });
  });

  test("deleteViewing logs the title it read, and forgets the snapshot entry", async () => {
    recordFetch(({ init }) =>
      init.method === "GET"
        ? new Response(serializeViewingToVEvent("uid-1", VIEWING), { status: 200 })
        : new Response("", { status: 204 }),
    );
    await deleteViewing(CONFIG, "uid-1");
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      action: "deleted",
      uid: "uid-1",
      title: "Dune",
      actor: "web",
    });
    expect(removed).toEqual(["uid-1"]);
  });
});
