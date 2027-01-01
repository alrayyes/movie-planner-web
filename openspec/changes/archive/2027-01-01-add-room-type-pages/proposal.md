## Why

Every other attribute on the details page links to a page listing its viewings.
The room type doesn't. Tracked as movie-planner-web#1150.

## What Changes

- `/room-types` lists each room type once with its number of viewings.
- `/room-type` lists one type's viewings.
- The details page links the room type to that page.

## Capabilities

### New Capabilities

- `room-type-pages`: the room type listing and per-type pages.

### Modified Capabilities

- `movie-details`: the room type is a link.

## Impact

One new attribute kind on the shared listing and detail components. No data
change.
