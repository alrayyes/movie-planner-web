// Ported from movie-planner's own src/movie_planner/importers.py — same
// required/optional fields (examples/README.md: "title, date, medium are
// required; start_time, end_time, venue, imdb_url are optional"), same
// per-row error isolation so one bad row doesn't fail the whole import.
//
// #69: also accepts the OMDb-derived fields this app's own "Export as
// JSON" produces, using the CLI's own canonical snake_case field names
// (director, actors, genre, release_year, poster_url, imdb_rating,
// rotten_tomatoes_rating, metacritic_rating, booking_ref, letterboxd_url,
// letterboxd_rating, notes — confirmed directly with a peer session
// working on movie-planner, movie_planner/omdb.py as of their #88) so a
// file either side produces needs no translation layer to read on the
// other. See public/schemas/movie-viewings.schema.json for the full
// shape.
import { localDateAndTime } from "./export-viewings";
import { type ExtraField, readExtraFields } from "./extra-fields";

export interface ImportRow extends Partial<Record<ExtraField, string>> {
  title: string;
  date: string; // YYYY-MM-DD
  medium: string;
  startTime?: string; // HH:MM
  endTime?: string; // HH:MM
  venue?: string;
  // #867: the venue's location, as this app's own export writes it.
  city?: string;
  country?: string;
  streetAddress?: string;
  postalCode?: string;
  geo?: { lat: number; lon: number };
  imdbUrl?: string;
  // Present only when this app's own "Export as JSON" wrote it — what
  // lets run-import.ts's planUpdates recognise "this row is a
  // previously exported entry" and treat it as a candidate update to
  // that exact CalDAV event rather than a new create. No other
  // consumer of this format is expected to set or understand it.
  uid?: string;
  // Full ISO instants — present only from this app's own export,
  // alongside date/startTime/endTime rather than instead of them (a
  // consumer that only understands the minimal format's date/time
  // split still gets a fully usable file). When present, importRow
  // (run-import.ts) uses these directly instead of reconstructing from
  // date/startTime/endTime, which would silently shift by the gap
  // between the exporting and importing visitor's own browser
  // timezones.
  start?: string;
  end?: string;
  director?: string;
  actors?: string;
  ratingImdb?: string;
  ratingRottenTomatoes?: string;
  ratingMetacritic?: string;
  genre?: string;
  year?: string;
  posterUrl?: string;
  imdbId?: string;
  bookingRef?: string;
  letterboxdUrl?: string;
  letterboxdRating?: string;
  notes?: string;
}

export interface ParsedRow {
  rowNumber: number;
  row?: ImportRow;
  error?: string;
  // #855: why a well-formed row was left out on purpose (an IMDb series, say).
  // Unlike `error` it isn't a fault in the file, and the form shows it apart.
  skipped?: string;
}

// Not anchored: isCalendarDate compares what it prints with the whole value, so
// any text round the date fails there.
const DATE_RE = /(\d{4})-(\d{2})-(\d{2})/;
// HH:MM or HH:MM:SS, what the CLI's time.fromisoformat and both published
// schemas accept (#753). Checked against the clock below, not only the shape.
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const YEAR_RE = /^\d+$/;
const IMDB_URL_RE = /\/title\/(tt\d+)\/?/;

function str(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

// The CLI's date.fromisoformat refuses 2024-02-30; a shape check alone didn't.
// setUTCFullYear rather than Date.UTC, which reads a year below 100 as 19xx.
function isCalendarDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match || Number(match[1]) < 1) return false;
  const date = new Date(0);
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  // A day or month that doesn't exist rolls over into the next, which changes
  // the date this prints.
  return date.toISOString().slice(0, 10) === value;
}

function isClockTime(value: string): boolean {
  const match = TIME_RE.exec(value);
  if (!match) return false;
  const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return hour <= 23 && minute <= 59 && second <= 59;
}

// A release year is digits, as the CLI's int() requires ("N/A" is refused), and
// JSON may hand in a plain integer where CSV hands in a string. Undefined for a
// blank, an error message for anything else.
function releaseYear(value: unknown): { year?: string; error?: string } {
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { year: String(value) }
      : { error: `release_year is not a valid year: "${value}"` };
  }
  const text = str(value)?.trim();
  if (!text) return {};
  if (!YEAR_RE.test(text)) return { error: `release_year is not a valid year: "${text}"` };
  return { year: text };
}

// #867: latitude and longitude come as a pair, in range. JSON hands in numbers,
// CSV strings. Undefined when both are blank, an error message otherwise.
function coordinates(
  latitude: unknown,
  longitude: unknown,
): { geo?: { lat: number; lon: number }; error?: string } {
  const read = (value: unknown): number | undefined => {
    if (typeof value === "number") return value;
    const text = str(value)?.trim();
    return text ? Number(text) : undefined;
  };
  const lat = read(latitude);
  const lon = read(longitude);
  if (lat === undefined && lon === undefined) return {};
  if (lat === undefined || lon === undefined) {
    return { error: "latitude and longitude must both be given" };
  }
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { error: `latitude is not a valid coordinate: "${String(latitude)}"` };
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    return { error: `longitude is not a valid coordinate: "${String(longitude)}"` };
  }
  return { geo: { lat, lon } };
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: over the limit before it was enforced (#1145)
function rowFromRecord(rowNumber: number, raw: Record<string, unknown>): ParsedRow {
  const title = str(raw.title)?.trim();
  if (!title) return { rowNumber, error: "title is required" };

  // #831: a viewing with no medium on the calendar exports a blank one, so a
  // row carrying this app's own uid is read back as it was written. Any other
  // row is a hand-written one and needs a medium, as the CLI's format does.
  const uid = str(raw.uid);
  const medium = str(raw.medium)?.trim() ?? "";
  if (!medium && !uid) return { rowNumber, error: "medium is required" };

  const start = str(raw.start);
  if (start && Number.isNaN(new Date(start).getTime())) {
    return { rowNumber, error: `not a valid start date-time: "${start}"` };
  }
  const end = str(raw.end);
  if (end && Number.isNaN(new Date(end).getTime())) {
    return { rowNumber, error: `not a valid end date-time: "${end}"` };
  }

  // A plain `date` field, or (this app's own export) derived from the
  // higher-precision `start` instant when `date` itself isn't given.
  const date = str(raw.date)?.trim() ?? (start ? localDateAndTime(start).date : undefined);
  if (!date || !isCalendarDate(date)) {
    return { rowNumber, error: `not a valid date: "${String(raw.date ?? "")}"` };
  }

  const startTime = str(raw.start_time);
  const endTime = str(raw.end_time);
  for (const [field, value] of [
    ["start_time", startTime],
    ["end_time", endTime],
  ] as const) {
    if (value && !isClockTime(value)) {
      return { rowNumber, error: `${field} is not a valid time: "${value}"` };
    }
  }

  const year = releaseYear(raw.release_year);
  if (year.error) return { rowNumber, error: year.error };

  const location = coordinates(raw.latitude, raw.longitude);
  if (location.error) return { rowNumber, error: location.error };

  const imdbUrlValue = str(raw.imdb_url);
  // #79's ical.ts parses the same shape out of a CLI-authored
  // DESCRIPTION line — this is that same link-to-bare-ID extraction,
  // just for a JSON/CSV field instead of free text.
  const imdbId = imdbUrlValue ? IMDB_URL_RE.exec(imdbUrlValue)?.[1] : undefined;

  return {
    rowNumber,
    row: {
      title,
      date,
      medium,
      startTime,
      endTime,
      venue: str(raw.venue),
      city: str(raw.city),
      country: str(raw.country),
      streetAddress: str(raw.street_address),
      postalCode: str(raw.postal_code),
      geo: location.geo,
      imdbUrl: imdbUrlValue,
      uid,
      start,
      end,
      director: str(raw.director),
      actors: str(raw.actors),
      ratingImdb: str(raw.imdb_rating),
      ratingRottenTomatoes: str(raw.rotten_tomatoes_rating),
      ratingMetacritic: str(raw.metacritic_rating),
      genre: str(raw.genre),
      year: year.year,
      posterUrl: str(raw.poster_url),
      imdbId,
      bookingRef: str(raw.booking_ref),
      letterboxdUrl: str(raw.letterboxd_url),
      letterboxdRating: str(raw.letterboxd_rating),
      notes: str(raw.notes),
      ...readExtraFields(raw),
    },
  };
}

export function parseJsonImport(text: string): ParsedRow[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [{ rowNumber: 1, error: "not valid JSON" }];
  }
  if (!Array.isArray(data)) return [{ rowNumber: 1, error: "expected a JSON array of rows" }];

  return data.map((raw, i) => rowFromRecord(i + 1, raw as Record<string, unknown>));
}

// A minimal RFC 4180 line parser — quoted fields (so a title can contain a
// comma), doubled-quote escaping, nothing fancier.
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: over the limit before it was enforced (#1145)
function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;

  // A row with nothing in it is a blank line, so it's dropped, which is also
  // what makes a text's final line break, and a \r\n counted as two breaks,
  // cost nothing.
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.some((cell) => cell !== "")) rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      endRow();
    } else {
      field += char;
    }
  }
  endRow();
  return rows;
}

export type CsvFormat = "native" | "letterboxd-diary" | "imdb-ratings";

export interface CsvImportOptions {
  // #844: foreign exports carry no medium, so the visitor chooses one for the file.
  medium?: string;
}

// #844: Letterboxd's diary.csv. `Date` there is when the entry was logged;
// `Watched Date` is when the film was seen, so that is the one required.
const LETTERBOXD_DIARY_HEADERS = ["Name", "Letterboxd URI", "Watched Date"];

// #851: trim() is also what drops a byte-order mark from the first column's
// name, as U+FEFF counts as whitespace to it. Header lookups must keep trimming.
function csvHeader(text: string): string[] {
  // Stryker disable next-line ArrayDeclaration: an empty file has no header, and any stand-in array still matches no column, so it reads as native either way.
  return (parseCsvLines(text)[0] ?? []).map((key) => key.trim());
}

// #844: IMDb's ratings.csv. It records the day a title was rated, not watched,
// which is the closest date it has.
const IMDB_RATINGS_HEADERS = ["Const", "Title", "Your Rating", "Date Rated"];

export function detectCsvFormat(text: string): CsvFormat {
  const header = csvHeader(text);
  const has = (names: string[]) => names.every((name) => header.includes(name));
  if (has(LETTERBOXD_DIARY_HEADERS)) return "letterboxd-diary";
  return has(IMDB_RATINGS_HEADERS) ? "imdb-ratings" : "native";
}

// #851: ratings.csv also lists series, episodes and games. IMDb spells the
// `Title Type` as a code ("tvMiniSeries") in some exports and as a display name
// ("TV Mini Series") in others, so the type is compared lowercased with spaces,
// dashes and underscores removed. Only these known non-films are turned away,
// per row; any other type, or none, is read as a film, so an unfamiliar one
// never blocks a whole file.
const IMDB_NOT_FILM_NAMES = new Map([
  ["tvseries", "a TV series"],
  ["tvminiseries", "a TV miniseries"],
  ["tvepisode", "a TV episode"],
  ["videogame", "a video game"],
  ["podcastseries", "a podcast"],
  ["podcastepisode", "a podcast episode"],
  ["musicvideo", "a music video"],
]);

function imdbNotAMovie(raw: Record<string, string | undefined>): string | undefined {
  const type = raw["Title Type"];
  if (!type) return undefined;
  const name = IMDB_NOT_FILM_NAMES.get(type.toLowerCase().replace(/[\s_-]/g, ""));
  return name && `"${(raw.Title ?? "").trim()}" is ${name} on IMDb, not a movie`;
}

function imdbRecord(
  raw: Record<string, string | undefined>,
  medium: string | undefined,
): Record<string, string | undefined> {
  const rating = raw["Your Rating"]?.trim();
  return {
    title: raw.Title,
    date: raw["Date Rated"],
    medium,
    release_year: raw.Year,
    genre: raw.Genres,
    director: raw.Directors,
    imdb_url: raw.URL,
    imdb_rating: raw["IMDb Rating"],
    notes: rating ? `Your IMDb rating: ${rating}/10` : undefined,
  };
}

function letterboxdRecord(
  raw: Record<string, string | undefined>,
  medium: string | undefined,
): Record<string, string | undefined> {
  const tags = raw.Tags?.trim();
  return {
    title: raw.Name,
    date: raw["Watched Date"],
    medium,
    release_year: raw.Year,
    letterboxd_url: raw["Letterboxd URI"],
    letterboxd_rating: raw.Rating,
    notes: tags ? `Tags: ${tags}` : undefined,
  };
}

export function parseCsvImport(text: string, options: CsvImportOptions = {}): ParsedRow[] {
  const lines = parseCsvLines(text);
  // With no lines there are no data rows to map, so the header is never read.
  const header = lines[0] as string[];
  const format = detectCsvFormat(text);

  return lines.slice(1).map((line, i) => {
    const raw: Record<string, string | undefined> = {};
    header.forEach((key, columnIndex) => {
      raw[key.trim()] = line[columnIndex];
    });
    // Row 1 is the header, so the first data row is 2 — matches the CLI's
    // own row numbering in its error/skip messages.
    const notAMovie = format === "imdb-ratings" ? imdbNotAMovie(raw) : undefined;
    if (notAMovie) return { rowNumber: i + 2, skipped: notAMovie };
    const record =
      format === "letterboxd-diary"
        ? letterboxdRecord(raw, options.medium)
        : format === "imdb-ratings"
          ? imdbRecord(raw, options.medium)
          : raw;
    return rowFromRecord(i + 2, record);
  });
}
