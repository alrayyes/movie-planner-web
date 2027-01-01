import type { Page, Route } from "@playwright/test";
import {
  normalizeVenueEntry,
  parsePicklistsFromVJournal,
  parseVEventToViewing,
  SIDECAR_UID,
  serializePicklistsToVJournal,
  serializeViewingToVEvent,
} from "../../src/lib/caldav/ical";
import type { LoggedViewing, Picklists, VenueEntry } from "../../src/lib/caldav/types";

// #452: most existing tests still seed venues as plain names (the old
// `string[]` shape) — a real, still-supported input per
// parsePicklistsFromVJournal's own backward-compatible parsing, and not
// worth rewriting every one of those fixtures into full VenueEntry
// objects just to satisfy this mock's own typing. Normalized to the
// real structured shape below, same as a genuine legacy sidecar would
// be once this app reads it back.
export interface PicklistsInput {
  media: string[];
  venues: (string | VenueEntry)[];
}

export interface MockCaldavServer {
  creates: LoggedViewing[];
  updates: LoggedViewing[];
  deletes: string[];
  listRequests: { from: Date; to: Date }[];
  authHeaders: string[];
  picklists: Picklists;
  // The live backing store itself, not just a log of what the app did to
  // it — lets a test simulate data changing by some means other than the
  // app under test (another tab, another device) and confirm a page
  // notices, e.g. after a bfcache restore.
  viewings: Map<string, LoggedViewing>;
  // Holds the next REPORT and answers it with the data as it was when the
  // request arrived, once the returned function is called. Lets a test make a
  // response arrive late and stale, after a newer request has been answered.
  holdNextReport: () => () => void;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function toMultistatus(viewings: LoggedViewing[]): string {
  const responses = viewings
    .map(
      (v) =>
        `<D:response><D:propstat><D:prop><C:calendar-data>${escapeXml(
          serializeViewingToVEvent(v.uid, v),
        )}</C:calendar-data></D:prop></D:propstat></D:response>`,
    )
    .join("");
  return `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${responses}</D:multistatus>`;
}

// The iCal basic UTC timestamp format (YYYYMMDDTHHMMSSZ) client.ts's
// listViewings sends in the REPORT body's <C:time-range> filter.
function parseIcalTimestamp(value: string): Date {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (!match) throw new Error(`not an iCal timestamp: "${value}"`);
  const [, y, mo, d, h, mi, s] = match;
  return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
}

function uidFromResourceUrl(url: URL): string {
  return decodeURIComponent(
    url.pathname
      .split("/")
      .pop()
      ?.replace(/\.ics$/, "") ?? "",
  );
}

// Simulates a visitor's own CalDAV server for a given base URL — the real
// wire protocol client.ts speaks directly (REPORT/GET/PUT/DELETE,
// multistatus/iCal bodies), now that there's no server-side proxy
// translating it to and from JSON. Lets these page-level tests exercise
// this app's own logic (rendering, filtering, which requests it makes)
// without a real or fake CalDAV server — same rationale the old
// JSON-mocking helpers had, just at the actual protocol boundary.
export function mockCaldavServer(
  page: Page,
  baseUrl: string,
  initialViewings: LoggedViewing[] = [],
  initialPicklists: PicklistsInput = { media: [], venues: [] },
): MockCaldavServer {
  const viewings = new Map(initialViewings.map((v) => [v.uid, v]));
  const state: MockCaldavServer = {
    creates: [],
    updates: [],
    deletes: [],
    listRequests: [],
    authHeaders: [],
    picklists: {
      media: [...initialPicklists.media],
      venues: initialPicklists.venues
        .map(normalizeVenueEntry)
        .filter((entry): entry is VenueEntry => entry !== undefined),
    },
    viewings,
    holdNextReport: () => {
      let release = () => {};
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
  let held: Promise<void> | undefined;

  const origin = new URL(baseUrl).origin;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: over the limit before it was enforced (#1145)
  page.route(`${origin}/**`, async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const auth = await request.headerValue("authorization");
    if (auth) state.authHeaders.push(auth);
    const isSidecar = uidFromResourceUrl(url) === SIDECAR_UID;

    if (method === "PUT" && isSidecar) {
      state.picklists = parsePicklistsFromVJournal(request.postData() ?? "");
      await route.fulfill({ status: 201, body: "" });
      return;
    }

    if (method === "GET" && isSidecar) {
      await route.fulfill({
        status: 200,
        contentType: "text/calendar",
        body: serializePicklistsToVJournal(state.picklists),
      });
      return;
    }

    if (method === "REPORT") {
      const body = request.postData() ?? "";
      // A server with no sync-collection, so the app reads the whole calendar.
      // Baikal covers the incremental read (test/integration/).
      if (body.includes("sync-collection")) {
        await route.fulfill({ status: 403, body: "" });
        return;
      }
      const match = /<C:time-range start="([^"]+)" end="([^"]+)"/.exec(body);
      const range = match
        ? {
            from: parseIcalTimestamp(match[1] as string),
            to: parseIcalTimestamp(match[2] as string),
          }
        : undefined;
      if (range) state.listRequests.push(range);

      const inRange = [...viewings.values()].filter((v) => {
        if (!range) return true;
        const start = new Date(v.start);
        return start >= range.from && start <= range.to;
      });
      const multistatus = toMultistatus(inRange);
      const hold = held;
      held = undefined;
      if (hold) {
        await hold;
        // The page may have given up on this request by now.
        await route
          .fulfill({
            status: 207,
            contentType: "application/xml",
            body: multistatus,
          })
          .catch(() => {});
        return;
      }
      await route.fulfill({
        status: 207,
        contentType: "application/xml",
        body: multistatus,
      });
      return;
    }

    if (method === "PUT") {
      const body = request.postData() ?? "";
      const parsed = parseVEventToViewing(body);
      const existed = viewings.has(parsed.uid);
      viewings.set(parsed.uid, parsed);
      (existed ? state.updates : state.creates).push(parsed);
      await route.fulfill({ status: 201, body: "" });
      return;
    }

    if (method === "DELETE") {
      const uid = uidFromResourceUrl(url);
      const existed = viewings.delete(uid);
      if (existed) state.deletes.push(uid);
      await route.fulfill({ status: existed ? 204 : 404, body: "" });
      return;
    }

    if (method === "GET") {
      const viewing = viewings.get(uidFromResourceUrl(url));
      if (!viewing) {
        await route.fulfill({ status: 404, body: "" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "text/calendar",
        body: serializeViewingToVEvent(viewing.uid, viewing),
      });
      return;
    }

    await route.fulfill({ status: 405, body: "" });
  });

  return state;
}

// movie-planner-web#656: reproduces the confirmed real-Baikal rejection
// (a calendar with "Notes" unticked, i.e. VJOURNAL not in its
// supported-calendar-component-set) — registered after
// mockCaldavServer so it intercepts the sidecar PUT first, leaving
// every other request (including a genuine viewing PUT) to
// mockCaldavServer's own handler via route.fallback().
export async function mockPicklistWriteRejected(page: Page, baseUrl: string): Promise<void> {
  const origin = new URL(baseUrl).origin;
  await page.route(`${origin}/**`, async (route: Route) => {
    const request = route.request();
    const isSidecar = uidFromResourceUrl(new URL(request.url())) === SIDECAR_UID;
    if (request.method() === "PUT" && isSidecar) {
      await route.fulfill({
        status: 403,
        contentType: "application/xml",
        body: `<?xml version="1.0" encoding="utf-8"?>
<d:error xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns">
  <s:sabredav-version>4.7.0</s:sabredav-version>
  <s:exception>Sabre\\CalDAV\\Exception\\InvalidComponentType</s:exception>
  <s:message>iCalendar objects must at least have a component of type VEVENT</s:message>
</d:error>`,
      });
      return;
    }
    await route.fallback();
  });
}
