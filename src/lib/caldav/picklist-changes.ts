// #1041: a save is described as a change, which updatePicklists applies to the
// lists as they are on the server by then. Each returns what it was given when
// there is nothing to change.
import type { Picklists, VenueEntry } from "./types";

export type PicklistChange = (current: Picklists) => Picklists;

export function addMedium(name: string): PicklistChange {
  return (current) =>
    current.media.includes(name) ? current : { ...current, media: [...current.media, name] };
}

// A venue that is already listed only gains what it was missing, so details
// typed against an out-of-date list aren't dropped.
export function addVenues(entries: VenueEntry[]): PicklistChange {
  return (current) => entries.reduce(addVenue, current);
}

function addVenue(current: Picklists, entry: VenueEntry): Picklists {
  const listed = current.venues.find((existing) => existing.name === entry.name);
  if (!listed) return { ...current, venues: [...current.venues, entry] };

  const filled: VenueEntry = { ...entry, ...withoutUndefined(listed) };
  const gained = Object.keys(withoutUndefined(filled)).length;
  if (gained === Object.keys(withoutUndefined(listed)).length) return current;
  return {
    ...current,
    venues: current.venues.map((existing) => (existing === listed ? filled : existing)),
  };
}

function withoutUndefined(entry: VenueEntry): VenueEntry {
  return Object.fromEntries(
    Object.entries(entry).filter(([, value]) => value !== undefined),
  ) as VenueEntry;
}

export function replaceVenue(entry: VenueEntry): PicklistChange {
  return (current) => {
    if (!current.venues.some((existing) => existing.name === entry.name)) {
      return addVenues([entry])(current);
    }
    return {
      ...current,
      venues: current.venues.map((existing) => (existing.name === entry.name ? entry : existing)),
    };
  };
}

// What a logged viewing teaches the lists.
export function learnPicklists(medium: string, venue: string | undefined): PicklistChange {
  return (current) => {
    const withMedium = medium ? addMedium(medium)(current) : current;
    return venue ? addVenues([{ name: venue }])(withMedium) : withMedium;
  };
}
