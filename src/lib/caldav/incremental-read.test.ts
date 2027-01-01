import { describe, expect, test } from "bun:test";
import { readIncrementally } from "./incremental-read";
import type { SyncChanges } from "./sync-changes";
import type { LoggedViewing } from "./types";

const DUNE: LoggedViewing = {
  uid: "dune",
  title: "Dune",
  start: "2026-01-01T19:00:00.000Z",
  end: "2026-01-01T21:30:00.000Z",
  medium: "",
};
const ANORA: LoggedViewing = { ...DUNE, uid: "anora", title: "Anora" };
const COPY = { viewings: [DUNE], sync: { token: "t1", hrefs: { dune: "/c/dune.ics" } } };

// A server that answers each token from a table, and records what it was asked.
function server(answers: Record<string, SyncChanges>) {
  const asked: string[] = [];
  return {
    asked,
    deps: {
      changesSince: async (token: string) => {
        asked.push(token);
        return answers[token] ?? null;
      },
      readAll: async () => {
        asked.push("full");
        return [ANORA];
      },
    },
  };
}
const added: SyncChanges = {
  token: "t2",
  changed: [{ href: "/c/anora.ics", viewing: ANORA }],
  removed: [],
};

describe("readIncrementally", () => {
  test("asks only for what changed since the copy's token", async () => {
    const s = server({ t1: added });
    const result = await readIncrementally(COPY, s.deps);
    expect(s.asked).toEqual(["t1"]);
    expect(result.viewings).toEqual([DUNE, ANORA]);
    expect(result.sync?.token).toBe("t2");
  });

  test("asks for everything when there is no copy", async () => {
    const s = server({ "": added });
    const result = await readIncrementally(null, s.deps);
    expect(s.asked).toEqual([""]);
    expect(result.viewings).toEqual([ANORA]);
  });

  test("doesn't build on a copy that has no token", async () => {
    const s = server({ "": added });
    const result = await readIncrementally({ viewings: [DUNE] }, s.deps);
    expect(result.viewings).toEqual([ANORA]);
  });

  test("starts over, dropping the copy, when the token is refused", async () => {
    const s = server({ "": added });
    const result = await readIncrementally(COPY, s.deps);
    expect(s.asked).toEqual(["t1", ""]);
    expect(result.viewings).toEqual([ANORA]);
    expect(result.sync?.token).toBe("t2");
  });

  test("reads the whole calendar when the server can't sync", async () => {
    const s = server({});
    expect(await readIncrementally(COPY, s.deps)).toEqual({ viewings: [ANORA] });
    expect(s.asked).toEqual(["t1", "", "full"]);
  });

  test("asks an unsupporting server once before the full read", async () => {
    const s = server({});
    await readIncrementally(null, s.deps);
    expect(s.asked).toEqual(["", "full"]);
  });
});

test("says which token a change list was built on", async () => {
  const delta = { token: "t2", changed: [], removed: [] };
  const deps = { changesSince: async () => delta, readAll: async () => [] };
  const built = await readIncrementally({ viewings: [], sync: { token: "t1", hrefs: {} } }, deps);
  expect(built.basedOn).toBe("t1");
  expect((await readIncrementally(null, deps)).basedOn).toBeUndefined();
});
