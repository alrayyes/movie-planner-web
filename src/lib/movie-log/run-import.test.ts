import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parseVEventToViewing } from "../caldav/ical";
import type { LoggedViewing, NewViewing } from "../caldav/types";
import type { Credentials } from "../credentials/types";
import { exportViewingsToJson } from "./export-viewings";
import { EXTRA_FIELDS, EXTRA_LABELS } from "./extra-fields";
import { type ImportRow, type ParsedRow, parseJsonImport } from "./import-rows";
import { applyImportUpdate, importRow, planImport, planUpdates, toIsoDateTime } from "./run-import";

function row(rowNumber: number, title: string, date: string): ParsedRow {
  return { rowNumber, row: { title, date, medium: "cinema" } };
}

function exportedRow(rowNumber: number, fields: Partial<ImportRow> & { uid: string }): ParsedRow {
  return {
    rowNumber,
    row: {
      title: "Dune",
      date: "2026-01-01",
      medium: "cinema",
      start: "2026-01-01T19:00:00.000Z",
      end: "2026-01-01T21:30:00.000Z",
      ...fields,
    },
  };
}

describe("planImport", () => {
  test("flags a row matching an existing calendar entry on the same day", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "1",
        title: "Dune: Part Two",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
      },
    ];
    const plan = planImport([row(2, "Dune - Part Two", "2026-01-01")], existing);

    expect(plan[0]?.isDuplicate).toBe(true);
    expect(plan[0]?.duplicateOfTitle).toBe("Dune: Part Two");
  });

  test("doesn't flag the same title on a different day (a legitimate rewatch)", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "1",
        title: "Dune: Part Two",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
      },
    ];
    const plan = planImport([row(2, "Dune: Part Two", "2026-06-01")], existing);

    expect(plan[0]?.isDuplicate).toBe(false);
  });

  test("doesn't flag genuinely different titles, even related ones, as duplicates", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "1",
        title: "Dune",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
      },
    ];
    const plan = planImport([row(2, "Dune: Part Two", "2026-01-01")], existing);

    expect(plan[0]?.isDuplicate).toBe(false);
  });

  test("flags a within-file duplicate against an earlier row in the same import", () => {
    const plan = planImport(
      [row(2, "Paddington: In Peru", "2026-02-01"), row(3, "Paddington - In Peru", "2026-02-01")],
      [],
    );

    expect(plan[0]?.isDuplicate).toBe(false);
    expect(plan[1]?.isDuplicate).toBe(true);
    expect(plan[1]?.duplicateOfTitle).toBe("Paddington: In Peru");
  });

  test("skips rows that failed to parse", () => {
    const rows: ParsedRow[] = [{ rowNumber: 2, error: "title is required" }];
    expect(planImport(rows, [])).toHaveLength(0);
  });

  // #69
  test("a row whose uid matches an existing entry is never offered as a new create", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "dune-uid",
        title: "Dune",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
      },
    ];
    const rows = [exportedRow(2, { uid: "dune-uid", director: "Denis Villeneuve" })];

    expect(planImport(rows, existing)).toHaveLength(0);
  });
});

describe("planUpdates", () => {
  test("a uid match with a genuinely different field produces one change", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "dune-uid",
        title: "Dune",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
      },
    ];
    const rows = [exportedRow(2, { uid: "dune-uid", director: "Denis Villeneuve" })];

    const updates = planUpdates(rows, existing);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.uid).toBe("dune-uid");
    expect(updates[0]?.changes).toEqual([
      { field: "director", label: "Director", oldValue: undefined, newValue: "Denis Villeneuve" },
    ]);
  });

  test("a uid match with no actual differences produces no entry at all", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "dune-uid",
        title: "Dune",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
        director: "Denis Villeneuve",
      },
    ];
    const rows = [exportedRow(2, { uid: "dune-uid", director: "Denis Villeneuve" })];

    expect(planUpdates(rows, existing)).toHaveLength(0);
  });

  test("a field the row doesn't specify at all is left alone, not proposed as a change", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "dune-uid",
        title: "Dune",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
        director: "Denis Villeneuve",
      },
    ];
    // No `director` field on this row at all — distinct from the row
    // having it set to an empty string.
    const rows = [exportedRow(2, { uid: "dune-uid" })];

    expect(planUpdates(rows, existing)).toHaveLength(0);
  });

  test("a row with no uid at all is never an update candidate", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "dune-uid",
        title: "Dune",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
      },
    ];
    const rows = [row(2, "Dune", "2026-01-01")];

    expect(planUpdates(rows, existing)).toHaveLength(0);
  });

  test("a uid that doesn't match anything existing is never an update candidate", () => {
    const rows = [exportedRow(2, { uid: "does-not-exist", director: "Denis Villeneuve" })];

    expect(planUpdates(rows, [])).toHaveLength(0);
  });

  test("a changed start time is reported as its own change", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "dune-uid",
        title: "Dune",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
      },
    ];
    const rows = [exportedRow(2, { uid: "dune-uid", start: "2026-01-01T20:00:00.000Z" })];

    const updates = planUpdates(rows, existing);
    expect(updates[0]?.changes).toEqual([
      {
        field: "start",
        label: "Start",
        oldValue: "2026-01-01T19:00:00.000Z",
        newValue: "2026-01-01T20:00:00.000Z",
      },
    ]);
  });

  test("multiple changed fields on one row all get reported", () => {
    const existing: LoggedViewing[] = [
      {
        uid: "dune-uid",
        title: "Dune",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        medium: "cinema",
        posterUrl: "https://example.com/old-poster.jpg",
      },
    ];
    const rows = [
      exportedRow(2, {
        uid: "dune-uid",
        director: "Denis Villeneuve",
        posterUrl: "https://example.com/new-poster.jpg",
      }),
    ];

    const fields = planUpdates(rows, existing)[0]
      ?.changes.map((c) => c.field)
      .sort();
    expect(fields).toEqual(["director", "posterUrl"]);
  });
});

// #753: a row's time may carry seconds, so the stamp can't append ":00" blindly.
describe("toIsoDateTime with seconds", () => {
  test("a time with seconds keeps them", () => {
    expect(toIsoDateTime("2024-03-15", "19:00:30")).toBe(
      new Date(2024, 2, 15, 19, 0, 30).toISOString(),
    );
  });
  test("a time without seconds still works", () => {
    expect(toIsoDateTime("2024-03-15", "19:00")).toBe(
      new Date(2024, 2, 15, 19, 0, 0).toISOString(),
    );
  });
  test("no time means midnight", () => {
    expect(toIsoDateTime("2024-03-15", undefined)).toBe(
      new Date(2024, 2, 15, 0, 0, 0).toISOString(),
    );
  });
});

// #751: the duplicate check compares an existing viewing's date with the row's
// date, and the row's date is a calendar date the visitor typed. The existing
// viewing's date is the viewer's own calendar date for its start, not the UTC
// date of the stored instant: 00:30 on the 15th in Amsterdam is 23:30Z on the
// 14th, and the UTC date made a viewing logged just after midnight never match.
describe("planImport compares dates as the viewer's local date", () => {
  const inZone = (zone: string, run: () => void) => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      run();
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  };
  const lateShow = (): LoggedViewing => ({
    uid: "late",
    title: "Late Show",
    start: new Date(2024, 2, 15, 0, 30).toISOString(),
    end: new Date(2024, 2, 15, 2, 15).toISOString(),
    medium: "cinema",
  });

  test("a viewing logged at 00:30 matches a row dated that local day", () => {
    inZone("Europe/Amsterdam", () => {
      const viewing = lateShow();
      expect(viewing.start.slice(0, 10)).toBe("2024-03-14");
      const plan = planImport([row(2, "Late Show", "2024-03-15")], [viewing]);
      expect(plan[0]?.isDuplicate).toBe(true);
    });
  });

  test("and doesn't match a row dated the UTC day before", () => {
    inZone("Europe/Amsterdam", () => {
      const plan = planImport([row(2, "Late Show", "2024-03-14")], [lateShow()]);
      expect(plan[0]?.isDuplicate).toBe(false);
    });
  });

  test("a viewing logged just after midnight in summer time matches its own local day", () => {
    // One zone throughout: switching between two zones in one process depends
    // on how the runtime handles a TZ change, and a second offset is what's wanted.
    inZone("Europe/Amsterdam", () => {
      // 00:30 on 15 July in Amsterdam is UTC+2, so 22:30Z on the 14th.
      const summer: LoggedViewing = {
        uid: "summer",
        title: "Summer Show",
        start: new Date(2024, 6, 15, 0, 30).toISOString(),
        end: new Date(2024, 6, 15, 2, 0).toISOString(),
        medium: "cinema",
      };
      expect(summer.start.slice(0, 10)).toBe("2024-07-14");
      const plan = planImport([row(2, "Summer Show", "2024-07-15")], [summer]);
      expect(plan[0]?.isDuplicate).toBe(true);
    });
  });
});

// #870: a uid match whose event has lost its venue coordinates offers them back.
describe("planUpdates and the venue's coordinates", () => {
  const base: LoggedViewing = {
    uid: "u",
    title: "Dune",
    start: "2026-01-01T19:00:00.000Z",
    end: "2026-01-01T21:30:00.000Z",
    medium: "cinema",
  };
  const row = (geo?: { lat: number; lon: number }) =>
    exportedRow(2, { uid: "u", ...(geo ? { geo } : {}) });

  test("offers coordinates the existing event lacks", () => {
    const [entry] = planUpdates([row({ lat: 52.36, lon: 4.87 })], [base]);
    expect(entry?.changes).toEqual([
      { field: "geo", label: "Coordinates", oldValue: undefined, newValue: "52.36, 4.87" },
    ]);
  });

  test("offers different coordinates, showing the old ones", () => {
    const [entry] = planUpdates(
      [row({ lat: 52.36, lon: 4.87 })],
      [{ ...base, geo: { lat: 1, lon: 2 } }],
    );
    expect(entry?.changes).toEqual([
      { field: "geo", label: "Coordinates", oldValue: "1, 2", newValue: "52.36, 4.87" },
    ]);
  });

  test.each([
    ["latitude", { lat: 52.36, lon: 9 }],
    ["longitude", { lat: 9, lon: 4.87 }],
  ])("offers the coordinates when only the %s differs", (_name, existingGeo) => {
    const [entry] = planUpdates([row({ lat: 52.36, lon: 4.87 })], [{ ...base, geo: existingGeo }]);
    expect(entry?.changes).toHaveLength(1);
    expect(entry?.changes[0]?.field).toBe("geo");
  });

  test("offers nothing when the coordinates are the same", () => {
    expect(
      planUpdates([row({ lat: 52.36, lon: 4.87 })], [{ ...base, geo: { lat: 52.36, lon: 4.87 } }]),
    ).toEqual([]);
  });

  test("a row without coordinates leaves the event's own alone", () => {
    expect(planUpdates([row()], [{ ...base, geo: { lat: 1, lon: 2 } }])).toEqual([]);
  });
});

// #879: the synopsis, seat and OMDb extras an export now carries are compared too,
// driven from the same table so a new field is covered without touching this list.
describe("planUpdates and the extra fields", () => {
  const existing: LoggedViewing = {
    uid: "u",
    title: "Dune",
    start: "2026-01-01T19:00:00.000Z",
    end: "2026-01-01T21:30:00.000Z",
    medium: "cinema",
  };

  test.each(Object.values(EXTRA_FIELDS))("%s is proposed when the event lacks it", (field) => {
    const [entry] = planUpdates(
      [exportedRow(2, { uid: "u", [field]: "from the file" })],
      [existing],
    );
    expect(entry?.changes).toEqual([
      { field, label: EXTRA_LABELS[field], oldValue: undefined, newValue: "from the file" },
    ]);
  });

  test("the labels read as words, not field names", () => {
    expect(EXTRA_LABELS.synopsis).toBe("Synopsis");
    expect(EXTRA_LABELS.trailerUrl).toBe("Trailer URL");
    expect(EXTRA_LABELS.movieLanguage).toBe("Movie language");
  });

  test("a changed value shows the old one", () => {
    const [entry] = planUpdates(
      [exportedRow(2, { uid: "u", synopsis: "new" })],
      [{ ...existing, synopsis: "old" }],
    );
    expect(entry?.changes).toEqual([
      { field: "synopsis", label: "Synopsis", oldValue: "old", newValue: "new" },
    ]);
  });

  test("a row that leaves an extra field out leaves the event's own alone", () => {
    expect(
      planUpdates([exportedRow(2, { uid: "u" })], [{ ...existing, synopsis: "kept" }]),
    ).toEqual([]);
  });

  test("an empty value in the file leaves the event's own alone", () => {
    expect(
      planUpdates(
        [exportedRow(2, { uid: "u", synopsis: "" })],
        [{ ...existing, synopsis: "kept" }],
      ),
    ).toEqual([]);
  });

  test("a row identical to the event proposes nothing", () => {
    expect(
      planUpdates(
        [exportedRow(2, { uid: "u", synopsis: "same", seat: "12" })],
        [{ ...existing, synopsis: "same", seat: "12" }],
      ),
    ).toEqual([]);
  });
});

// Every comparable field is reported under its own label, which the review
// page shows the visitor as the name of the checkbox.
describe("planUpdates labels every comparable field", () => {
  const labels: [keyof ImportRow & keyof NewViewing, string][] = [
    ["title", "Title"],
    ["medium", "Medium"],
    ["venue", "Venue"],
    ["director", "Director"],
    ["actors", "Actors"],
    ["genre", "Genre"],
    ["year", "Year"],
    ["posterUrl", "Poster"],
    ["imdbId", "IMDb ID"],
    ["bookingRef", "Booking reference"],
    ["letterboxdUrl", "Letterboxd URL"],
    ["letterboxdRating", "Letterboxd rating"],
    ["notes", "Notes"],
    ["ratingImdb", "IMDb rating"],
    ["ratingRottenTomatoes", "Rotten Tomatoes rating"],
    ["ratingMetacritic", "Metacritic rating"],
    // #870
    ["city", "City"],
    ["country", "Country"],
    ["streetAddress", "Street address"],
    ["postalCode", "Postal code"],
  ];
  const existing: LoggedViewing[] = [
    {
      uid: "u",
      title: "Dune",
      start: "2026-01-01T19:00:00.000Z",
      end: "2026-01-01T21:30:00.000Z",
      medium: "cinema",
    },
  ];

  for (const [field, label] of labels) {
    test(`${field} is reported as ${label}`, () => {
      const rows = [exportedRow(2, { uid: "u", [field]: "changed value" })];
      const [entry] = planUpdates(rows, existing);
      expect(entry?.changes).toEqual([
        {
          field,
          label,
          oldValue: (existing[0] as unknown as Record<string, string | undefined>)[field],
          newValue: "changed value",
        },
      ]);
    });
  }

  test("an empty string in the row never counts as a change", () => {
    const rows = [exportedRow(2, { uid: "u", director: "" })];
    expect(planUpdates(rows, existing)).toEqual([]);
  });

  test("a changed end time is reported as its own change", () => {
    const rows = [exportedRow(2, { uid: "u", end: "2026-01-01T22:00:00.000Z" })];
    const [entry] = planUpdates(rows, existing);
    expect(entry?.changes).toEqual([
      {
        field: "end",
        label: "End",
        oldValue: "2026-01-01T21:30:00.000Z",
        newValue: "2026-01-01T22:00:00.000Z",
      },
    ]);
  });

  test("a row with no end leaves the stored end alone", () => {
    const rows = [exportedRow(2, { uid: "u", end: undefined })];
    expect(planUpdates(rows, existing)).toEqual([]);
  });
});

const CREDENTIALS: Credentials = {
  caldavUrl: "https://caldav.example.com/calendars/me/movies/",
  caldavUsername: "me",
  caldavPassword: "secret",
} as Credentials;

// Both writers PUT a VEVENT; the body is what proves which fields went out.
describe("writing to the calendar", () => {
  let originalFetch: typeof fetch;
  let puts: { url: string; body: string }[];

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    puts = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (init.method === "PUT") puts.push({ url, body: String(init.body) });
      return new Response("", { status: init.method === "PUT" ? 201 : 404 });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const unfold = (ics: string) => ics.replace(/\r?\n[ \t]/g, "");

  // #871: `Required<LoggedViewing>` stops compiling when a field is added to the
  // type, so a new field can't be forgotten here. lastModifiedBy is who last
  // saved the event, which the app stamps itself, so it isn't carried over.
  const FULL: Required<Omit<LoggedViewing, "uid" | "lastModifiedBy">> = {
    title: "Dune Part One",
    start: "2026-01-01T19:00:00.000Z",
    end: "2026-01-01T21:30:00.000Z",
    medium: "cinema",
    venue: "Odeon Amsterdam",
    roomType: "Dolby Cinema",
    city: "Amsterdam",
    country: "Netherlands",
    streetAddress: "Kinkerstraat 1",
    postalCode: "1053 AA",
    director: "Denis Villeneuve",
    actors: "Timothée Chalamet, Zendaya",
    ratingImdb: "8.0",
    ratingRottenTomatoes: "83%",
    ratingMetacritic: "74",
    genre: "Science Fiction",
    year: "2021",
    posterUrl: "https://example.com/poster.jpg",
    imdbId: "tt1160419",
    synopsis: "A boy's family is given stewardship of a desert planet.",
    bookingRef: "ABC123",
    row: "F",
    seat: "12",
    letterboxdUrl: "https://letterboxd.com/film/dune-2021/",
    letterboxdRating: "4.2",
    notes: "Watched with Sam",
    geo: { lat: 52.36, lon: 4.87 },
    rated: "PG-13",
    runtime: "155 min",
    movieLanguage: "English",
    movieCountry: "United States",
    metascore: "75",
    imdbVotes: "700,000",
    dvd: "2022-01-11",
    boxOffice: "$108,000,000",
    production: "Legendary Pictures",
    website: "https://example.com/dune",
    released: "2021-10-22",
    awards: "Won 6 Oscars",
    trailerUrl: "https://example.com/trailer",
    collection: "Dune Collection",
    certification: "NL-12",
    keywords: "desert, spice",
    budget: "$165,000,000",
    popularity: "88.1",
  };

  test("a viewing with every field survives export and import into an empty calendar", async () => {
    const exported = exportViewingsToJson([{ uid: "u", ...FULL }]);
    const parsed = parseJsonImport(exported)[0]?.row;
    expect(parsed).toBeDefined();
    await importRow(CREDENTIALS, parsed as ImportRow);
    const { start: _start, end: _end, ...rest } = FULL;
    expect(parseVEventToViewing(unfold(puts[0]?.body ?? ""))).toMatchObject(rest);
  });

  test("a file without the extra fields imports without writing any of them", async () => {
    const exported = JSON.stringify([
      { title: "Dune", date: "2026-01-01", medium: "cinema", start_time: "19:00" },
    ]);
    await importRow(CREDENTIALS, parseJsonImport(exported)[0]?.row as ImportRow);
    const body = unfold(puts[0]?.body ?? "");
    for (const property of [
      "X-SYNOPSIS",
      "X-ROW",
      "X-SEAT",
      "X-RATED",
      "X-TRAILER-URL",
      "X-BUDGET",
    ]) {
      expect(body).not.toContain(property);
    }
  });

  describe("importRow", () => {
    test("creates an entry from the row's exported instants", async () => {
      await importRow(CREDENTIALS, {
        title: "Dune",
        date: "2026-01-01",
        medium: "cinema",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        venue: "Odeon",
        director: "Denis Villeneuve",
      });
      expect(puts).toHaveLength(1);
      const body = unfold(puts[0]?.body ?? "");
      expect(body).toContain("SUMMARY:Dune");
      // Written as the visitor's own wall-clock time, so computed rather than fixed.
      expect(body).toContain(`DTSTART:${wallClock(new Date("2026-01-01T19:00:00.000Z"))}`);
      expect(body).toContain(`DTEND:${wallClock(new Date("2026-01-01T21:30:00.000Z"))}`);
      expect(body).toContain("Odeon");
      expect(body).toContain("Denis Villeneuve");
    });

    // #867: without these the created event had no GEO and every map went.
    test("writes the venue's location onto the created entry", async () => {
      await importRow(CREDENTIALS, {
        title: "Dune",
        date: "2026-01-01",
        medium: "cinema",
        start: "2026-01-01T19:00:00.000Z",
        end: "2026-01-01T21:30:00.000Z",
        venue: "Odeon",
        city: "Amsterdam",
        country: "Netherlands",
        streetAddress: "Kinkerstraat 1",
        postalCode: "1053 AA",
        geo: { lat: 52.36, lon: 4.87 },
      });
      const body = unfold(puts[0]?.body ?? "");
      expect(body).toContain("GEO:52.36;4.87");
      expect(body).toContain("X-CITY:Amsterdam");
      expect(body).toContain("X-COUNTRY:Netherlands");
      expect(body).toContain("X-STREET-ADDRESS:Kinkerstraat 1");
      expect(body).toContain("X-POSTAL-CODE:1053 AA");
    });

    test("builds start and end from date and times when there are no instants", async () => {
      await importRow(CREDENTIALS, {
        title: "Dune",
        date: "2026-01-01",
        medium: "cinema",
        startTime: "19:00",
        endTime: "21:30",
      });
      const body = unfold(puts[0]?.body ?? "");
      const start = new Date(2026, 0, 1, 19, 0);
      const end = new Date(2026, 0, 1, 21, 30);
      expect(body).toContain(`DTSTART:${wallClock(start)}`);
      expect(body).toContain(`DTEND:${wallClock(end)}`);
    });

    test("ends when it starts if the row names no end time", async () => {
      await importRow(CREDENTIALS, {
        title: "Dune",
        date: "2026-01-01",
        medium: "cinema",
        startTime: "19:00",
      });
      const body = unfold(puts[0]?.body ?? "");
      const at = wallClock(new Date(2026, 0, 1, 19, 0));
      expect(body).toContain(`DTSTART:${at}`);
      expect(body).toContain(`DTEND:${at}`);
    });
  });

  describe("applyImportUpdate", () => {
    const current: LoggedViewing = {
      uid: "u",
      title: "Dune",
      start: "2026-01-01T19:00:00.000Z",
      end: "2026-01-01T21:30:00.000Z",
      medium: "cinema",
      venue: "Odeon",
    };
    const entry = {
      rowNumber: 2,
      uid: "u",
      title: "Dune",
      changes: [
        { field: "venue", label: "Venue", oldValue: "Odeon", newValue: "Imax" },
        { field: "director", label: "Director", newValue: "Denis Villeneuve" },
      ],
    } as const;

    test("writes only the approved fields and carries the rest forward", async () => {
      await applyImportUpdate(
        CREDENTIALS,
        current,
        { ...entry, changes: [...entry.changes] },
        new Set<keyof NewViewing>(["venue"]),
      );
      expect(puts).toHaveLength(1);
      expect(puts[0]?.url).toContain("u.ics");
      const body = unfold(puts[0]?.body ?? "");
      expect(body).toContain("Imax");
      expect(body).not.toContain("Odeon");
      expect(body).not.toContain("Denis Villeneuve");
      expect(body).toContain("SUMMARY:Dune");
    });

    test("an approved coordinates change is written as GEO, and left alone when not approved", async () => {
      const geoEntry = {
        rowNumber: 2,
        uid: "u",
        title: "Dune",
        changes: [{ field: "geo", label: "Coordinates", newValue: "52.36, 4.87" }],
      } as const;
      await applyImportUpdate(
        CREDENTIALS,
        current,
        { ...geoEntry, changes: [...geoEntry.changes] },
        new Set<keyof NewViewing>(["geo"]),
      );
      expect(unfold(puts[0]?.body ?? "")).toContain("GEO:52.36;4.87");
      await applyImportUpdate(
        CREDENTIALS,
        current,
        { ...geoEntry, changes: [...geoEntry.changes] },
        new Set<keyof NewViewing>(),
      );
      expect(unfold(puts[1]?.body ?? "")).not.toContain("GEO:");
    });

    // #879: the extras an export carries can be restored onto an existing event.
    test("an approved synopsis and trailer are written, and left alone when not approved", async () => {
      const extras = {
        rowNumber: 2,
        uid: "u",
        title: "Dune",
        changes: [
          { field: "synopsis", label: "Synopsis", newValue: "A desert planet." },
          { field: "trailerUrl", label: "Trailer URL", newValue: "https://example.com/t" },
        ],
      } as const;
      await applyImportUpdate(
        CREDENTIALS,
        current,
        { ...extras, changes: [...extras.changes] },
        new Set<keyof NewViewing>(["synopsis", "trailerUrl"]),
      );
      const written = unfold(puts[0]?.body ?? "");
      expect(written).toContain("X-SYNOPSIS:A desert planet.");
      expect(written).toContain("X-TRAILER-URL:https://example.com/t");
      await applyImportUpdate(
        CREDENTIALS,
        current,
        { ...extras, changes: [...extras.changes] },
        new Set<keyof NewViewing>(),
      );
      expect(unfold(puts[1]?.body ?? "")).not.toContain("X-SYNOPSIS");
      expect(unfold(puts[1]?.body ?? "")).not.toContain("X-TRAILER-URL");
    });

    test("negative and fractional coordinates are written as given", async () => {
      const entry = {
        rowNumber: 2,
        uid: "u",
        title: "Dune",
        changes: [{ field: "geo", label: "Coordinates", newValue: "-33.87, 151.21" }],
      } as const;
      await applyImportUpdate(
        CREDENTIALS,
        current,
        { ...entry, changes: [...entry.changes] },
        new Set<keyof NewViewing>(["geo"]),
      );
      expect(unfold(puts[0]?.body ?? "")).toContain("GEO:-33.87;151.21");
    });

    test.each(["x", "5", "5, x", "", "5, ", ", 5", "1, 2, 3"])(
      "a malformed pair %p leaves the event's own coordinates alone",
      async (newValue) => {
        const entry = {
          rowNumber: 2,
          uid: "u",
          title: "Dune",
          changes: [{ field: "geo", label: "Coordinates", newValue }],
        } as const;
        await applyImportUpdate(
          CREDENTIALS,
          { ...current, geo: { lat: 7, lon: 8 } },
          { ...entry, changes: [...entry.changes] },
          new Set<keyof NewViewing>(["geo"]),
        );
        const body = unfold(puts[0]?.body ?? "");
        expect(body).toContain("GEO:7;8");
        expect(body).not.toContain("NaN");
      },
    );

    test("approving nothing writes the entry back unchanged", async () => {
      await applyImportUpdate(
        CREDENTIALS,
        current,
        { ...entry, changes: [...entry.changes] },
        new Set<keyof NewViewing>(),
      );
      const body = unfold(puts[0]?.body ?? "");
      expect(body).toContain("Odeon");
      expect(body).not.toContain("Imax");
    });
  });
});

function wallClock(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
