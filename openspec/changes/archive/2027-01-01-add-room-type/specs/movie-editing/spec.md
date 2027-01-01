## ADDED Requirements

### Requirement: Edit a viewing's room type

The system SHALL let a visitor set, change and remove a cinema viewing's room
type, and SHALL keep the stored spelling when another field is edited. A
viewing that started on another medium with a room type SHALL keep the field.

#### Scenario: A cinema viewing moves to another medium

- **WHEN** a visitor saves a cinema viewing with a room type on another medium
- **THEN** the system SHALL remove the room type

#### Scenario: Another client's room type on a non-cinema viewing

- **WHEN** a visitor edits another field of such a viewing and saves
- **THEN** the room type SHALL be unchanged
