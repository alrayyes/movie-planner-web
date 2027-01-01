// There's no server to report to (ADR 0002), so a failure is shown to the
// visitor and stays in their browser. The messages are fixed text: an error's
// own message can carry a calendar URL or a key.
export const CHUNK_MESSAGE = "Part of this page couldn't load. Reload to try again.";
export const UNEXPECTED_MESSAGE = "Something went wrong. Reload the page if it keeps happening.";

const RELOADED_AT_KEY = "movie-planner-web-chunk-reload";
// A second failure this soon after reloading means reloading doesn't help.
const RELOAD_WINDOW_MS = 60_000;
// How long the errors that follow a lost chunk are taken to be caused by it.
const FOLLOW_ON_MS = 5_000;

interface FailureOptions {
  storage: Storage | null;
  reload: () => void;
  show: (message: string) => void;
  now?: () => number;
}

export function createFailureHandler({ storage, reload, show, now = Date.now }: FailureOptions) {
  const seen = new Set<string>();

  // False when reloading now could loop.
  function claimReload(): boolean {
    if (!storage) return false;
    try {
      const last = Number(storage.getItem(RELOADED_AT_KEY) ?? Number.NEGATIVE_INFINITY);
      if (now() - last < RELOAD_WINDOW_MS) return false;
      storage.setItem(RELOADED_AT_KEY, String(now()));
      return true;
    } catch {
      // Storage is blocked or full, so a reload couldn't be remembered.
      return false;
    }
  }

  let lostAt = Number.NEGATIVE_INFINITY;
  let reloadingAt = Number.NEGATIVE_INFINITY;
  return {
    chunkFailed() {
      lostAt = now();
      // Still unloading: the other failures of this page need no message.
      if (lostAt - reloadingAt < FOLLOW_ON_MS) return;
      if (claimReload()) {
        reloadingAt = lostAt;
        reload();
      } else {
        show(CHUNK_MESSAGE);
      }
    },
    unexpected(error: unknown) {
      // A failed import rejects and breaks its caller; that's the same failure.
      if (now() - lostAt < FOLLOW_ON_MS) return;
      // Leaving a page or superseding a request aborts it on purpose.
      if ((error as { name?: unknown } | null | undefined)?.name === "AbortError") return;
      const key = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      if (seen.has(key)) return;
      seen.add(key);
      show(UNEXPECTED_MESSAGE);
    },
  };
}
