import { createViewing, updateViewing } from "../caldav/client";
import type { CaldavConfig, LoggedViewing, NewViewing } from "../caldav/types";
import { fetchFreshViewings } from "../caldav/viewings-source";
import type { Credentials } from "../credentials/types";
import { isLikelyDuplicateTitle } from "./duplicates";
import { localDateAndTime } from "./export-viewings";
import { EXTRA_FIELDS, EXTRA_LABELS, type ExtraField } from "./extra-fields";
import type { ImportRow, ParsedRow } from "./import-rows";

export interface ImportPlanEntry {
  rowNumber: number;
  row: ImportRow;
  isDuplicate: boolean;
  duplicateOfTitle?: string;
}

interface DuplicateCandidate {
  title: string;
  date: string; // YYYY-MM-DD
}

function existingByUid(existing: LoggedViewing[]): Map<string, LoggedViewing> {
  return new Map(existing.map((v) => [v.uid, v]));
}

// #69: a row from the exported format whose uid matches something
// already on the calendar is a candidate *update* to that entry, not a
// new create — planImport (below) excludes these; planUpdates (further
// below) is where they're actually handled.
function isUidMatch(row: ImportRow, existing: Map<string, LoggedViewing>): boolean {
  return Boolean(row.uid && existing.has(row.uid));
}

// bulk-import spec, "Duplicate detection on import": checked against both
// the visitor's existing calendar and rows already planned earlier in the
// same file — a later row can duplicate an earlier one in the same
// upload, not only something already logged.
//
// #69: a row whose uid matches an existing entry never reaches this
// fuzzy title+date matching at all — it's handled as an update instead
// (planUpdates), never offered as a new create.
export function planImport(rows: ParsedRow[], existing: LoggedViewing[]): ImportPlanEntry[] {
  const byUid = existingByUid(existing);
  const candidates: DuplicateCandidate[] = existing.map((v) => ({
    title: v.title,
    // The viewer's own calendar date for the start (#751), not the UTC date of
    // the stored instant, which is the previous day for a viewing logged just
    // after local midnight.
    date: localDateAndTime(v.start).date,
  }));

  const plan: ImportPlanEntry[] = [];
  for (const parsed of rows) {
    if (!parsed.row || isUidMatch(parsed.row, byUid)) continue;
    const { row, rowNumber } = parsed;
    const duplicate = candidates.find(
      (c) => c.date === row.date && isLikelyDuplicateTitle(row.title, c.title),
    );
    plan.push({
      rowNumber,
      row,
      isDuplicate: Boolean(duplicate),
      duplicateOfTitle: duplicate?.title,
    });
    candidates.push({ title: row.title, date: row.date });
  }
  return plan;
}

// Every NewViewing field a row from the exported format might specify —
// start/end handled separately below since they don't map onto a single
// ImportRow field the same simple way (the minimal format's date +
// startTime/endTime split versus the exported format's own start/end).
const COMPARABLE_FIELDS: { field: keyof NewViewing; label: string }[] = [
  { field: "title", label: "Title" },
  { field: "medium", label: "Medium" },
  { field: "venue", label: "Venue" },
  { field: "director", label: "Director" },
  { field: "actors", label: "Actors" },
  { field: "genre", label: "Genre" },
  { field: "year", label: "Year" },
  { field: "posterUrl", label: "Poster" },
  { field: "imdbId", label: "IMDb ID" },
  { field: "bookingRef", label: "Booking reference" },
  { field: "letterboxdUrl", label: "Letterboxd URL" },
  { field: "letterboxdRating", label: "Letterboxd rating" },
  { field: "notes", label: "Notes" },
  { field: "ratingImdb", label: "IMDb rating" },
  { field: "ratingRottenTomatoes", label: "Rotten Tomatoes rating" },
  { field: "ratingMetacritic", label: "Metacritic rating" },
  // #870: the venue's location, so a re-import can restore what an event lost.
  { field: "city", label: "City" },
  { field: "country", label: "Country" },
  { field: "streetAddress", label: "Street address" },
  { field: "postalCode", label: "Postal code" },
  // #879: the synopsis, seat and OMDb extras, from the same table the export uses.
  ...Object.values(EXTRA_FIELDS).map((field) => ({ field, label: EXTRA_LABELS[field] })),
];

// A review row shows a string, so coordinates travel as "lat, lon" and are
// read back the same way when the change is applied.
function formatGeo(geo: { lat: number; lon: number }): string {
  return `${geo.lat}, ${geo.lon}`;
}

function parseGeo(text: string): { lat: number; lon: number } | undefined {
  const parts = text.split(",").map((part) => part.trim());
  // Number("") is 0, so a blank half has to be refused before it is read.
  if (parts.length !== 2 || parts.some((part) => part === "")) return undefined;
  const [lat, lon] = parts.map(Number) as [number, number];
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : undefined;
}

interface FieldChange {
  field: keyof NewViewing;
  label: string;
  oldValue?: string;
  newValue: string;
}

export interface ImportUpdateEntry {
  rowNumber: number;
  uid: string;
  title: string;
  changes: FieldChange[];
}

// bulk-import spec, "Updating an existing entry by uid": the calendar is
// the source of truth, so a re-imported row only ever touches a field it
// actually specifies and that genuinely differs — a field the row
// leaves unset is left alone, never treated as "clear this", and a row
// with no real differences produces no entry (and so no request) at all.
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: over the limit before it was enforced (#1145)
export function planUpdates(rows: ParsedRow[], existing: LoggedViewing[]): ImportUpdateEntry[] {
  const byUid = existingByUid(existing);
  const updates: ImportUpdateEntry[] = [];

  for (const parsed of rows) {
    const row = parsed.row;
    if (!row?.uid) continue;
    const current = byUid.get(row.uid);
    if (!current) continue;
    const uid = row.uid;

    const changes: FieldChange[] = [];
    for (const { field, label } of COMPARABLE_FIELDS) {
      const newValue = row[field as keyof ImportRow];
      if (typeof newValue !== "string" || newValue === "") continue;
      const oldValue = current[field as keyof LoggedViewing] as string | undefined;
      if (newValue !== oldValue) changes.push({ field, label, oldValue, newValue });
    }
    const { geo } = row;
    const known = current.geo;
    if (geo && (known === undefined || known.lat !== geo.lat || known.lon !== geo.lon)) {
      changes.push({
        field: "geo",
        label: "Coordinates",
        oldValue: known ? formatGeo(known) : undefined,
        newValue: formatGeo(geo),
      });
    }
    if (row.start && row.start !== current.start) {
      changes.push({
        field: "start",
        label: "Start",
        oldValue: current.start,
        newValue: row.start,
      });
    }
    if (row.end && row.end !== current.end) {
      changes.push({ field: "end", label: "End", oldValue: current.end, newValue: row.end });
    }

    if (changes.length > 0) {
      updates.push({ rowNumber: parsed.rowNumber, uid, title: row.title, changes });
    }
  }
  return updates;
}

// Moved to ../caldav/range so the viewings cache can use it without a cycle
// through this file; re-exported so existing imports keep working.
export { importCheckRange } from "../caldav/range";

// No timezone in the minimal import format, same as the manual log
// form's date + optional time fields — interpreted as the visitor's own
// browser timezone, not assumed to be anywhere specific. A missing time
// defaults to midnight; shared with LogViewingForm.svelte so both entry
// points treat "no time given" identically.
export function toIsoDateTime(date: string, time: string | undefined): string {
  // HH:MM or HH:MM:SS (#753): Date reads both as local time.
  return new Date(`${date}T${time ?? "00:00"}`).toISOString();
}

function configFromCredentials(credentials: Credentials): CaldavConfig {
  return {
    baseUrl: credentials.caldavUrl,
    username: credentials.caldavUsername,
    password: credentials.caldavPassword,
  };
}

function pickExtraFields(row: ImportRow): Partial<Record<ExtraField, string>> {
  return Object.fromEntries(Object.values(EXTRA_FIELDS).map((field) => [field, row[field]]));
}

export async function importRow(credentials: Credentials, row: ImportRow): Promise<void> {
  // #69: the exported format supplies full ISO instants directly —
  // using those (rather than reconstructing from date + startTime/
  // endTime in this browser's own timezone) is what keeps a re-import
  // exact regardless of which timezone the importing visitor is in.
  const start = row.start ?? toIsoDateTime(row.date, row.startTime);
  const end = row.end ?? toIsoDateTime(row.date, row.endTime ?? row.startTime);
  const viewing: NewViewing = {
    title: row.title,
    start,
    end,
    medium: row.medium,
    venue: row.venue,
    city: row.city,
    country: row.country,
    streetAddress: row.streetAddress,
    postalCode: row.postalCode,
    geo: row.geo,
    director: row.director,
    actors: row.actors,
    ratingImdb: row.ratingImdb,
    ratingRottenTomatoes: row.ratingRottenTomatoes,
    ratingMetacritic: row.ratingMetacritic,
    genre: row.genre,
    year: row.year,
    posterUrl: row.posterUrl,
    imdbId: row.imdbId,
    bookingRef: row.bookingRef,
    letterboxdUrl: row.letterboxdUrl,
    letterboxdRating: row.letterboxdRating,
    notes: row.notes,
    ...pickExtraFields(row),
  };
  await createViewing(configFromCredentials(credentials), viewing);
}

// #69: applies only the fields the visitor approved (checked on the
// review page) — every other field on the existing entry is carried
// forward unchanged, same principle as any other edit in this app.
export async function applyImportUpdate(
  credentials: Credentials,
  current: LoggedViewing,
  entry: ImportUpdateEntry,
  approvedFields: ReadonlySet<keyof NewViewing>,
): Promise<void> {
  const updated: NewViewing = { ...current };
  for (const change of entry.changes) {
    if (approvedFields.has(change.field)) {
      if (change.field === "geo") {
        // A pair that doesn't parse is skipped, never written as NaN.
        updated.geo = parseGeo(change.newValue) ?? updated.geo;
      } else {
        // #8/#203: NewViewing has a non-string `geo` field, handled above, but
        // it's enough to break a direct `as` (no longer a sufficient
        // structural overlap), hence the `unknown` hop.
        (updated as unknown as Record<string, string>)[change.field] = change.newValue;
      }
    }
  }
  await updateViewing(configFromCredentials(credentials), entry.uid, updated);
}

export async function fetchExistingForImportCheck(
  credentials: Credentials,
): Promise<LoggedViewing[]> {
  // #715: the duplicate check must see the server's own list, not a cached one.
  return fetchFreshViewings(configFromCredentials(credentials));
}
