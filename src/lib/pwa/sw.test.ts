import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// public/sw.js is served as written, so it's run here against a fake worker
// scope rather than imported (#1141).
const SOURCE = readFileSync(new URL("../../../public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://app.test";

type FakeRequest = { url: string; method: string; mode: string };

function worker(network: (url: string) => Response | Error) {
  const store = new Map<string, Response>([[`${ORIGIN}/`, new Response("app shell")]]);
  const names = new Set(["movie-planner-web-v1"]);
  const opened: string[] = [];
  const key = (request: FakeRequest | string) =>
    typeof request === "string" ? new URL(request, ORIGIN).href : request.url;
  const caches = {
    open: async (name: string) => {
      opened.push(name);
      names.add(name);
      return {
        put: async (request: FakeRequest, response: Response) => {
          store.set(key(request), response);
        },
      };
    },
    keys: async () => [...names],
    delete: async (name: string) => names.delete(name),
    match: async (request: FakeRequest | string) => store.get(key(request))?.clone(),
  };

  type Handler = (event: unknown) => void;
  const handlers = new Map<string, Handler>();
  const self = {
    location: { origin: ORIGIN },
    clients: { claim: async () => {} },
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
  };
  const fetch = async (request: FakeRequest) => {
    const answer = network(request.url);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  new Function("self", "caches", "fetch", SOURCE)(self, caches, fetch);

  return {
    names,
    opened,
    async activate() {
      let done: Promise<unknown> | undefined;
      handlers.get("activate")?.({
        waitUntil: (work: Promise<unknown>) => {
          done = work;
        },
      });
      await done;
    },
    async get(path: string, mode = "no-cors", method = "GET") {
      let answer: Promise<Response | undefined> | undefined;
      handlers.get("fetch")?.({
        request: { url: new URL(path, ORIGIN).href, method, mode },
        respondWith: (response: Promise<Response | undefined>) => {
          answer = response;
        },
      });
      const response = await answer;
      // The cache write is not awaited by the response; let it finish.
      await new Promise((resolve) => setTimeout(resolve));
      return response;
    },
    cached: (path: string) => store.has(`${ORIGIN}${path}`),
  };
}

const offline = () => new TypeError("Failed to fetch");

describe("service worker fetch", () => {
  test.each([404, 500])("passes a %i on and doesn't cache it", async (status) => {
    const sw = worker(() => new Response("broken", { status }));

    const response = await sw.get("/missing");

    expect(response?.status).toBe(status);
    expect(sw.cached("/missing")).toBe(false);
  });

  // A page load doesn't follow redirects itself, and Cloudflare redirects
  // /about to /about/. Without the redirect cached, that link fails offline.
  test("offline, replays the redirect a navigation was given", async () => {
    const redirect = { ok: false, type: "opaqueredirect", clone: () => redirect };
    const answers = [redirect as unknown as Response, offline()];
    const sw = worker(() => answers.shift() ?? offline());

    await sw.get("/about", "navigate");
    const response = await sw.get("/about", "navigate");

    expect(response?.type).toBe("opaqueredirect");
  });

  test.each([
    ["another origin", "https://caldav.test/calendar/", "GET"],
    ["a POST", "/anything", "POST"],
  ])("leaves %s alone", async (_, url, method) => {
    const sw = worker(() => new Response("private"));

    const response = await sw.get(url, "no-cors", method);

    expect(response).toBeUndefined();
    expect(sw.opened).toEqual([]);
  });

  test("offline, serves the last good answer rather than a later error", async () => {
    const answers = [new Response("good"), new Response("bad", { status: 500 }), offline()];
    const sw = worker(() => answers.shift() ?? offline());

    await sw.get("/page");
    await sw.get("/page");
    const response = await sw.get("/page");

    expect(await response?.text()).toBe("good");
  });

  test("offline, an uncached script fails rather than getting the home page", async () => {
    const sw = worker(offline);

    const response = await sw.get("/_astro/chunk.js");

    expect(response?.type).toBe("error");
  });

  test("offline, a navigation to an uncached page gets the app shell", async () => {
    const sw = worker(offline);

    const response = await sw.get("/calendar", "navigate");

    expect(await response?.text()).toBe("app shell");
  });
});

describe("service worker cache name", () => {
  // src/lib/cache/purge.ts clears caches by this prefix.
  test("keeps the prefix purging looks for, and activating drops v1", async () => {
    const sw = worker(() => new Response("page"));

    await sw.get("/page");
    await sw.activate();

    expect(sw.opened[0]).toStartWith("movie-planner-web-");
    expect([...sw.names]).toEqual([sw.opened[0]]);
    expect(sw.names.has("movie-planner-web-v1")).toBe(false);
  });
});
