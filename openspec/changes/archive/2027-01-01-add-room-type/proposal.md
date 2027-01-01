## Why

A visitor can't record whether a cinema trip was in IMAX, Dolby Cinema or
another kind of room. Tracked as movie-planner-web#1136; the property's name is
shared with the CLI (alrayyes/movie-planner#604).

## What Changes

- A viewing has an optional free-text room type, stored as `X-ROOM-TYPE` and
  exported as `room_type`.
- The log dialog, `/log` and the edit form offer it for cinema viewings.
- The details page shows it.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `movie-log`: logging a room type.
- `movie-editing`: changing and keeping a room type.
- `movie-details`: showing a room type.

## Impact

The CalDAV mapping, the import/export schema and three Svelte forms. No
migration: a viewing without the property has no room type.

## Sources

- [Pathé experiences](https://www.pathe.nl/en/experiences), where the built-in
  names come from.
