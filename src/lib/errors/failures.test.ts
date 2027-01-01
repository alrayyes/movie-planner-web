import { describe, expect, test } from "bun:test";
import { CHUNK_MESSAGE, createFailureHandler, UNEXPECTED_MESSAGE } from "./failures";

function setup(storage: Storage | null = memoryStorage()) {
  const calls = { reloads: 0, shown: [] as string[] };
  let time = 1_000_000;
  const load = () =>
    createFailureHandler({
      storage,
      reload: () => calls.reloads++,
      show: (message) => calls.shown.push(message),
      now: () => time,
    });
  return { calls, load, advance: (ms: number) => (time += ms) };
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  } as Storage;
}

describe("a chunk that fails to load", () => {
  test("reloads the page once, however many chunks fail", () => {
    const storage = memoryStorage();
    const { calls, load } = setup(storage);
    const handler = load();
    handler.chunkFailed();
    handler.chunkFailed();
    expect(calls).toEqual({ reloads: 1, shown: [] });
    expect(storage.getItem("movie-planner-web-chunk-reload")).toBe("1000000");
  });

  test("shows a message instead of looping when the reload didn't help", () => {
    const { calls, load, advance } = setup();
    load().chunkFailed();
    advance(5_000);
    const reloaded = load();
    reloaded.chunkFailed();
    expect(calls).toEqual({ reloads: 1, shown: [CHUNK_MESSAGE] });
  });

  test("reloads again for a later deploy", () => {
    const { calls, load, advance } = setup();
    load().chunkFailed();
    advance(60_000);
    load().chunkFailed();
    expect(calls.reloads).toBe(2);
  });

  test("never reloads when it can't remember that it did", () => {
    const blocked = {
      getItem: () => null,
      setItem: () => {
        throw new Error("blocked");
      },
    } as unknown as Storage;
    for (const storage of [blocked, null]) {
      const { calls, load } = setup(storage);
      load().chunkFailed();
      expect(calls).toEqual({ reloads: 0, shown: [CHUNK_MESSAGE] });
    }
  });
});

describe("after a chunk failed", () => {
  function reloaded() {
    const context = setup();
    context.load().chunkFailed();
    context.advance(10_000);
    const handler = context.load();
    handler.chunkFailed();
    return { ...context, handler };
  }

  test("the errors it causes don't replace its message", () => {
    const { calls, handler, advance } = reloaded();
    advance(4_999);
    handler.unexpected(new TypeError("Failed to fetch dynamically imported module"));
    expect(calls.shown).toEqual([CHUNK_MESSAGE]);
  });

  test("a later, unrelated error is still shown", () => {
    const { calls, handler, advance } = reloaded();
    advance(5_000);
    handler.unexpected(new Error("boom"));
    expect(calls.shown).toEqual([CHUNK_MESSAGE, UNEXPECTED_MESSAGE]);
  });

  test("a later chunk failure says so again", () => {
    const { calls, handler, advance } = reloaded();
    advance(5_000);
    handler.chunkFailed();
    expect(calls.shown).toEqual([CHUNK_MESSAGE, CHUNK_MESSAGE]);
  });

  test("a reload that never happened is reported", () => {
    const { calls, load, advance } = setup();
    const handler = load();
    handler.chunkFailed();
    advance(5_000);
    handler.chunkFailed();
    expect(calls).toEqual({ reloads: 1, shown: [CHUNK_MESSAGE] });
  });
});

test("the messages say what happened", () => {
  expect(CHUNK_MESSAGE).toContain("couldn't load");
  expect(UNEXPECTED_MESSAGE).toContain("Something went wrong");
});

describe("an uncaught error", () => {
  test("shows a message with nothing from the error in it", () => {
    const { calls, load } = setup();
    load().unexpected(new Error("GET https://me:secret@caldav.example.com failed"));
    expect(calls.shown).toEqual([UNEXPECTED_MESSAGE]);
    expect(UNEXPECTED_MESSAGE).not.toContain("secret");
  });

  test("shows the same error once, and another one again", () => {
    const { calls, load } = setup();
    const handler = load();
    handler.unexpected(new Error("boom"));
    handler.unexpected(new Error("boom"));
    expect(calls.shown).toHaveLength(1);
    handler.unexpected(new TypeError("bang"));
    expect(calls.shown).toHaveLength(2);
  });

  test("stays quiet for a request the app cancelled itself", () => {
    const { calls, load } = setup();
    load().unexpected(new DOMException("aborted", "AbortError"));
    expect(calls.shown).toEqual([]);
  });

  test("handles a rejection that isn't an Error", () => {
    const { calls, load } = setup();
    const handler = load();
    handler.unexpected("nope");
    handler.unexpected(undefined);
    expect(calls.shown).toHaveLength(2);
  });
});
