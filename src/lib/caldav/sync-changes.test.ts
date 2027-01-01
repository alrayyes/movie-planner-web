import { describe, expect, test } from "bun:test";
import { applyChanges, parseSyncResponse } from "./sync-changes";
import type { LoggedViewing } from "./types";

const DUNE: LoggedViewing = {
  uid: "dune",
  title: "Dune",
  start: "2026-01-01T19:00:00.000Z",
  end: "2026-01-01T21:30:00.000Z",
  medium: "",
};
const ANORA: LoggedViewing = { ...DUNE, uid: "anora", title: "Anora" };

function event(uid: string, title: string): string {
  return `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:${uid}\nSUMMARY:${title}\nDTSTART:20260101T190000Z\nDTEND:20260101T213000Z\nEND:VEVENT\nEND:VCALENDAR\n`;
}
const found = (href: string, data: string) =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop><cal:calendar-data>${data}</cal:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
const gone = (href: string) =>
  `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
const multistatus = (body: string, token = "<d:sync-token>t&amp;2</d:sync-token>") =>
  `<d:multistatus xmlns:d="DAV:">${body}${token}</d:multistatus>`;

describe("parseSyncResponse", () => {
  test("reads the new token, the changed events and the removed addresses", () => {
    const xml = multistatus(found("/c/dune.ics", event("dune", "Dune")) + gone("/c/a&amp;b.ics"));
    expect(parseSyncResponse(xml)).toEqual({
      token: "t&2",
      changed: [{ href: "/c/dune.ics", viewing: DUNE }],
      removed: ["/c/a&b.ics"],
    });
  });

  test("an event's own text saying 404 doesn't remove it", () => {
    const xml = multistatus(found("/c/dune.ics", event("dune", "HTTP/1.1 404 Not Found")));
    expect(parseSyncResponse(xml)?.removed).toEqual([]);
  });

  test("a changed resource that isn't a viewing counts as removed", () => {
    const xml = multistatus(found("/c/list.ics", "BEGIN:VCALENDAR\nEND:VCALENDAR\n"));
    expect(parseSyncResponse(xml)).toEqual({ token: "t&2", changed: [], removed: ["/c/list.ics"] });
  });

  test.each([
    ["", "no prefix"],
    ["dav:", "a longer prefix"],
  ])("reads responses written with %p (%s)", (p) => {
    const xml =
      `<${p}multistatus><${p}response xml:lang="en"><${p}href>\n  /c/dune.ics\n </${p}href>` +
      `<${p}propstat><${p}prop><${p}calendar-data content-type="text/calendar">${event("dune", "Dune")}` +
      `</${p}calendar-data></${p}prop></${p}propstat></${p}response>` +
      `<${p}response><${p}href>/c/old.ics</${p}href><${p}status>HTTP/1.1 404 Not Found</${p}status></${p}response>` +
      `<${p}sync-token> t2 </${p}sync-token></${p}multistatus>`;
    expect(parseSyncResponse(xml)).toEqual({
      token: "t2",
      changed: [{ href: "/c/dune.ics", viewing: DUNE }],
      removed: ["/c/old.ics"],
    });
  });

  test("decodes what the server escaped", () => {
    const xml = multistatus(gone("/c/&lt;a&gt;.ics"));
    expect(parseSyncResponse(xml)?.removed).toEqual(["/c/<a>.ics"]);
  });

  const bare = (href: string, prop = "") =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${prop}</d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`;

  test.each(["", "<cal:calendar-data/>", "<cal:calendar-data></cal:calendar-data>"])(
    "reads in full when a changed event comes without its data (%p)",
    (prop) => {
      expect(parseSyncResponse(multistatus(bare("/c/dune.ics", prop)))).toBeNull();
    },
  );

  test("reads in full on a member refused for another reason", () => {
    const refused = `<d:response><d:href>/c/a.ics</d:href><d:status>HTTP/1.1 403 Forbidden</d:status></d:response>`;
    expect(parseSyncResponse(multistatus(refused))).toBeNull();
  });

  test("ignores the collection listing itself", () => {
    expect(parseSyncResponse(multistatus(bare("/c/")))?.removed).toEqual([]);
  });

  test("reads an address and a status that carry attributes", () => {
    const xml = multistatus(
      `<d:response><d:href xmlns:d="DAV:">/c/a.ics</d:href><d:status xml:lang="en">HTTP/1.1 404 Not Found</d:status></d:response>`,
    );
    expect(parseSyncResponse(xml)).toMatchObject({ changed: [], removed: ["/c/a.ics"] });
  });

  test.each(["calendar-data", 'C:calendar-data content-type="text/calendar"'])(
    "drops a member whose data isn't a viewing (%p)",
    (element) => {
      const name = element.split(" ")[0];
      const parsed = parseSyncResponse(
        multistatus(bare("/c/note.ics", `<${element}>junk</${name}>`)),
      );
      expect(parsed).toEqual({ token: expect.any(String), changed: [], removed: ["/c/note.ics"] });
    },
  );

  test("reads a token that carries attributes", () => {
    const xml = '<multistatus><sync-token xml:lang="en">t9</sync-token></multistatus>';
    expect(parseSyncResponse(xml)?.token).toBe("t9");
  });

  test("can't be used without a token", () => {
    expect(parseSyncResponse(multistatus("", ""))).toBeNull();
  });

  test("can't be used when the server cut the list short", () => {
    const cut = `<d:response><d:href>/c/</d:href><d:status>HTTP/1.1 507 Insufficient Storage</d:status></d:response>`;
    expect(parseSyncResponse(multistatus(cut))).toBeNull();
  });
});

describe("applyChanges", () => {
  const base = { viewings: [DUNE, ANORA], hrefs: { dune: "/c/x.ics", anora: "/c/anora.ics" } };

  test("takes a first, complete answer as the whole list", () => {
    const delta = { token: "t1", changed: [{ href: "/c/x.ics", viewing: DUNE }], removed: [] };
    expect(applyChanges(null, delta)).toEqual({
      viewings: [DUNE],
      sync: { token: "t1", hrefs: { dune: "/c/x.ics" } },
    });
  });

  test("updates an event in place and adds a new one at the end", () => {
    const edited = { ...DUNE, title: "Dune: Part Two" };
    const alien = { ...DUNE, uid: "alien", title: "Alien" };
    const delta = {
      token: "t2",
      changed: [
        { href: "/c/alien.ics", viewing: alien },
        { href: "/c/x.ics", viewing: edited },
      ],
      removed: [],
    };
    expect(applyChanges(base, delta).viewings).toEqual([edited, ANORA, alien]);
  });

  test("removes by the address the server gave, whatever the file is called", () => {
    const result = applyChanges(base, { token: "t2", changed: [], removed: ["/c/x.ics"] });
    expect(result).toEqual({
      viewings: [ANORA],
      sync: { token: "t2", hrefs: { anora: "/c/anora.ics" } },
    });
  });

  test("removes an event saved here, which has no address yet, by its file name", () => {
    const saved = { viewings: [{ ...DUNE, uid: "a b" }], hrefs: {} };
    const result = applyChanges(saved, { token: "t2", changed: [], removed: ["/c/a%20b.ics"] });
    expect(result.viewings).toEqual([]);
  });

  test("doesn't take a file name for an event that has another address", () => {
    const result = applyChanges(base, { token: "t2", changed: [], removed: ["/old/anora.ics"] });
    expect(result.viewings).toEqual([DUNE, ANORA]);
  });

  test("takes only the ending off a file name", () => {
    const saved = { viewings: [{ ...DUNE, uid: "a.ics.b" }], hrefs: {} };
    const result = applyChanges(saved, { token: "t2", changed: [], removed: ["/c/a.ics.b.ics"] });
    expect(result.viewings).toEqual([]);
  });

  test("ignores an address it can't decode", () => {
    const result = applyChanges(base, { token: "t2", changed: [], removed: ["/c/%.ics"] });
    expect(result.viewings).toEqual([DUNE, ANORA]);
  });

  test("drops the event an address used to hold", () => {
    const alien = { ...DUNE, uid: "alien" };
    const delta = { token: "t2", changed: [{ href: "/c/x.ics", viewing: alien }], removed: [] };
    expect(applyChanges(base, delta).viewings).toEqual([ANORA, alien]);
  });
});
