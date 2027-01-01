## MODIFIED Requirements

### Requirement: Details page shows the room type

The system SHALL show a viewing's room type when it has one, as a link to that
type's page.

#### Scenario: Room type shown

- **WHEN** a visitor opens a viewing stored with the room type `imax`
- **THEN** the details SHALL show "IMAX", linking to `/room-type?roomType=IMAX`
