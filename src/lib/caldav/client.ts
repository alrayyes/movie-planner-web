import { diffViewings } from "../activity-log/diff";
import { forgetCaldavSnapshot } from "../activity-log/snapshot-store";
import { recordActivity } from "../activity-log/store";
import { boundedFetch, readBoundedText } from "./bounded-fetch";
import { CaldavRequestFailedError } from "./errors";
import {
  type EventResource,
  extractUnknownProperties,
  parseEventResourcesFromMultistatus,
  parsePicklistsFromVJournal,
  parseVEventToViewing,
  parseViewingsFromMultistatus,
  SIDECAR_UID,
  serializePicklistsToVJournal,
  serializeViewingToVEvent,
} from "./ical";
import type { PicklistChange } from "./picklist-changes";
import { parseRetryAfter } from "./retry";
import { parseSyncResponse, type SyncChanges } from "./sync-changes";
import type { CaldavConfig, DateRange, LoggedViewing, NewViewing, Picklists } from "./types";
import { validateCaldavConfig } from "./validate-config";
import { cacheViewing, forgetSyncFor, uncacheViewing } from "./viewings-cache";

function authHeader(config: CaldavConfig): string {
  return `Basic ${btoa(`${config.username}:${config.password}`)}`;
}

function resourceUrl(config: CaldavConfig, uid: string): string {
  const base = config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`;
  return `${base}${encodeURIComponent(uid)}.ics`;
}

function toIcalTimestamp(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z/, "Z");
}

async function assertOk(response: Response, action: string): Promise<void> {
  if (!response.ok) {
    throw new CaldavRequestFailedError(
      `${action} failed: the CalDAV server responded ${response.status} ${response.statusText}`,
      response.status,
      parseRetryAfter(response.headers.get("Retry-After")),
    );
  }
}

async function reportViewings(
  config: CaldavConfig,
  range: DateRange,
  options: { signal?: AbortSignal },
): Promise<string> {
  validateCaldavConfig(config);

  const body = `<?xml version="1.0" encoding="utf-8" ?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <C:calendar-data/>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VEVENT">
        <C:time-range start="${toIcalTimestamp(range.from)}" end="${toIcalTimestamp(range.to)}"/>
      </C:comp-filter>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>`;

  const response = await boundedFetch(
    config.baseUrl,
    {
      method: "REPORT",
      headers: {
        Authorization: authHeader(config),
        Depth: "1",
        "Content-Type": "application/xml; charset=utf-8",
      },
      body,
      // #445: a REPORT is never cached by the browser itself (#418's
      // reasoning still holds for that layer), but that doesn't cover an
      // intermediate cache — a reverse proxy or CDN in front of a
      // visitor's real CalDAV server — which can otherwise keep serving
      // a list response that predates a write that just succeeded (e.g.
      // a delete), until a full page reload happens to bypass it.
      cache: "no-store",
    },
    { signal: options.signal },
  );
  await assertOk(response, "listing events");

  return readBoundedText(response);
}

export async function listViewings(
  config: CaldavConfig,
  range: DateRange,
  options: { signal?: AbortSignal } = {},
): Promise<LoggedViewing[]> {
  return parseViewingsFromMultistatus(await reportViewings(config, range, options));
}

// A server that answers one of these can't do an incremental read, or no longer
// knows the token. Anything else is a failure the caller should hear about.
const NO_SYNC_STATUSES = new Set([400, 403, 404, 405, 409, 412, 415, 422, 501, 507]);

// RFC 6578: what changed since `token`, or everything for an empty one. Null
// means the server can't say, and the caller reads the whole calendar instead.
export async function syncChanges(
  config: CaldavConfig,
  token: string,
  options: { signal?: AbortSignal } = {},
): Promise<SyncChanges | null> {
  validateCaldavConfig(config);

  const body = `<?xml version="1.0" encoding="utf-8" ?>
<D:sync-collection xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:sync-token>${escapeXml(token)}</D:sync-token>
  <D:sync-level>1</D:sync-level>
  <D:prop>
    <C:calendar-data/>
  </D:prop>
</D:sync-collection>`;

  const response = await boundedFetch(
    config.baseUrl,
    {
      method: "REPORT",
      headers: {
        Authorization: authHeader(config),
        Depth: "0",
        "Content-Type": "application/xml; charset=utf-8",
      },
      body,
      cache: "no-store",
    },
    { signal: options.signal },
  );
  if (NO_SYNC_STATUSES.has(response.status)) return null;
  await assertOk(response, "syncing events");

  return parseSyncResponse(await readBoundedText(response));
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// #859: the same listing, with the address the server gave each event.
export async function listViewingResources(
  config: CaldavConfig,
  range: DateRange,
  options: { signal?: AbortSignal } = {},
): Promise<EventResource[]> {
  return parseEventResourcesFromMultistatus(await reportViewings(config, range, options));
}

// Raw, unparsed — shared by getViewing (parses it) and updateViewing
// (only wants whatever properties it doesn't itself know about, per
// #294's own comment on extractUnknownProperties).
async function fetchRawViewing(config: CaldavConfig, uid: string): Promise<string | null> {
  // #418: unlike listViewings's own REPORT (never cached by browsers by
  // default), a GET on one event's own resource URL is a genuinely
  // cacheable request — a CalDAV server's ETag/Last-Modified headers
  // could otherwise leave the browser quietly serving a stale copy of
  // just this one event even after it's changed server-side.
  const response = await boundedFetch(resourceUrl(config, uid), {
    method: "GET",
    headers: { Authorization: authHeader(config) },
    cache: "no-store",
  });
  if (response.status === 404) return null;
  await assertOk(response, "getting event");
  return readBoundedText(response);
}

export async function getViewing(config: CaldavConfig, uid: string): Promise<LoggedViewing | null> {
  validateCaldavConfig(config);

  const raw = await fetchRawViewing(config, uid);
  if (raw === null) return null;
  return parseVEventToViewing(raw);
}

async function putViewing(
  config: CaldavConfig,
  uid: string,
  viewing: NewViewing,
  extraLines: string[] = [],
): Promise<LoggedViewing> {
  // #432: every write this app makes attributes itself via
  // X-LAST-MODIFIED-BY, overriding whatever the caller passed (nobody
  // upstream sets this themselves) — this is what lets the diff-on-sync
  // pass tell a self-made change apart from one made by the CLI or
  // another device, and skip logging it a second time.
  const attributed: NewViewing = { ...viewing, lastModifiedBy: "web" };
  const response = await boundedFetch(resourceUrl(config, uid), {
    method: "PUT",
    headers: {
      Authorization: authHeader(config),
      "Content-Type": "text/calendar; charset=utf-8",
    },
    body: serializeViewingToVEvent(uid, attributed, extraLines),
  });
  await assertOk(response, "saving event");
  const saved = { ...attributed, uid };
  // #715: keeps the browser-side copy in step with this write, so the next
  // page doesn't serve the row as it was before.
  await cacheViewing(config, saved);
  return saved;
}

export async function createViewing(
  config: CaldavConfig,
  viewing: NewViewing,
): Promise<LoggedViewing> {
  validateCaldavConfig(config);
  const uid = crypto.randomUUID();
  const created = await putViewing(config, uid, viewing);
  await recordActivity({
    at: new Date().toISOString(),
    action: "created",
    uid,
    title: viewing.title,
    actor: "web",
  });
  return created;
}

async function readBeforeEdit(config: CaldavConfig, uid: string): Promise<string | null> {
  try {
    return await fetchRawViewing(config, uid);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `Your change wasn't saved, so try again. Reading the event first failed: ${reason}`;
    // The same class and status, so retryWhenBusy still sees a 423 or 429.
    if (error instanceof CaldavRequestFailedError) {
      throw new CaldavRequestFailedError(message, error.status, error.retryAfterMs);
    }
    throw new Error(message, { cause: error });
  }
}

// #294: reads the existing raw VEVENT first so any property this app doesn't
// itself read or write (a future movie-planner extension, say) survives being
// edited here, instead of vanishing the moment the PUT below regenerates the
// whole VEVENT body. #349: the same read gives the activity log its "before"
// state.
// #1019: a read that fails stops the save, because writing without it would
// drop those properties. A missing event (null) has none to lose.
export async function updateViewing(
  config: CaldavConfig,
  uid: string,
  viewing: NewViewing,
): Promise<LoggedViewing> {
  validateCaldavConfig(config);
  const raw = await readBeforeEdit(config, uid);
  let extraLines: string[] = [];
  let before: LoggedViewing | null = null;
  if (raw !== null) {
    extraLines = extractUnknownProperties(raw);
    try {
      before = parseVEventToViewing(raw);
    } catch {
      // Only the activity log's diff needs this, and a retry wouldn't help.
    }
  }
  const updated = await putViewing(config, uid, viewing, extraLines);
  const changes = diffViewings(before, viewing);
  if (changes.length > 0) {
    await recordActivity({
      at: new Date().toISOString(),
      action: "updated",
      uid,
      title: viewing.title,
      changes,
      actor: "web",
    });
  }
  return updated;
}

export interface DeleteOptions {
  // #840: a caller that already has the title (the purge, from its listing)
  // passes it, which skips the read below and makes the delete one request.
  title?: string;
  timeoutMs?: number;
  // #859: where the server listed the event. An event another client stored
  // under its own filename isn't at `<uid>.ics`, and a DELETE there answers 404.
  href?: string;
}

// The address the server listed, only if it is inside the calendar this app
// was pointed at: the request carries the visitor's credentials, so a listing
// can't send them to another origin or have the app delete outside the
// calendar, and never the calendar itself. Anything else falls back to the
// uid's own address.
function deleteUrl(config: CaldavConfig, uid: string, href: string | undefined): string {
  const fallback = resourceUrl(config, uid);
  if (!href) return fallback;
  try {
    const base = new URL(config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`);
    const target = new URL(href, base);
    // An event inside the calendar, not the calendar or a folder in it. The base
    // path ends in a slash, so a path under it that doesn't is deeper than it.
    const inside =
      target.origin === base.origin &&
      target.pathname.startsWith(base.pathname) &&
      !target.pathname.endsWith("/");
    return inside ? target.toString() : fallback;
  } catch {
    return fallback;
  }
}

export async function deleteViewing(
  config: CaldavConfig,
  uid: string,
  options: DeleteOptions = {},
): Promise<void> {
  validateCaldavConfig(config);

  // Best-effort, unlike updateViewing's read — a delete has nothing to
  // preserve, so it shouldn't fail just because grabbing the title for the
  // activity log couldn't read the resource first.
  let title = options.title;
  if (title === undefined) {
    try {
      const raw = await fetchRawViewing(config, uid);
      if (raw !== null) title = parseVEventToViewing(raw).title;
    } catch {
      // Best-effort.
    }
  }

  const response = await boundedFetch(
    deleteUrl(config, uid, options.href),
    {
      method: "DELETE",
      headers: { Authorization: authHeader(config) },
    },
    { timeoutMs: options.timeoutMs },
  );
  if (response.status === 404) {
    // Already gone on the server; make sure the cached copy agrees. It may also
    // sit under another file name (#859), which no change list would bring
    // back, so the next read is a full one.
    await uncacheViewing(config, uid);
    await forgetSyncFor(config);
    return;
  }
  await assertOk(response, "deleting event");
  await uncacheViewing(config, uid);
  await recordActivity({
    at: new Date().toISOString(),
    action: "deleted",
    uid,
    title,
    actor: "web",
  });
  // #432: strips this uid from the diff-on-sync snapshot right away —
  // without this, the next sync's full fetch would find it missing,
  // compare that against a snapshot that still has it, and log a
  // second "deleted" entry for a delete this app already just logged
  // above. Best-effort, same reasoning as recordActivity itself.
  await forgetCaldavSnapshot(uid);
}

function fetchPicklists(config: CaldavConfig): Promise<Response> {
  // #418: same reasoning as fetchRawViewing's own cache: "no-store" —
  // this is a single-resource GET too, so it's cacheable by the browser
  // the same way.
  return boundedFetch(resourceUrl(config, SIDECAR_UID), {
    method: "GET",
    headers: { Authorization: authHeader(config) },
    cache: "no-store",
  });
}

export async function getPicklists(config: CaldavConfig): Promise<Picklists> {
  validateCaldavConfig(config);

  const response = await fetchPicklists(config);
  if (!response.ok) return parsePicklistsFromVJournal(null);

  const raw = await readBoundedText(response);
  return parsePicklistsFromVJournal(raw);
}

async function applyPicklistChanges(config: CaldavConfig, changes: PicklistChange[]) {
  const response = await fetchPicklists(config);
  // Unlike getPicklists, only a missing sidecar counts as empty here: writing
  // over one that merely failed to read would lose it.
  if (response.status !== 404) await assertOk(response, "reading the picklist sidecar");
  const current = parsePicklistsFromVJournal(response.ok ? await readBoundedText(response) : null);
  const next = changes.reduce((lists, change) => change(lists), current);
  if (next === current) return;

  const saved = await boundedFetch(resourceUrl(config, SIDECAR_UID), {
    method: "PUT",
    headers: {
      Authorization: authHeader(config),
      "Content-Type": "text/calendar; charset=utf-8",
    },
    body: serializePicklistsToVJournal(next),
  });
  await assertOk(saved, "saving the picklist sidecar");
}

// #1041: every write replaces the whole list, so each one reads what is there
// and applies its change to that, one at a time. Writing the caller's own copy
// would drop whatever that copy hadn't seen.
let lastPicklistWrite: Promise<unknown> = Promise.resolve();
// Changes that failed to save, per calendar, to go out with the next one.
const unsavedChanges = new Map<string, PicklistChange[]>();

export async function updatePicklists(config: CaldavConfig, change: PicklistChange): Promise<void> {
  validateCaldavConfig(config);

  const calendar = JSON.stringify([config.baseUrl, config.username]);
  const write = lastPicklistWrite.then(async () => {
    const changes = [...(unsavedChanges.get(calendar) ?? []), change];
    try {
      await applyPicklistChanges(config, changes);
      unsavedChanges.delete(calendar);
    } catch (error) {
      unsavedChanges.set(calendar, changes);
      throw error;
    }
  });
  // A failed write must not stop the ones queued behind it.
  lastPicklistWrite = write.catch(() => {});
  return write;
}
