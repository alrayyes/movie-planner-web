// #1138: brings the local copy up to date by asking the server only for what
// changed, and reads the whole calendar when it can't.
import { applyChanges, type SyncChanges, type SyncState } from "./sync-changes";
import type { LoggedViewing } from "./types";

export interface FetchedViewings {
  viewings: LoggedViewing[];
  // Absent when the server can't sync, so the next read is a full one too.
  sync?: SyncState;
  // The token the copy was at, when only its changes were read.
  basedOn?: string;
}

export interface IncrementalReadDeps {
  changesSince: (token: string) => Promise<SyncChanges | null>;
  readAll: () => Promise<LoggedViewing[]>;
}

export async function readIncrementally(
  copy: FetchedViewings | null,
  deps: IncrementalReadDeps,
): Promise<FetchedViewings> {
  // A copy with no token has nothing to continue from.
  const base = copy?.sync ? { viewings: copy.viewings, hrefs: copy.sync.hrefs } : null;
  const token = copy?.sync?.token ?? "";
  const delta = await deps.changesSince(token);
  if (delta) return { ...applyChanges(base, delta), basedOn: base ? token : undefined };
  // A refused token: an empty one asks for everything and gets a new token.
  if (token) {
    const everything = await deps.changesSince("");
    if (everything) return applyChanges(null, everything);
  }
  return { viewings: await deps.readAll() };
}
