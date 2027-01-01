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

// An event's own text can't match: it arrives with its "<" escaped.
function textOf(xml: string, element: string): string | undefined {
  const match = new RegExp(`<[^:>/]*:?${element}>([^<]*)<`).exec(xml);
  return match ? decodeXmlEntities((match[1] as string).trim()) : undefined;
}

// Null when the answer can't be built on: no token to continue from, or the
// server cut it short (507).
export function parseSyncResponse(xml: string): SyncChanges | null {
  const token = textOf(xml, "sync-token");
  if (!token) return null;
  const changed: EventResource[] = [];
  const removed: string[] = [];
  for (const [response] of xml.matchAll(RESPONSE)) {
    if (textOf(response, "status")?.includes(" 507 ")) return null;
    const href = textOf(response, "href");
    const [resource] = parseEventResourcesFromMultistatus(response);
    if (resource) changed.push(resource);
    else if (href) removed.push(href);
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
