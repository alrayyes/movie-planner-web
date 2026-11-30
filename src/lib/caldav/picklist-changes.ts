// #1041: a save is described as a change, which updatePicklists applies to the
// lists as they are on the server by then. Each returns what it was given when
// there is nothing to change.
import type { Picklists, VenueEntry } from "./types";

export type PicklistChange = (current: Picklists) => Picklists;

export function addMedium(name: string): PicklistChange {
  return (current) =>
    current.media.includes(name) ? current : { ...current, media: [...current.media, name] };
}

export function addVenues(entries: VenueEntry[]): PicklistChange {
  return (current) => {
    const added = entries.filter(
      (entry) => !current.venues.some((existing) => existing.name === entry.name),
    );
    return added.length ? { ...current, venues: [...current.venues, ...added] } : current;
  };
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
