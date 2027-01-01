## Purpose

Lets a visitor log a viewing from a form, matching the CLI's `log`
command, with best-effort ratings enrichment. The web app doesn't parse
emails; the CLI's `from-pathe-email` command is how a booking email gets
logged.

## Requirements

### Requirement: Manual log form

The system SHALL let a visitor log a viewing by submitting title, date,
start/end time, medium, and venue, and SHALL write it as a CalDAV event.

#### Scenario: Minimal manual log

- **WHEN** a visitor submits the log form with title, date, start/end time, and medium
- **THEN** the system SHALL create a corresponding CalDAV event in the visitor's calendar

### Requirement: Search-and-select-first wizard from the header button

The system SHALL let a visitor open a two-step dialog from the "Log a
viewing" header button, reachable from every page, without navigating
away. Step one SHALL require finding the movie — a title, optionally
searched and picked from OMDb — before step two shows date, start/end
time, medium, and venue. A visitor SHALL be able to return from step
two to step one without losing anything already entered in step two.
Logging SHALL close the dialog and leave the visitor on the page it was
opened from.

#### Scenario: Search-and-select before the rest of the form

- **WHEN** a visitor opens the header wizard and has not yet entered a title
- **THEN** the system SHALL show only the title/search step, with no date, medium, or venue fields visible

#### Scenario: Back preserves step two

- **WHEN** a visitor on step two returns to step one and then goes forward again
- **THEN** the system SHALL show step two with every field they had already entered still in place

#### Scenario: Logging stays on the current page

- **WHEN** a visitor opens the wizard from a page other than `/log` and successfully logs a viewing
- **THEN** the system SHALL close the dialog and leave the visitor on that same page, not navigate to `/log`

### Requirement: Best-effort OMDb enrichment

The system SHALL, when an OMDb API key is stored, look up a
best-matching result for a logged title and attach it to the entry
automatically, without prompting the visitor to disambiguate. This
holds for the successful case only: a confident single match always
attaches without a prompt.

#### Scenario: Confident single match

- **WHEN** a logged title's lookup finds a single confident OMDb match
- **THEN** the system SHALL attach it automatically, with no disambiguation prompt; a visitor who still gets a wrong match SHALL be able to correct it by adjusting the logged title (movie-editing capability) to something OMDb's search resolves more precisely, then refreshing — the OMDb-sourced fields themselves aren't directly editable, since re-running the lookup against the same unchanged title would just repeat the same match

### Requirement: Disambiguation picker on no confident match

The system SHALL, when the best-effort lookup finds no confident
match for a logged (or refreshed) title, search OMDb for candidate
titles and, if any are found, show the visitor a picker listing each
candidate's poster, title, and release year, rather than silently
logging the entry with no metadata. Selecting a candidate SHALL fetch
that title's full details and attach them, the same as an automatic
match would. The system SHALL let the visitor dismiss the picker and
continue without OMDb metadata, matching the outcome of finding no
candidates at all.

#### Scenario: No confident match, candidates found

- **WHEN** a visitor with an OMDb key set logs or refreshes a title with no single confident OMDb match, and OMDb's search returns candidates
- **THEN** the system SHALL show a picker of those candidates' posters, titles, and years, and attach the visitor's chosen candidate's full details on selection

#### Scenario: No candidates at all

- **WHEN** a visitor with an OMDb key set logs or refreshes a title OMDb's search returns no candidates for
- **THEN** the system SHALL leave the entry without OMDb metadata, with no picker shown, matching the CLI's original best-effort-or-nothing behaviour

#### Scenario: Picker dismissed

- **WHEN** a visitor dismisses the disambiguation picker without choosing a candidate
- **THEN** the system SHALL leave the entry without OMDb metadata, the same as if no candidates had been found

### Requirement: Optional coordinate lookup when logging at a new venue

The system SHALL offer an optional, skippable address-search lookup to
attach coordinates to a viewing's venue when logging it, if that venue
has no known coordinates from an earlier logged viewing. The system
SHALL log the viewing successfully whether or not this lookup is used.

#### Scenario: Logging at a venue with no known coordinates

- **WHEN** a visitor logs a viewing at a venue with no known coordinates and uses the address-search lookup to pick a match
- **THEN** the system SHALL attach the resulting coordinates to the logged viewing

#### Scenario: Skipping the lookup

- **WHEN** a visitor logs a viewing at a venue with no known coordinates and does not use the address-search lookup
- **THEN** the system SHALL log the viewing successfully with no coordinates attached

### Requirement: Reuses a venue's known coordinates instead of re-prompting

The system SHALL reuse the coordinates from an earlier logged viewing at
the same venue, without prompting for the address-search lookup again,
when logging a new viewing at a venue that already has known
coordinates.

#### Scenario: Logging again at an already-located venue

- **WHEN** a visitor logs a viewing at a venue that already has known coordinates from an earlier logged viewing
- **THEN** the system SHALL attach those same coordinates automatically and SHALL NOT prompt for the address-search lookup

### Requirement: Log a room type for a cinema viewing

The system SHALL offer an optional room type when the medium is Cinema, with
the built-in types, those on logged viewings and any just added, one entry per
name regardless of capitals. It SHALL save no room type for another medium.

#### Scenario: Log with a room type

- **WHEN** a visitor logs a cinema viewing with a room type chosen
- **THEN** the created event SHALL carry `X-ROOM-TYPE` with that value

#### Scenario: Another medium

- **WHEN** a visitor changes the medium from Cinema before saving
- **THEN** the field SHALL hide and no room type SHALL be saved
