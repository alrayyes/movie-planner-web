import { CINEMA, sameMedium } from "../medium/display";

// The kinds of room offered before any viewing has one. Anything else is free
// text, remembered once a viewing is saved with it: no list is stored.
const BUILT_IN_ROOM_TYPES = ["IMAX", "Dolby Cinema", "Dolby Atmos", "4DX", "ScreenX"];

// Capitals and stray spaces don't make a new room type. A stored value is never
// rewritten, the same rule mediumKey follows.
export function roomTypeKey(roomType: string): string {
  return roomType.trim().toLowerCase();
}

export function roomTypeDisplay(roomType: string, listed = BUILT_IN_ROOM_TYPES): string {
  const key = roomTypeKey(roomType);
  return listed.find((candidate) => roomTypeKey(candidate) === key) ?? roomType;
}

// The built-in types, then the others in use, one per key.
export function roomTypeOptions(inUse: (string | undefined)[]): string[] {
  const byKey = new Map(BUILT_IN_ROOM_TYPES.map((name) => [roomTypeKey(name), name]));
  // Sorted by code unit, so the spelling that wins doesn't depend on the order
  // the viewings arrive in, and "Laser Ultra" beats "laser ultra".
  const names = inUse.flatMap((value) => (value?.trim() ? [value.trim()] : [])).sort();
  for (const name of names) {
    if (!byKey.has(roomTypeKey(name))) byKey.set(roomTypeKey(name), name);
  }
  return [...byKey.values()];
}

// Only the types a viewing carries, for filtering and for one spelling per type.
export function roomTypesInUse(inUse: (string | undefined)[]): string[] {
  const keys = new Set(inUse.map((value) => value && roomTypeKey(value)));
  return roomTypeOptions(inUse).filter((name) => keys.has(roomTypeKey(name)));
}

// What the viewing being edited was before the form changed anything.
interface OriginalViewing {
  medium: string;
  roomType?: string;
}

// Only a cinema has rooms to choose from. A viewing on another medium that
// already carries a type (a festival, or a CLI import) keeps its field, so an
// edit to something else can't drop it.
export function roomTypeFieldShown(medium: string, original?: OriginalViewing): boolean {
  if (sameMedium(medium, CINEMA)) return true;
  return Boolean(original?.roomType) && !sameMedium(original?.medium, CINEMA);
}

export function roomTypeToSave(
  selected: string,
  medium: string,
  original?: OriginalViewing,
): string | undefined {
  return roomTypeFieldShown(medium, original) ? selected || undefined : undefined;
}
