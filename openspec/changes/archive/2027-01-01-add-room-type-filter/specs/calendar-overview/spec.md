## ADDED Requirements

### Requirement: Overview shows and filters by room type

The system SHALL show a badge with a viewing's room type under its venue, and
none for a viewing without one, without adding a column. The system SHALL offer
a "Room type" select under "More filters" listing the types in use, one per name
regardless of capitals, and SHALL filter by name regardless of capitals.

#### Scenario: Badge

- **WHEN** the overview lists a viewing stored with the room type `imax`
- **THEN** its row SHALL show "IMAX"

#### Scenario: Filter by room type

- **WHEN** a visitor filters by "Laser Ultra" and viewings carry "Laser Ultra" and "laser ultra"
- **THEN** the system SHALL show both, and offer the type once
