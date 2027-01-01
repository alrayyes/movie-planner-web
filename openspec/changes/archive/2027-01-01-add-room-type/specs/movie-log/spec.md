## ADDED Requirements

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
