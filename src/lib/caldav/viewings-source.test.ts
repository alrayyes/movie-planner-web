import { describe, expect, test } from "bun:test";
import type { CaldavConfig, LoggedViewing } from "./types";
import type { CachedViewings, ViewingsCacheStore } from "./viewings-cache";
import { createViewingsSource } from "./viewings-source";

const CONFIG: CaldavConfig = {
  baseUrl: "https://caldav.example.com/calendars/me/movies/",
  username: "me",
  password: "secret",
};

const DUNE: LoggedViewing = {
  uid: "dune",
  title: "Dune",
  start: "2026-01-01T19:00:00.000Z",
  end: "2026-01-01T21:30:00.000Z",
  medium: "cinema",
};
const ANORA: LoggedViewing = { ...DUNE, uid: "anora", title: "Anora" };

// No fake-indexeddb in this project (the real IndexedDB stores are covered by
// Playwright), so this fake exercises the source's own contract with the store.
function fakeStore(initial: LoggedViewing[] | null) {
  let state: CachedViewings | null = initial ? { viewings: initial, fetchedAt: 1 } : null;
  const store = {
    saved: [] as LoggedViewing[][],
    failLoad: false,
    async load(): Promise<CachedViewings | null> {
      if (store.failLoad) throw new Error("idb unavailable");
      return state;
    },
    async replaceAll(_account: string, viewings: LoggedViewing[]) {
      store.saved.push(viewings);
      state = { viewings, fetchedAt: 2 };
    },
  };
  return store;
}

// A fetch the test resolves by hand, so "cached data came back first" is a
// fact about ordering, not about timing.
function deferredFetch() {
  let calls = 0;
  let resolve!: (v: LoggedViewing[]) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<LoggedViewing[]>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    get calls() {
      return calls;
    },
    fetchAll: () => {
      calls += 1;
      return promise;
    },
    resolve,
    reject,
  };
}

function source(
  store: ReturnType<typeof fakeStore>,
  fetchAll: () => Promise<LoggedViewing[]>,
  epoch: { value: number } = { value: 0 },
) {
  return createViewingsSource({
    fetchAll: async () => ({ viewings: await fetchAll() }),
    store: store as unknown as ViewingsCacheStore,
    accountKey: async () => "account-1",
    writeEpoch: () => epoch.value,
  });
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the copy a read builds on", () => {
  test("hands the read what is cached, and saves where it got to", async () => {
    const store = fakeStore([DUNE]);
    const seen: unknown[] = [];
    const saved: unknown[] = [];
    store.replaceAll = async (_account, viewings, sync?: unknown) => {
      saved.push({ viewings, sync });
    };
    const s = createViewingsSource({
      fetchAll: async (_config, copy) => {
        seen.push((await copy())?.viewings);
        return { viewings: [ANORA], sync: { token: "t2", hrefs: {} } };
      },
      store: store as unknown as ViewingsCacheStore,
      accountKey: async () => "account-1",
      writeEpoch: () => 0,
    });

    await s.fetchSynced(CONFIG);

    expect(seen).toEqual([[DUNE]]);
    expect(saved).toEqual([{ viewings: [ANORA], sync: { token: "t2", hrefs: {} } }]);
  });
});

describe("a read of the server itself", () => {
  function recording() {
    const store = fakeStore([DUNE]);
    const builtOn: unknown[] = [];
    const s = createViewingsSource({
      fetchAll: async (_config, copy) => {
        builtOn.push((await copy())?.viewings ?? null);
        return { viewings: [ANORA] };
      },
      store: store as unknown as ViewingsCacheStore,
      accountKey: async () => "account-1",
      writeEpoch: () => 0,
    });
    return { s, builtOn };
  }

  test("a fresh fetch ignores the copy, and a synced one builds on it", async () => {
    const { s, builtOn } = recording();
    await s.fetchFresh(CONFIG);
    await s.fetchSynced(CONFIG);
    expect(builtOn).toEqual([null, [ANORA]]);
  });

  test("never joins a request that builds on the copy", async () => {
    const { s, builtOn } = recording();
    await Promise.all([s.fetchSynced(CONFIG), s.fetchFresh(CONFIG)]);
    expect(builtOn).toHaveLength(2);
    expect(builtOn).toContain(null);
  });

  test("can be joined by a call that would take either", async () => {
    const { s, builtOn } = recording();
    await Promise.all([s.fetchFresh(CONFIG), s.fetchSynced(CONFIG)]);
    expect(builtOn).toEqual([null]);
  });
});

describe("listAllViewings", () => {
  test("with nothing cached, waits for the network, saves it and returns it", async () => {
    const store = fakeStore(null);
    const net = deferredFetch();
    const refreshed: LoggedViewing[][] = [];

    const pending = source(store, net.fetchAll).listAll(CONFIG, {
      onRefresh: (v) => refreshed.push(v),
    });
    net.resolve([DUNE]);

    expect(await pending).toEqual([DUNE]);
    expect(store.saved).toEqual([[DUNE]]);
    expect(refreshed).toEqual([]);
  });

  test("with a cache, returns it without waiting for the network", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch(); // never resolves in this test

    const result = await source(store, net.fetchAll).listAll(CONFIG);

    expect(result).toEqual([DUNE]);
    expect(net.calls).toBe(1); // the background refresh started
  });

  test("tells the caller when the refresh differs, and saves it", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();
    const refreshed: LoggedViewing[][] = [];

    await source(store, net.fetchAll).listAll(CONFIG, { onRefresh: (v) => refreshed.push(v) });
    net.resolve([DUNE, ANORA]);
    await tick();

    expect(refreshed).toEqual([[DUNE, ANORA]]);
    expect(store.saved).toEqual([[DUNE, ANORA]]);
  });

  test("stays quiet when the refresh matches what was cached", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();
    const refreshed: LoggedViewing[][] = [];

    await source(store, net.fetchAll).listAll(CONFIG, { onRefresh: (v) => refreshed.push(v) });
    net.resolve([{ ...DUNE }]);
    await tick();

    expect(refreshed).toEqual([]);
  });

  test("notices a changed field, not just a changed set of uids", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();
    const refreshed: LoggedViewing[][] = [];

    await source(store, net.fetchAll).listAll(CONFIG, { onRefresh: (v) => refreshed.push(v) });
    net.resolve([{ ...DUNE, venue: "Grand Vista" }]);
    await tick();

    expect(refreshed).toHaveLength(1);
  });

  test("a failed refresh keeps the cache and is reported, not thrown", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();
    const errors: unknown[] = [];

    const result = await source(store, net.fetchAll).listAll(CONFIG, {
      onRefreshError: (e) => errors.push(e),
    });
    net.reject(new Error("401"));
    await tick();

    expect(result).toEqual([DUNE]);
    expect(errors).toHaveLength(1);
    expect(store.saved).toEqual([]);
  });

  test("a failed cold fetch rejects, as listViewings did", async () => {
    const store = fakeStore(null);
    const net = deferredFetch();

    const pending = source(store, net.fetchAll).listAll(CONFIG);
    net.reject(new Error("boom"));

    await expect(pending).rejects.toThrow("boom");
  });

  test("callers asking at the same time share one network request", async () => {
    const store = fakeStore(null);
    const net = deferredFetch();
    const s = source(store, net.fetchAll);

    const a = s.listAll(CONFIG);
    const b = s.listAll(CONFIG);
    const c = s.fetchFresh(CONFIG);
    net.resolve([DUNE]);

    expect(await Promise.all([a, b, c])).toEqual([[DUNE], [DUNE], [DUNE]]);
    expect(net.calls).toBe(1);
  });

  test("a newer call doesn't join a request that started before it, and the older answer can't clobber it", async () => {
    const store = fakeStore([DUNE, ANORA]);
    const resolvers: ((v: LoggedViewing[]) => void)[] = [];
    const fetchAll = () => new Promise<LoggedViewing[]>((resolve) => resolvers.push(resolve));
    const s = source(store, fetchAll);
    const first: LoggedViewing[][] = [];
    const second: LoggedViewing[][] = [];

    await s.listAll(CONFIG, { onRefresh: (v) => first.push(v) });
    await tick();
    await s.listAll(CONFIG, { onRefresh: (v) => second.push(v) });
    await tick();
    expect(resolvers).toHaveLength(2); // the second call started its own request

    resolvers[1]?.([DUNE]); // the newer one answers first: ANORA was removed
    await tick();
    resolvers[0]?.([DUNE, ANORA]); // the older answer, from before the removal
    await tick();

    expect(second).toEqual([[DUNE]]);
    expect(first).toEqual([[DUNE]]); // the superseded caller gets the newer answer
    expect(store.saved).toEqual([[DUNE]]); // the stale list never reached the cache
  });

  test("a superseded refresh waits for the newer one, not its own older answer", async () => {
    const store = fakeStore([DUNE]);
    const resolvers: ((v: LoggedViewing[]) => void)[] = [];
    const s = source(store, () => new Promise((resolve) => resolvers.push(resolve)));
    const first: LoggedViewing[][] = [];

    await s.listAll(CONFIG, { onRefresh: (v) => first.push(v) });
    await tick();
    await s.listAll(CONFIG);
    await tick();
    resolvers[0]?.([DUNE]);
    await tick();
    expect(first).toEqual([]);
    resolvers[1]?.([DUNE, ANORA]);
    await tick();

    expect(first).toEqual([[DUNE, ANORA]]);
  });

  test("a superseded refresh reports the newer request's failure", async () => {
    const store = fakeStore([DUNE]);
    const requests: ReturnType<typeof deferredFetch>[] = [];
    const s = source(store, () => {
      const net = deferredFetch();
      requests.push(net);
      return net.fetchAll();
    });
    const errors: unknown[] = [];

    await s.listAll(CONFIG, { onRefreshError: (e) => errors.push(e) });
    await tick();
    await s.listAll(CONFIG);
    await tick();
    requests[0]?.resolve([DUNE]);
    requests[1]?.reject(new Error("boom"));
    await tick();

    expect(errors).toHaveLength(1);
  });

  test("stays silent once the caller's signal has aborted", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();
    const refreshed: LoggedViewing[][] = [];
    const controller = new AbortController();

    await source(store, net.fetchAll).listAll(CONFIG, {
      signal: controller.signal,
      onRefresh: (v) => refreshed.push(v),
    });
    controller.abort();
    net.resolve([DUNE, ANORA]);
    await tick();

    expect(refreshed).toEqual([]);
  });

  test("an aborted cold load rejects with AbortError", async () => {
    const store = fakeStore(null);
    const net = deferredFetch();
    const controller = new AbortController();

    const pending = source(store, net.fetchAll).listAll(CONFIG, { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  test("drops a refresh that raced a local write, so it can't bring back a stale row", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();
    const epoch = { value: 0 };
    const refreshed: LoggedViewing[][] = [];

    await source(store, net.fetchAll, epoch).listAll(CONFIG, {
      onRefresh: (v) => refreshed.push(v),
    });
    epoch.value += 1; // a create/edit/delete landed while the REPORT was out
    net.resolve([DUNE]);
    await tick();

    expect(refreshed).toEqual([]);
    expect(store.saved).toEqual([]);
  });

  test("falls back to the network when the cache can't be read", async () => {
    const store = fakeStore([DUNE]);
    store.failLoad = true;
    const net = deferredFetch();

    const pending = source(store, net.fetchAll).listAll(CONFIG);
    net.resolve([ANORA]);

    expect(await pending).toEqual([ANORA]);
  });
});

// Three overlapping background refreshes at most, each answered by hand.
describe("a refresh overtaken by newer requests", () => {
  async function overlapping(count: number) {
    const requests: ReturnType<typeof deferredFetch>[] = [];
    const epoch = { value: 0 };
    const s = source(
      fakeStore([DUNE]),
      () => {
        const net = deferredFetch();
        requests.push(net);
        return net.fetchAll();
      },
      epoch,
    );
    const refreshed: LoggedViewing[][] = [];
    const errors: unknown[] = [];
    await s.listAll(CONFIG, {
      onRefresh: (v) => refreshed.push(v),
      onRefreshError: (e) => errors.push(e),
    });
    await tick();
    for (let i = 1; i < count; i += 1) {
      await s.listAll(CONFIG);
      await tick();
    }
    return { s, requests, epoch, refreshed, errors };
  }

  test("takes the newer answer even when its own request fails", async () => {
    const { requests, refreshed, errors } = await overlapping(2);

    requests[0]?.reject(new Error("old"));
    await tick();
    requests[1]?.resolve([DUNE, ANORA]);
    await tick();

    expect(refreshed).toEqual([[DUNE, ANORA]]);
    expect(errors).toEqual([]);
  });

  test("skips a failed request in the middle", async () => {
    const { requests, refreshed, errors } = await overlapping(3);

    requests[1]?.reject(new Error("middle"));
    requests[0]?.resolve([DUNE]);
    await tick();
    requests[2]?.resolve([DUNE, ANORA]);
    await tick();

    expect(refreshed).toEqual([[DUNE, ANORA]]);
    expect(errors).toEqual([]);
  });

  test("drops the newer answer if a local write landed after it", async () => {
    const { requests, epoch, refreshed } = await overlapping(2);

    requests[1]?.resolve([DUNE, ANORA]);
    await tick();
    epoch.value += 1;
    requests[0]?.resolve([DUNE]);
    await tick();

    expect(refreshed).toEqual([]);
  });

  test("takes the latest answer, not the first one that replaced its own", async () => {
    const { s, requests, refreshed } = await overlapping(2);

    requests[1]?.resolve([DUNE, ANORA]);
    await tick();
    await s.listAll(CONFIG);
    await tick();
    requests[2]?.resolve([ANORA]);
    await tick();
    requests[0]?.resolve([DUNE]);
    await tick();

    expect(refreshed).toEqual([[ANORA]]);
  });
});

// Spies on the signal's listener removal, to see that a settled wait detaches.
function trackRemovals(signal: AbortSignal): string[] {
  const removed: string[] = [];
  const remove = signal.removeEventListener.bind(signal);
  signal.removeEventListener = ((type: string, ...rest: unknown[]) => {
    removed.push(type);
    return (remove as (...args: unknown[]) => void)(type, ...rest);
  }) as typeof signal.removeEventListener;
  return removed;
}

// A fetch where each call gets its own request, resolved by hand.
function queuedFetch() {
  const requests: ReturnType<typeof deferredFetch>[] = [];
  return {
    requests,
    fetchAll: () => {
      const next = deferredFetch();
      requests.push(next);
      return next.fetchAll();
    },
  };
}

describe("a cold load overtaken by a newer request", () => {
  test("gets the newer answer, not its own older one", async () => {
    const net = queuedFetch();
    const api = source(fakeStore(null), net.fetchAll);

    const first = api.listAll(CONFIG);
    await tick();
    const second = api.listAll(CONFIG);
    await tick();
    net.requests[0]?.resolve([DUNE]);
    await tick();
    net.requests[1]?.resolve([DUNE, ANORA]);

    expect(await first).toEqual([DUNE, ANORA]);
    expect(await second).toEqual([DUNE, ANORA]);
  });

  test("hears the newer request's failure rather than keeping its own answer", async () => {
    const net = queuedFetch();
    const api = source(fakeStore(null), net.fetchAll);

    const first = api.listAll(CONFIG).catch((error: Error) => error.message);
    await tick();
    const second = api.listAll(CONFIG).catch((error: Error) => error.message);
    await tick();
    net.requests[0]?.resolve([DUNE]);
    net.requests[1]?.reject(new Error("offline"));

    expect(await first).toBe("offline");
    expect(await second).toBe("offline");
  });
});

describe("listAllViewings: edges", () => {
  test("an abort while a cold load is waiting rejects with an AbortError named Aborted", async () => {
    const store = fakeStore(null);
    const net = deferredFetch();
    const controller = new AbortController();

    const pending = source(store, net.fetchAll).listAll(CONFIG, { signal: controller.signal });
    await tick(); // the load is now waiting on the network
    controller.abort();

    const error = await pending.catch((e) => e);
    expect(error).toBeInstanceOf(DOMException);
    expect(error.name).toBe("AbortError");
    expect(error.message).toBe("Aborted");
  });

  test("an already-aborted signal rejects with an AbortError named Aborted", async () => {
    const store = fakeStore(null);
    const net = deferredFetch();
    const controller = new AbortController();
    controller.abort();

    const error = await source(store, net.fetchAll)
      .listAll(CONFIG, { signal: controller.signal })
      .catch((e) => e);
    expect(error.message).toBe("Aborted");
  });

  test("a request failing after an already-aborted call goes unnoticed, not unhandled", async () => {
    const net = deferredFetch();
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", record);
    const controller = new AbortController();
    controller.abort();

    const pending = source(fakeStore(null), net.fetchAll).listAll(CONFIG, {
      signal: controller.signal,
    });
    await expect(pending).rejects.toThrow("Aborted");
    net.reject(new Error("offline"));
    await tick();
    process.off("unhandledRejection", record);

    expect(unhandled).toEqual([]);
  });

  test("a cold load with a live signal resolves and detaches its abort listener", async () => {
    const store = fakeStore(null);
    const net = deferredFetch();
    const controller = new AbortController();
    const removed = trackRemovals(controller.signal);

    const pending = source(store, net.fetchAll).listAll(CONFIG, { signal: controller.signal });
    await tick();
    net.resolve([DUNE]);

    expect(await pending).toEqual([DUNE]);
    expect(removed).toEqual(["abort"]);
  });

  test("a failed cold load with a live signal rejects and detaches its abort listener", async () => {
    const store = fakeStore(null);
    const net = deferredFetch();
    const controller = new AbortController();
    const removed = trackRemovals(controller.signal);

    const pending = source(store, net.fetchAll).listAll(CONFIG, { signal: controller.signal });
    await tick();
    net.reject(new Error("boom"));

    await expect(pending).rejects.toThrow("boom");
    expect(removed).toEqual(["abort"]);
  });

  test("notices when only some of several viewings changed", async () => {
    const store = fakeStore([DUNE, ANORA]);
    const net = deferredFetch();
    const refreshed: LoggedViewing[][] = [];

    await source(store, net.fetchAll).listAll(CONFIG, { onRefresh: (v) => refreshed.push(v) });
    net.resolve([DUNE, { ...ANORA, venue: "Grand Vista" }]);
    await tick();

    expect(refreshed).toHaveLength(1);
  });

  test("drops a refresh that raced a local write even when it differs", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();
    const epoch = { value: 0 };
    const refreshed: LoggedViewing[][] = [];

    await source(store, net.fetchAll, epoch).listAll(CONFIG, {
      onRefresh: (v) => refreshed.push(v),
    });
    epoch.value += 1;
    net.resolve([DUNE, ANORA]);
    await tick();

    expect(refreshed).toEqual([]);
    expect(store.saved).toEqual([]);
  });

  test("doesn't report a failed refresh once the caller's signal has aborted", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();
    const errors: unknown[] = [];
    const controller = new AbortController();

    await source(store, net.fetchAll).listAll(CONFIG, {
      signal: controller.signal,
      onRefreshError: (e) => errors.push(e),
    });
    controller.abort();
    net.reject(new Error("401"));
    await tick();

    expect(errors).toEqual([]);
  });
});

// Without crypto.subtle there's no account key, and requests are keyed by the
// server and user instead.
describe("without an account key", () => {
  function keyless(fetchAll: () => Promise<LoggedViewing[]>) {
    return createViewingsSource({
      fetchAll: async () => ({ viewings: await fetchAll() }),
      store: fakeStore(null) as unknown as ViewingsCacheStore,
      accountKey: async () => {
        throw new Error("no crypto.subtle");
      },
      writeEpoch: () => 0,
    });
  }

  test("callers for the same server and user share one request, and get the answer", async () => {
    let calls = 0;
    const s = keyless(async () => {
      calls += 1;
      return [DUNE];
    });

    const results = await Promise.all([s.listAll(CONFIG), s.fetchFresh(CONFIG)]);

    expect(results).toEqual([[DUNE], [DUNE]]);
    expect(calls).toBe(1);
  });

  test("callers for another user or server don't share a request", async () => {
    let calls = 0;
    const s = keyless(async () => {
      calls += 1;
      return [DUNE];
    });

    await Promise.all([
      s.fetchFresh(CONFIG),
      s.fetchFresh({ ...CONFIG, username: "someone-else" }),
      s.fetchFresh({ ...CONFIG, baseUrl: "https://other.example.com/" }),
    ]);

    expect(calls).toBe(3);
  });
});

describe("request bookkeeping", () => {
  // The "slow" user is held at the account lookup, so the test decides when
  // that call reaches the point of choosing a request to join.
  function gated() {
    const requests: ((v: LoggedViewing[]) => void)[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slow = { ...CONFIG, username: "slow" };
    const s = createViewingsSource({
      fetchAll: async () => ({
        viewings: await new Promise<LoggedViewing[]>((resolve) => requests.push(resolve)),
      }),
      store: fakeStore(null) as unknown as ViewingsCacheStore,
      accountKey: async (config) => {
        if (config.username === "slow") await gate;
        return "account-1";
      },
      writeEpoch: () => 0,
    });
    return { s, requests, release, slow };
  }

  test("an older request finishing doesn't make a call miss the newer one", async () => {
    const { s, requests, release, slow } = gated();

    const q = s.fetchFresh(slow);
    const a = s.fetchFresh(CONFIG);
    await tick();
    const b = s.fetchFresh(CONFIG); // starts a second request while the first is out
    await tick();
    expect(requests).toHaveLength(2);

    requests[0]?.([DUNE]); // the older one finishes
    await a;
    release();
    await tick();
    expect(requests).toHaveLength(2); // q joined the newer request

    requests[1]?.([ANORA]);
    expect(await Promise.all([q, b])).toEqual([[ANORA], [ANORA]]);
  });

  test("a finished request is forgotten, so a late call starts its own", async () => {
    const { s, requests, release, slow } = gated();

    const q = s.fetchFresh(slow);
    const r = s.fetchFresh(CONFIG);
    await tick();
    requests[0]?.([DUNE]);
    await r;
    release();
    await tick();

    expect(requests).toHaveLength(2);
    requests[1]?.([ANORA]);
    expect(await q).toEqual([ANORA]);
  });
});

describe("fetchFreshViewings", () => {
  test("always goes to the network, even with a cache, and saves the result", async () => {
    const store = fakeStore([DUNE]);
    const net = deferredFetch();

    const pending = source(store, net.fetchAll).fetchFresh(CONFIG);
    net.resolve([DUNE, ANORA]);

    expect(await pending).toEqual([DUNE, ANORA]);
    expect(store.saved).toEqual([[DUNE, ANORA]]);
  });
});
