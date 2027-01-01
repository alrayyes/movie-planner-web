import { listViewings, syncChanges } from "./client";
import { type FetchedViewings, readIncrementally } from "./incremental-read";
import { importCheckRange } from "./range";
import type { CaldavConfig, LoggedViewing } from "./types";
import {
  accountKeyFor,
  getViewingsCacheStore,
  type ViewingsCacheStore,
  writeEpochFor,
} from "./viewings-cache";

// #715: stale-while-revalidate for the whole-history viewings list that most
// pages need. With a cached copy, a caller gets it straight away and the
// network request runs behind it; `onRefresh` fires only if that answer
// differs. With no cache, it waits for the network as before.
export interface ListAllOptions {
  signal?: AbortSignal;
  onRefresh?: (viewings: LoggedViewing[]) => void;
  onRefreshError?: (error: unknown) => void;
}

export interface ViewingsSourceDeps {
  // `copy` is what this browser holds, for a read that only fetches changes.
  fetchAll: (
    config: CaldavConfig,
    copy: () => Promise<FetchedViewings | null>,
  ) => Promise<FetchedViewings>;
  store: ViewingsCacheStore;
  accountKey: (config: CaldavConfig) => Promise<string>;
  writeEpoch: (account: string) => number;
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

// The shared request ignores any one caller's signal, so one page's abort
// can't cancel what another page is waiting on. This only stops *this*
// caller waiting.
function withSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    // Nobody is left to hear how the request ends, but its failure still has
    // to be handled.
    void Promise.allSettled([promise]);
    return Promise.reject(abortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: an abort signal fires once, and the listener is removed when the promise settles, so `once` changes nothing observable.
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function sameViewings(a: LoggedViewing[], b: LoggedViewing[]): boolean {
  if (a.length !== b.length) return false;
  const before = new Map(a.map((v) => [v.uid, JSON.stringify(v)]));
  return b.every((v) => before.get(v.uid) === JSON.stringify(v));
}

export function createViewingsSource(deps: ViewingsSourceDeps) {
  interface Flight {
    startedAt: number;
    // The account's write epoch when the request went out.
    epoch: number;
    settled: boolean;
    // Whether it ignores the cached copy.
    full: boolean;
    request: Promise<LoggedViewing[]>;
  }
  // The newest request per account. A call only joins a request that started
  // after the call did: one that started earlier may have been sent before a
  // change landed on the server, and handing its answer to a call made after
  // that change would show the change as not having happened (#206's race).
  const flights = new Map<string, Flight>();
  let clock = 0;

  async function accountOf(config: CaldavConfig): Promise<string | null> {
    try {
      return await deps.accountKey(config);
    } catch {
      // No crypto.subtle (an insecure context): no cache, plain fetching.
      return null;
    }
  }

  function keyOf(config: CaldavConfig, account: string | null): string {
    return account ?? `${config.baseUrl}\n${config.username}`;
  }

  async function cachedCopy(account: string | null) {
    if (!account) return null;
    try {
      return await deps.store.load(account);
    } catch {
      // Unreadable cache: treat it as empty.
      return null;
    }
  }

  function fetchShared(
    config: CaldavConfig,
    account: string | null,
    calledAt: number,
    full = false,
  ): Flight {
    const key = keyOf(config, account);
    const existing = flights.get(key);
    const joinable = existing && !existing.settled && (existing.full || !full);
    // Stryker disable next-line EqualityOperator: startedAt and calledAt come from the same counter, so they are never equal.
    if (joinable && existing.startedAt > calledAt) return existing;

    const flight = {
      startedAt: ++clock,
      epoch: account ? deps.writeEpoch(account) : 0,
      settled: false,
      full,
    } as Flight;
    flight.request = deps
      .fetchAll(config, async () => (full ? null : cachedCopy(account)))
      .then(async ({ viewings, sync, basedOn }) => {
        // An answer a newer request or a local write has overtaken may be
        // older than what's known now, so it doesn't update the cache.
        if (account && flights.get(key) === flight && deps.writeEpoch(account) === flight.epoch) {
          try {
            await deps.store.replaceAll(account, viewings, sync, basedOn);
          } catch {
            // A cache that can't be written still leaves the page working.
          }
        }
        return viewings;
      })
      .finally(() => {
        flight.settled = true;
      });
    flights.set(key, flight);
    return flight;
  }

  // What a page waiting on a load or a refresh hears: the outcome of the latest request,
  // success or failure, even when that isn't the one it started with.
  function latestOutcome(
    key: string,
    flight: Flight,
  ): Promise<{ viewings: LoggedViewing[]; epoch: number }> {
    const newer = () => {
      const latest = flights.get(key) as Flight;
      return latest === flight ? null : latestOutcome(key, latest);
    };
    return flight.request.then(
      (viewings) => newer() ?? { viewings, epoch: flight.epoch },
      (error) => {
        const next = newer();
        if (next) return next;
        throw error;
      },
    );
  }

  return {
    async listAll(config: CaldavConfig, options: ListAllOptions = {}): Promise<LoggedViewing[]> {
      const calledAt = ++clock;
      const account = await accountOf(config);
      const cached = await cachedCopy(account);

      const key = keyOf(config, account);
      const latest = latestOutcome(key, fetchShared(config, account, calledAt));
      if (!cached) {
        return withSignal(
          latest.then(({ viewings }) => viewings),
          options.signal,
        );
      }

      const stale = cached.viewings;
      latest.then(
        ({ viewings, epoch }) => {
          // A local write since the request went out makes the answer stale.
          if (options.signal?.aborted || deps.writeEpoch(key) !== epoch) return;
          if (!sameViewings(stale, viewings)) options.onRefresh?.(viewings);
        },
        (error) => {
          if (options.signal?.aborted) return;
          options.onRefreshError?.(error);
        },
      );
      return stale;
    },

    // Always the network, and never built on the cached copy, for what must
    // not carry its mistakes: export, the import duplicate check and search.
    // Still saves the result.
    async fetchFresh(
      config: CaldavConfig,
      options: { signal?: AbortSignal } = {},
    ): Promise<LoggedViewing[]> {
      const calledAt = ++clock;
      const account = await accountOf(config);
      return withSignal(fetchShared(config, account, calledAt, true).request, options.signal);
    },

    // The server's current state by way of its changes, for the activity log,
    // which syncs on every load. Joins a request another page started just
    // before or after it.
    async fetchSynced(
      config: CaldavConfig,
      options: { signal?: AbortSignal } = {},
    ): Promise<LoggedViewing[]> {
      const calledAt = ++clock;
      const account = await accountOf(config);
      return withSignal(fetchShared(config, account, calledAt).request, options.signal);
    },
  };
}

const source = createViewingsSource({
  fetchAll: async (config, copy) =>
    readIncrementally(await copy(), {
      changesSince: (token) => syncChanges(config, token),
      readAll: () => listViewings(config, importCheckRange()),
    }),
  store: {
    load: (account) => getViewingsCacheStore().load(account),
    replaceAll: (account, viewings, sync, basedOn) =>
      getViewingsCacheStore().replaceAll(account, viewings, sync, basedOn),
    forgetSync: (account) => getViewingsCacheStore().forgetSync(account),
    upsert: (account, viewing) => getViewingsCacheStore().upsert(account, viewing),
    remove: (account, uid) => getViewingsCacheStore().remove(account, uid),
    retainOnly: (account) => getViewingsCacheStore().retainOnly(account),
  },
  accountKey: accountKeyFor,
  writeEpoch: writeEpochFor,
});

export const listAllViewings = source.listAll;
export const fetchFreshViewings = source.fetchFresh;
export const fetchSyncedViewings = source.fetchSynced;
