# room-type-pages Specification

## Purpose

Browse viewings by the kind of room they were watched in.

## Requirements

### Requirement: Room types are listed with their viewing counts

The system SHALL list each room type in the history once at `/room-types`, with
its number of viewings. Spellings that differ only in capitals SHALL count as
one type, and a comma in a name SHALL NOT split it.

#### Scenario: Spellings merged

- **WHEN** one viewing is stored with `Laser Ultra` and one with `laser ultra`
- **THEN** the list SHALL show one type with 2 viewings

### Requirement: Each room type has a page

The system SHALL list a room type's viewings at `/room-type`, sorted by date descending, with
the same table and paging as the other attribute pages.

#### Scenario: One type's viewings

- **WHEN** a visitor follows a type in the list
- **THEN** the page SHALL show that type's viewings and their number
