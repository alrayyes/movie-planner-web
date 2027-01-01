// The visitor's own CalDAV server + credentials — held only in the
// visitor's own browser storage and used to call their CalDAV server
// directly, per the caldav-client capability spec. Never sent to, or held
// by, any server this project runs.
export interface CaldavConfig {
  baseUrl: string;
  username: string;
  password: string;
}

// A single logged viewing, mapped to one VEVENT. Field mapping (all custom
// X-properties are plain iCalendar RFC 5545 extensions, not a server-specific
// feature, per design.md's "stay standard CalDAV" decision):
//   SUMMARY        -> title
//   DTSTART/DTEND  -> start/end
//   LOCATION       -> venue
//   X-MEDIUM       -> medium
//   X-DIRECTOR, X-ACTORS, X-RATING-IMDB, X-RATING-ROTTEN-TOMATOES,
//   X-RATING-METACRITIC, X-GENRE, X-YEAR, X-POSTER-URL, X-IMDB-ID,
//   X-SYNOPSIS -> OMDb-enriched metadata, all optional
//   X-BOOKING-REF -> the Pathé booking number, when the CLI logged it from
//     an email — this app reads and keeps it but never sets it
//   X-ROW, X-SEAT -> a Pathé booking's seat assignment, when known
//     (alrayyes/movie-planner#218) — absent for anything else, since
//     most media aren't a seated cinema booking at all
export interface LoggedViewing {
  uid: string;
  title: string;
  start: string; // ISO 8601
  end: string; // ISO 8601
  medium: string;
  venue?: string;
  // The kind of room (IMAX, Dolby Cinema, 4DX), absent when unknown. Free text,
  // shared with the CLI (alrayyes/movie-planner#604), and separate from medium.
  roomType?: string;
  // #267: a recognized venue's city/country, from the CLI's own
  // hardcoded chain/location table (alrayyes/movie-planner#217) —
  // structured, not parsed out of `venue`/LOCATION's own
  // "{venue}, {city}, {country}" text, which breaks on a venue name
  // that itself contains a comma and doesn't exist at all for a
  // web-logged venue typed free-form. Present only when the venue
  // matches that table; omitted, never guessed, otherwise — same rule
  // `geo` below already follows.
  city?: string;
  country?: string;
  // #363: a venue's own verified street-level address, from the same
  // hardcoded chain/location table city/country above come from
  // (alrayyes/movie-planner#283) — present only once the CLI has
  // confirmed a venue's exact address, omitted otherwise, same "never
  // guess" rule.
  streetAddress?: string;
  postalCode?: string;
  director?: string;
  actors?: string;
  ratingImdb?: string;
  ratingRottenTomatoes?: string;
  ratingMetacritic?: string;
  genre?: string;
  year?: string;
  posterUrl?: string;
  imdbId?: string;
  synopsis?: string;
  bookingRef?: string;
  row?: string;
  seat?: string;
  // #79: OMDb has no Letterboxd data at all — this app never sets these
  // itself. They only ever arrive via ical.ts's DESCRIPTION fallback,
  // reading what the CLI already wrote (a real Letterboxd link, not the
  // constructed search this app falls back to without one).
  letterboxdUrl?: string;
  letterboxdRating?: string;
  // #105: personal context (who it was watched with, a reaction) — the
  // CLI's own field, never touched by OMDb. Round-trips through this
  // app's own X-NOTES once written here; arrives via ical.ts's
  // DESCRIPTION fallback for a viewing the CLI logged first.
  notes?: string;
  // #8/#203: the venue's own location, when known — round-trips through
  // the VEVENT's native GEO property (RFC 5545 §3.8.1.6, `lat;lon`), not
  // an X-* extension; movie-planner's own GEO-coordinate support
  // (movie-planner#170) is what a CLI-logged viewing's geo arrives
  // through. Absent, not a sentinel value, when the venue has no known
  // coordinates.
  geo?: { lat: number; lon: number };
  // #310: the rest of OMDb's own response fields (alrayyes/movie-planner#237),
  // verbatim, no normalization — X-RATED/X-RUNTIME/X-MOVIE-LANGUAGE/
  // X-MOVIE-COUNTRY/X-METASCORE/X-IMDB-VOTES/X-DVD/X-BOX-OFFICE/
  // X-PRODUCTION/X-WEBSITE on a CLI-logged viewing. movieLanguage/
  // movieCountry, not language/country — the movie's own country/
  // language of origin, a different thing from the venue's own
  // city/country above.
  rated?: string;
  runtime?: string;
  movieLanguage?: string;
  movieCountry?: string;
  metascore?: string;
  imdbVotes?: string;
  dvd?: string;
  boxOffice?: string;
  production?: string;
  website?: string;
  // #310: longer-form OMDb text the CLI writes to DESCRIPTION rather
  // than an X-* property (`Released`/`Awards` lines, alongside the
  // existing `Plot` line this app already reads into `synopsis` above).
  // Round-trip through this app's own X-RELEASED/X-AWARDS once written
  // here, same "app's own X-* wins over DESCRIPTION" rule as
  // letterboxdUrl/notes.
  released?: string;
  awards?: string;
  // #310: a YouTube link to the movie's official trailer
  // (alrayyes/movie-planner#236), from TMDb rather than OMDb — only
  // ever present when the CLI has a `tmdb.api_key` configured, TMDb
  // found a match, and it has an official YouTube trailer among its
  // videos. Same "omit, never guess" rule as everything else here.
  // #360/#400: previously CLI-only-written; this app now writes it too,
  // via the same TMDb enrichment step as the fields below.
  trailerUrl?: string;
  // #432: who last wrote this resource — "web" (this app, forced on
  // every write by client.ts's putViewing) or "cli" (movie-planner's
  // own equivalent write path, once it starts writing this too).
  // Absent on a resource neither app has attributed yet: one that
  // predates #432, or was last touched by a CLI version that doesn't
  // write it. This is what the diff-on-sync activity log (#432) reads
  // to tell a self-made change apart from one made elsewhere, and it's
  // a single current-state property, not a history — deliberately not
  // the mechanism the log entries themselves live in (see
  // activity-log/ for why that design was rejected).
  lastModifiedBy?: string;
  // #360/#400: the rest of TMDb's own data, fetched via the shared TMDb
  // enrichment helper (src/lib/tmdb/client.ts) once OMDb has resolved an
  // IMDb ID — never a TMDb-only search. budget/popularity are stored as
  // strings, same round-trip convention as every other numeric-looking
  // OMDb field above (imdbVotes, boxOffice); TMDb's own `0` for either
  // (its own "not entered" sentinel) is normalized away to `undefined`
  // before it ever reaches here.
  collection?: string;
  certification?: string;
  keywords?: string;
  budget?: string;
  popularity?: string;
}

export type NewViewing = Omit<LoggedViewing, "uid">;

export interface DateRange {
  from: string; // ISO 8601
  to: string; // ISO 8601
}

// #452: a venue's own structured data, captured once via the "Add venue"
// form — name is the only required field; everything else is only ever
// present once a visitor actually entered it (street address/postal
// code/city/country) or the Nominatim lookup resolved coordinates for
// it. The picklist entry is the canonical source for a venue's location
// from here on — selecting one attaches these fields directly, rather
// than this app scanning `allViewings` for a matching prior entry (the
// now-superseded findKnownGeo/#339 model). A bare string is still a
// real shape a sidecar can hold (parsePicklistsFromVJournal's own
// backward-compatible parsing) — never written by this app anymore, but
// still read as `{name: value}`.
export interface VenueEntry {
  name: string;
  streetAddress?: string;
  postalCode?: string;
  city?: string;
  country?: string;
  geo?: { lat: number; lon: number };
}

// The location-management capability's picklists, held in one sidecar
// VJOURNAL rather than per-field CalDAV resources.
export interface Picklists {
  media: string[];
  venues: VenueEntry[];
}
