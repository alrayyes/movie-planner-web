// RFC 6578 collection synchronization: what a sync-collection REPORT says, and
// what it does to the copy this browser holds.
import { decodeXmlEntities, type EventResource, parseEventResourcesFromMultistatus } from "./ical";
import type { LoggedViewing } from "./types";

export interface SyncChanges {
  token: string;
  changed: EventResource[];
  // Addresses that no longer hold a viewing.
  removed: string[];
}

export interface SyncState {
  token: string;
  // Where the server keeps each viewing, by uid. A removal names only that.
  hrefs: Record<string, string>;
}

const RESPONSE = /<[^:>]*:?response[\s>][\s\S]*?<\/[^:>]*:?response>/g;

// The closing tag, whatever its prefix.
const PROPSTAT = "propstat>";
const HAS_DATA = /<[^:>/]*:?calendar-data(?:\s[^>]*)?(?<!\/)>\s*[^<\s]/;

const SYNC_TOKEN = /<[^:>/]*:?sync-token(?:\s[^>]*)?>([^<]*)</;
const STATUS = /<[^:>/]*:?status(?:\s[^>]*)?>([^<]*)</;
const HREF = /<[^:>/]*:?href(?:\s[^>]*)?>([^<]*)</;

// An event's own text can't match: it arrives with its "<" escaped.
function textOf(xml: string, element: RegExp): string | undefined {
  const match = element.exec(xml);
  return match ? decodeXmlEntities((match[1] as string).trim()) : undefined;
}

// Null when the answer can't be built on: no token to continue from, the
// server cut it short (507), or it names a changed event without its data,
// which RFC 6578 allows.
export function parseSyncResponse(xml: string): SyncChanges | null {
  const token = textOf(xml, SYNC_TOKEN);
  if (!token) return null;
  const changed: EventResource[] = [];
  const removed: string[] = [];
  for (const [response] of xml.matchAll(RESPONSE)) {
    const status = textOf(response, STATUS);
    if (status?.includes(" 507 ")) return null;
    const href = textOf(response, HREF);
    const [resource] = parseEventResourcesFromMultistatus(response);
    if (resource) changed.push(resource);
    if (resource || !href) continue;
    // A removal is a 404 for the member itself, not for one of its properties.
    const gone = !response.includes(PROPSTAT) && status?.includes(" 404 ");
    // Data that isn't a viewing is gone too, as a full read would drop it.
    if (gone || HAS_DATA.test(response)) removed.push(href);
    else if (!href.endsWith("/")) return null;
  }
  return { token, changed, removed };
}

// Stryker disable BlockStatement: an emptied catch returns undefined too.
function uidFromHref(href: string): string | undefined {
  try {
    return decodeURIComponent(href.slice(href.lastIndexOf("/") + 1)).replace(/\.ics$/, "");
  } catch {
    return undefined;
  }
}
// Stryker restore BlockStatement

export function applyChanges(
  base: { viewings: LoggedViewing[]; hrefs: Record<string, string> } | null,
  delta: SyncChanges,
): { viewings: LoggedViewing[]; sync: SyncState } {
  const viewings = new Map(base?.viewings.map((v) => [v.uid, v]));
  const hrefs = new Map(Object.entries(base?.hrefs ?? {}));
  const uids = new Map([...hrefs].map(([uid, href]) => [href, uid]));

  const drop = (uid: string) => {
    viewings.delete(uid);
    hrefs.delete(uid);
  };
  for (const href of delta.removed) {
    const known = uids.get(href);
    const named = uidFromHref(href);
    if (known !== undefined) drop(known);
    // Saved by this app since the last sync, so no address is on record.
    else if (named !== undefined && !hrefs.has(named)) drop(named);
  }
  for (const { href, viewing } of delta.changed) {
    if (href !== undefined) {
      const previous = uids.get(href);
      if (previous !== undefined && previous !== viewing.uid) drop(previous);
      hrefs.set(viewing.uid, href);
    }
    viewings.set(viewing.uid, viewing);
  }
  return {
    viewings: [...viewings.values()],
    sync: { token: delta.token, hrefs: Object.fromEntries(hrefs) },
  };
}
