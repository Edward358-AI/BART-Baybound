import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { describe, expect, it, vi } from "vitest";

import manifest from "../app/manifest";

const SW_SOURCE = fs.readFileSync(path.resolve(__dirname, "../../public/sw.js"), "utf8");

function createMockCacheStorage(initial: Record<string, Record<string, Response>> = {}) {
  const stores = new Map<string, Map<string, Response>>();
  for (const [name, entries] of Object.entries(initial)) {
    stores.set(name, new Map(Object.entries(entries)));
  }

  return {
    stores,
    async open(name: string) {
      let map = stores.get(name);
      if (!map) {
        map = new Map();
        stores.set(name, map);
      }
      return {
        async match(req: Request | string) {
          const key = typeof req === "string" ? req : req.url;
          const res = map!.get(key);
          return res ? res.clone() : undefined;
        },
        async put(req: Request | string, res: Response) {
          const key = typeof req === "string" ? req : req.url;
          map!.set(key, res);
        },
        async keys() {
          return [...map!.keys()];
        },
        async delete(req: Request | string) {
          const key = typeof req === "string" ? req : req.url;
          return map!.delete(key);
        },
      };
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name: string) {
      return stores.delete(name);
    },
  };
}

function makeFakePmtilesBytes(size = 256, version = 3): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(Math.max(127, size)));
  bytes.set([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73, version], 0);
  // Version/cluster/offset fields can stay 0; PMTiles.getHeader parses 127 bytes starting with "PMTiles"
  return bytes;
}

function loadServiceWorker({
  version = "abc123",
  dev = false,
  initialCaches = {},
  fetchImpl,
  clientsList = [],
}: {
  version?: string;
  dev?: boolean;
  initialCaches?: Record<string, Record<string, Response>>;
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  clientsList?: Array<{
    url: string;
    focus?: () => Promise<unknown>;
    navigate?: (url: string) => Promise<unknown>;
    postMessage?: (data: unknown) => void;
  }>;
}) {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const cacheStorage = createMockCacheStorage(initialCaches);
  const skipWaiting = vi.fn();
  const claim = vi.fn().mockResolvedValue(undefined);
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const matchAll = vi.fn().mockResolvedValue(clientsList);
  const openWindow = vi.fn().mockResolvedValue(undefined);
  const setAppBadge = vi.fn().mockResolvedValue(undefined);
  const clearAppBadge = vi.fn().mockResolvedValue(undefined);
  const broadcastMessages: Array<{ channel: string; data: unknown }> = [];

  class MockBroadcastChannel {
    constructor(public readonly name: string) {}
    postMessage(data: unknown) {
      broadcastMessages.push({ channel: this.name, data });
    }
    close() {}
  }

  const devParam = dev ? "&dev=1" : "";
  const selfObj = {
    location: {
      href: `https://tidebound.org/sw.js?v=${encodeURIComponent(version)}${devParam}`,
      origin: "https://tidebound.org",
    },
    skipWaiting,
    navigator: { setAppBadge, clearAppBadge },
    registration: { showNotification },
    clients: { claim, matchAll, openWindow },
    addEventListener(type: string, cb: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    },
  };

  const sandbox = {
    self: selfObj,
    caches: cacheStorage,
    fetch: fetchImpl,
    URL,
    Response,
    Headers,
    Blob,
    Uint8Array,
    BroadcastChannel: MockBroadcastChannel,
    AbortController,
    setTimeout,
    clearTimeout,
  };

  vm.runInNewContext(SW_SOURCE, sandbox);

  async function dispatchLifecycle(type: "install" | "activate") {
    const promises: Promise<unknown>[] = [];
    for (const cb of listeners.get(type) ?? []) {
      cb({
        waitUntil(p: Promise<unknown>) {
          promises.push(p);
        },
      });
    }
    await Promise.all(promises);
  }

  async function dispatchFetch(request: {
    url: string;
    method?: string;
    mode?: string;
    headers?: Record<string, string>;
  }): Promise<{ handled: boolean; response?: Response }> {
    let responsePromise: Promise<Response> | null = null;
    const reqObj = {
      url: request.url,
      method: request.method ?? "GET",
      mode: request.mode ?? "cors",
      headers: new Headers(request.headers),
    };
    for (const cb of listeners.get("fetch") ?? []) {
      cb({
        request: reqObj,
        respondWith(p: Promise<Response>) {
          responsePromise = p;
        },
      });
    }
    if (!responsePromise) return { handled: false };
    return { handled: true, response: await responsePromise };
  }

  async function dispatchPush(data?: { json?: () => unknown; text?: () => string }) {
    const promises: Promise<unknown>[] = [];
    for (const cb of listeners.get("push") ?? []) {
      cb({
        data,
        waitUntil(p: Promise<unknown>) {
          promises.push(p);
        },
      });
    }
    await Promise.all(promises);
  }

  async function dispatchNotificationClick(notificationData?: Record<string, unknown>) {
    const close = vi.fn();
    const promises: Promise<unknown>[] = [];
    for (const cb of listeners.get("notificationclick") ?? []) {
      cb({
        notification: { close, data: notificationData },
        waitUntil(p: Promise<unknown>) {
          promises.push(p);
        },
      });
    }
    await Promise.all(promises);
    return { close };
  }

  async function dispatchBackgroundFetch(
    type:
      | "backgroundfetchsuccess"
      | "backgroundfetchfail"
      | "backgroundfetchabort"
      | "backgroundfetchclick",
    registration: {
      id?: string;
      failureReason?: string;
      matchAll?: () => Promise<Array<{ responseReady: Promise<Response> }>>;
    },
  ) {
    const updateUI = vi.fn().mockResolvedValue(undefined);
    const promises: Promise<unknown>[] = [];
    for (const cb of listeners.get(type) ?? []) {
      cb({
        registration,
        updateUI,
        waitUntil(p: Promise<unknown>) {
          promises.push(p);
        },
      });
    }
    await Promise.all(promises);
    return { updateUI };
  }

  async function dispatchMessage(data: unknown, sourcePostMessage?: (msg: unknown) => void) {
    const promises: Promise<unknown>[] = [];
    for (const cb of listeners.get("message") ?? []) {
      cb({
        data,
        source: sourcePostMessage ? { postMessage: sourcePostMessage } : undefined,
        waitUntil(p: Promise<unknown>) {
          promises.push(p);
        },
      });
    }
    await Promise.all(promises);
  }

  return {
    cacheStorage,
    skipWaiting,
    claim,
    showNotification,
    matchAll,
    openWindow,
    setAppBadge,
    clearAppBadge,
    broadcastMessages,
    dispatchLifecycle,
    dispatchFetch,
    dispatchPush,
    dispatchNotificationClick,
    dispatchBackgroundFetch,
    dispatchMessage,
  };
}

describe("manifest", () => {
  it("exposes standalone metadata and dark-ground icons for installable PWAs", () => {
    const m = manifest();
    expect(m.name).toBe("Tidebound");
    expect(m.short_name).toBe("Tidebound");
    expect(m.display).toBe("standalone");
    expect(m.background_color).toBe("#000000");
    expect(m.theme_color).toBe("#000000");
    expect(m.start_url).toBe("/");
    expect(m.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ src: "/icon.svg", type: "image/svg+xml" }),
        expect.objectContaining({ src: "/manifest-icon/192", sizes: "192x192", type: "image/png" }),
        expect.objectContaining({ src: "/manifest-icon/512", sizes: "512x512", type: "image/png" }),
      ]),
    );
    expect(m.shortcuts).toEqual([
      expect.objectContaining({ name: "Live map", url: "/map" }),
      expect.objectContaining({ name: "Train Sync", url: "/sync" }),
      expect.objectContaining({ name: "Departures", url: "/departures" }),
      expect.objectContaining({ name: "Plan trip", url: "/plan" }),
    ]);
  });
});

describe("service worker (public/sw.js)", () => {
  it("precaches main routes, map worker, and fonts on install while skipping failed fetches", async () => {
    const sw = loadServiceWorker({
      version: "build42",
      fetchImpl: async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/terms") return new Response("missing", { status: 404 });
        if (url === "/plan") {
          return new Response(
            '<html><head><link rel="stylesheet" href="/_next/static/chunks/styles.css"/><script src="/_next/static/chunks/plan-page.js"></script></head></html>',
            { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }
        return new Response(`ok:${url}`, { status: 200 });
      },
    });

    await sw.dispatchLifecycle("install");
    expect(sw.skipWaiting).toHaveBeenCalledTimes(1);

    const stored = sw.cacheStorage.stores.get("tidebound-build42")!;
    expect(stored.has("https://tidebound.org/")).toBe(true);
    expect(stored.has("https://tidebound.org/departures")).toBe(true);
    expect(stored.has("https://tidebound.org/map")).toBe(true);
    expect(stored.has("https://tidebound.org/map/maplibre-gl-worker.mjs")).toBe(true);
    expect(stored.has("https://tidebound.org/map/fonts/Manrope-Medium.ttf")).toBe(true);
    expect(stored.has("https://tidebound.org/_next/static/chunks/plan-page.js")).toBe(true);
    expect(stored.has("https://tidebound.org/_next/static/chunks/styles.css")).toBe(true);
    expect(stored.has("https://tidebound.org/terms")).toBe(false);
  });

  it("cleans up old tidebound caches on activate while leaving current and unrelated caches", async () => {
    const sw = loadServiceWorker({
      version: "newver",
      initialCaches: {
        "tidebound-oldver": {},
        "tidebound-newver": {},
        "other-app-cache": {},
      },
      fetchImpl: async () => new Response("ok", { status: 200 }),
    });

    await sw.dispatchLifecycle("activate");
    expect(sw.claim).toHaveBeenCalledTimes(1);
    expect(sw.cacheStorage.stores.has("tidebound-oldver")).toBe(false);
    expect(sw.cacheStorage.stores.has("tidebound-newver")).toBe(true);
    expect(sw.cacheStorage.stores.has("other-app-cache")).toBe(true);
  });

  it("never intercepts API calls, cross-origin requests, range requests, or PMTiles", async () => {
    const fetchSpy = vi.fn(async () => new Response("net", { status: 200 }));
    const sw = loadServiceWorker({ fetchImpl: fetchSpy });

    expect((await sw.dispatchFetch({ url: "https://api.tidebound.org/v1/trains" })).handled).toBe(
      false,
    );
    expect(
      (await sw.dispatchFetch({ url: "https://tidebound.org/v1/departures/EMBR" })).handled,
    ).toBe(false);
    expect(
      (
        await sw.dispatchFetch({
          url: "https://tidebound.org/map/bay-area.pmtiles",
          headers: { range: "bytes=0-100" },
        })
      ).handled,
    ).toBe(false);
    expect((await sw.dispatchFetch({ url: "https://tidebound.org/sw.js" })).handled).toBe(false);
    expect(
      (await sw.dispatchFetch({ url: "https://tidebound.org/_vercel/insights/script.js" })).handled,
    ).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("serves static bundles and map worker cache-first", async () => {
    const fetchSpy = vi.fn(async () => new Response("network-copy", { status: 200 }));
    const sw = loadServiceWorker({
      version: "v9",
      initialCaches: {
        "tidebound-v9": {
          "https://tidebound.org/map/maplibre-gl-worker.mjs": new Response("cached-worker", {
            status: 200,
          }),
        },
      },
      fetchImpl: fetchSpy,
    });

    const hit = await sw.dispatchFetch({
      url: "https://tidebound.org/map/maplibre-gl-worker.mjs",
    });
    expect(hit.handled).toBe(true);
    expect(await hit.response!.text()).toBe("cached-worker");
    expect(fetchSpy).not.toHaveBeenCalled();

    const miss = await sw.dispatchFetch({
      url: "https://tidebound.org/_next/static/chunks/app.js",
    });
    expect(miss.handled).toBe(true);
    expect(await miss.response!.text()).toBe("network-copy");
    expect(
      sw.cacheStorage.stores
        .get("tidebound-v9")!
        .has("https://tidebound.org/_next/static/chunks/app.js"),
    ).toBe(true);
  });

  it("serves navigations network-first with cached pathname fallback and isolates RSC keys", async () => {
    let online = true;
    const sw = loadServiceWorker({
      version: "v9",
      fetchImpl: async (input) => {
        if (!online) throw new Error("network down");
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        return new Response(`fresh:${url}`, { status: 200 });
      },
    });

    // 1. Online navigation caches /map under its pathname
    const liveNav = await sw.dispatchFetch({
      url: "https://tidebound.org/map",
      mode: "navigate",
    });
    expect(await liveNav.response!.text()).toBe("fresh:https://tidebound.org/map");

    // 2. Online RSC fetch caches under a separate /__sw_rsc__ key so it never overwrites HTML
    const liveRsc = await sw.dispatchFetch({
      url: "https://tidebound.org/map?_rsc=xyz",
      headers: { rsc: "1" },
    });
    expect(await liveRsc.response!.text()).toBe("fresh:https://tidebound.org/map?_rsc=xyz");

    // 3. Offline navigation with query string falls back cleanly to cached /map HTML
    online = false;
    const offlineNav = await sw.dispatchFetch({
      url: "https://tidebound.org/map?station=EMBR",
      mode: "navigate",
    });
    expect(await offlineNav.response!.text()).toBe("fresh:https://tidebound.org/map");

    // 4. Prefetch RSC request is ignored so partial prefetch doesn't overwrite full RSC payload
    const prefetchRsc = await sw.dispatchFetch({
      url: "https://tidebound.org/map?_rsc=pref",
      headers: { rsc: "1", "next-router-prefetch": "1" },
    });
    expect(prefetchRsc.handled).toBe(false);

    // 5. Offline uncached RSC returns a network error so Next falls back to cached HTML navigation
    const offlineUncachedRsc = await sw.dispatchFetch({
      url: "https://tidebound.org/stations/EMBR?_rsc=123",
      headers: { rsc: "1" },
    });
    expect(offlineUncachedRsc.response!.type).toBe("error");
  });

  it("displays web push notifications and handles notification clicks cleanly", async () => {
    const focusExisting = vi.fn().mockResolvedValue(undefined);
    const navigateExisting = vi.fn().mockResolvedValue(undefined);

    const sw = loadServiceWorker({
      fetchImpl: async () => new Response("ok", { status: 200 }),
      clientsList: [
        {
          url: "https://tidebound.org/",
          focus: focusExisting,
          navigate: navigateExisting,
        },
      ],
    });

    await sw.dispatchPush({
      json: () => ({
        title: "Get ready for Powell St",
        body: "~2 min before Powell St",
        url: "/map?train=123",
        tag: "tidebound-alarm-123",
        kind: "stop-alarm",
      }),
    });

    expect(sw.showNotification).toHaveBeenCalledWith(
      "Get ready for Powell St",
      expect.objectContaining({
        body: "~2 min before Powell St",
        tag: "tidebound-alarm-123",
        requireInteraction: true,
        data: { url: "/map?train=123" },
      }),
    );
    expect(sw.setAppBadge).toHaveBeenCalledWith(1);

    const { close } = await sw.dispatchNotificationClick({ url: "/map?train=123" });
    expect(close).toHaveBeenCalledTimes(1);
    expect(sw.clearAppBadge).toHaveBeenCalledTimes(1);
    expect(navigateExisting).toHaveBeenCalledWith("https://tidebound.org/map?train=123");
    expect(focusExisting).toHaveBeenCalledTimes(1);
    expect(sw.openWindow).not.toHaveBeenCalled();

    await sw.dispatchPush({
      json: () => ({
        title: "Train Sync updated",
        body: "Catch the next Antioch train",
        url: "/sync/K7P4M2",
        kind: "sync",
      }),
    });
    expect(sw.setAppBadge).toHaveBeenCalledTimes(2);

    // When no existing window client is open, opens a new window
    const coldSw = loadServiceWorker({
      fetchImpl: async () => new Response("ok", { status: 200 }),
      clientsList: [],
    });
    await coldSw.dispatchNotificationClick({ url: "/sync/K7P4M2" });
    expect(coldSw.openWindow).toHaveBeenCalledWith("https://tidebound.org/sync/K7P4M2");
  });

  it("bypasses precaching, static asset caching, and navigation caching in dev mode while wiping tidebound caches", async () => {
    const fetchSpy = vi.fn(async () => new Response("fresh", { status: 200 }));
    const sw = loadServiceWorker({
      version: "dev",
      dev: true,
      initialCaches: {
        "tidebound-olddev": {
          "https://tidebound.org/_next/static/chunks/app.css": new Response("stale", {
            status: 200,
          }),
        },
        "offline-map-v1": {},
      },
      fetchImpl: fetchSpy,
    });

    await sw.dispatchLifecycle("install");
    expect(sw.skipWaiting).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sw.cacheStorage.stores.has("tidebound-dev")).toBe(false);

    await sw.dispatchLifecycle("activate");
    expect(sw.claim).toHaveBeenCalledTimes(1);
    expect(sw.cacheStorage.stores.has("tidebound-olddev")).toBe(false);
    expect(sw.cacheStorage.stores.has("offline-map-v1")).toBe(true);

    expect(
      (
        await sw.dispatchFetch({
          url: "https://tidebound.org/_next/static/chunks/apps_web_src_components_123._.css",
        })
      ).handled,
    ).toBe(false);
    expect(
      (
        await sw.dispatchFetch({
          url: "https://tidebound.org/",
          mode: "navigate",
        })
      ).handled,
    ).toBe(false);
    expect(
      (
        await sw.dispatchFetch({
          url: "https://tidebound.org/settings?_rsc=1",
          headers: { rsc: "1" },
        })
      ).handled,
    ).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Web Push continues working in dev mode.
    await sw.dispatchPush({
      json: () => ({ title: "Dev push", body: "Ready", url: "/settings" }),
    });
    expect(sw.showNotification).toHaveBeenCalledWith(
      "Dev push",
      expect.objectContaining({ body: "Ready" }),
    );
  });

  it("preserves both offline-map-v1 and offline-map-parts-v1 during activate cleanup", async () => {
    const sw = loadServiceWorker({
      version: "v2",
      initialCaches: {
        "tidebound-v1": {},
        "tidebound-v2": {},
        "offline-map-v1": {},
        "offline-map-parts-v1": {},
      },
      fetchImpl: async () => new Response("ok", { status: 200 }),
    });

    await sw.dispatchLifecycle("activate");
    expect(sw.cacheStorage.stores.has("tidebound-v1")).toBe(false);
    expect(sw.cacheStorage.stores.has("tidebound-v2")).toBe(true);
    expect(sw.cacheStorage.stores.has("offline-map-v1")).toBe(true);
    expect(sw.cacheStorage.stores.has("offline-map-parts-v1")).toBe(true);
  });

  it("commits validated PMTiles on backgroundfetchsuccess, removes parts cache, and broadcasts saved state", async () => {
    const clientPostMessage = vi.fn();
    const pmtilesBytes = makeFakePmtilesBytes(512, 3);
    const sw = loadServiceWorker({
      initialCaches: {
        "offline-map-parts-v1": { "/offline/__parts_meta__": new Response("{}") },
      },
      fetchImpl: async () => new Response("ok"),
      clientsList: [{ url: "https://tidebound.org/map", postMessage: clientPostMessage }],
    });

    const { updateUI } = await sw.dispatchBackgroundFetch("backgroundfetchsuccess", {
      id: "tidebound-offline-map-v1",
      matchAll: async () => [
        {
          responseReady: Promise.resolve(
            new Response(new Uint8Array(pmtilesBytes), {
              status: 200,
              headers: { "content-length": String(pmtilesBytes.byteLength) },
            }),
          ),
        },
      ],
    });

    expect(updateUI).toHaveBeenCalledWith({ title: "Offline map saved" });
    const storedMap = sw.cacheStorage.stores.get("offline-map-v1");
    expect(storedMap?.has("/offline/bay-area-offline.pmtiles")).toBe(true);
    expect(sw.cacheStorage.stores.has("offline-map-parts-v1")).toBe(false);
    expect(clientPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "OFFLINE_MAP_STATE",
        phase: "saved",
        bytes: pmtilesBytes.byteLength,
        mode: "background-fetch",
      }),
    );
    expect(
      sw.broadcastMessages.some(
        (m) =>
          m.channel === "tidebound-offline-map" &&
          (m.data as { phase?: string }).phase === "saved",
      ),
    ).toBe(true);
  });

  it("rejects truncated or non-PMTiles payloads on backgroundfetchsuccess without saving", async () => {
    const clientPostMessage = vi.fn();
    const sw = loadServiceWorker({
      fetchImpl: async () => new Response("ok"),
      clientsList: [{ url: "https://tidebound.org/settings", postMessage: clientPostMessage }],
    });

    // Wrong size vs content-length
    const validBytes = makeFakePmtilesBytes(256, 3);
    const { updateUI: ui1 } = await sw.dispatchBackgroundFetch("backgroundfetchsuccess", {
      id: "tidebound-offline-map-v1",
      matchAll: async () => [
        {
          responseReady: Promise.resolve(
            new Response(new Uint8Array(validBytes), {
              status: 200,
              headers: { "content-length": "9999" },
            }),
          ),
        },
      ],
    });
    expect(ui1).toHaveBeenCalledWith({ title: "Offline map download failed" });
    expect(sw.cacheStorage.stores.get("offline-map-v1")?.has("/offline/bay-area-offline.pmtiles")).toBeFalsy();
    expect(clientPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "OFFLINE_MAP_STATE", phase: "error" }),
    );

    // Non-PMTiles HTML response
    await sw.dispatchBackgroundFetch("backgroundfetchsuccess", {
      id: "tidebound-offline-map-v1",
      matchAll: async () => [
        {
          responseReady: Promise.resolve(
            new Response("<html>bad gateway</html>".repeat(10), { status: 200 }),
          ),
        },
      ],
    });
    expect(sw.cacheStorage.stores.get("offline-map-v1")?.has("/offline/bay-area-offline.pmtiles")).toBeFalsy();
  });

  it("handles backgroundfetchfail, backgroundfetchabort, and backgroundfetchclick cleanly", async () => {
    const focusExisting = vi.fn().mockResolvedValue(undefined);
    const navigateExisting = vi.fn().mockResolvedValue(undefined);
    const clientPostMessage = vi.fn();

    const sw = loadServiceWorker({
      initialCaches: {
        "offline-map-parts-v1": { "/offline/__part__/0": new Response("part") },
      },
      fetchImpl: async () => new Response("ok"),
      clientsList: [
        {
          url: "https://tidebound.org/map",
          focus: focusExisting,
          navigate: navigateExisting,
          postMessage: clientPostMessage,
        },
      ],
    });

    const { updateUI: failUi } = await sw.dispatchBackgroundFetch("backgroundfetchfail", {
      id: "tidebound-offline-map-v1",
      failureReason: "quota-exceeded",
    });
    expect(failUi).toHaveBeenCalledWith({ title: "Offline map download failed" });
    expect(clientPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "OFFLINE_MAP_STATE",
        phase: "error",
        error: expect.stringMatching(/storage/i),
      }),
    );

    await sw.dispatchBackgroundFetch("backgroundfetchabort", {
      id: "tidebound-offline-map-v1",
    });
    expect(sw.cacheStorage.stores.has("offline-map-parts-v1")).toBe(false);
    expect(clientPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "OFFLINE_MAP_STATE", phase: "idle" }),
    );

    await sw.dispatchBackgroundFetch("backgroundfetchclick", {
      id: "tidebound-offline-map-v1",
    });
    expect(navigateExisting).toHaveBeenCalledWith(
      "https://tidebound.org/settings#settings-offline-heading",
    );
    expect(focusExisting).toHaveBeenCalledTimes(1);
  });

  it("downloads in resumable 206 Range chunks via SW message, recovers partial progress, restarts on ETag change, and handles cancel/status", async () => {
    const fullBytes = makeFakePmtilesBytes(9_000_000, 3); // > 2 x 4MB chunks
    const chunkSize = 4 * 1024 * 1024;
    let currentEtag = '"etag-v1"';
    const rangeRequests: string[] = [];

    // Pre-seed chunk 0 in offline-map-parts-v1 to test resuming from offset 4MB
    const chunk0 = fullBytes.slice(0, chunkSize);
    const sw = loadServiceWorker({
      initialCaches: {
        "offline-map-parts-v1": {
          "/offline/__parts_meta__": new Response(
            JSON.stringify({
              url: "https://tidebound.org/map/bay-area-offline.pmtiles",
              totalBytes: fullBytes.byteLength,
              etag: '"etag-v1"',
              lastModified: null,
              chunkCount: 1,
              loadedBytes: chunk0.byteLength,
              updatedAt: Date.now(),
            }),
          ),
          "/offline/__part__/0": new Response(chunk0, { status: 200 }),
        },
      },
      fetchImpl: async (_input, init) => {
        const rangeHeader = new Headers(init?.headers).get("range") ?? "";
        rangeRequests.push(rangeHeader);
        const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
        if (!match) {
          return new Response(fullBytes, {
            status: 200,
            headers: {
              "content-length": String(fullBytes.byteLength),
              etag: currentEtag,
            },
          });
        }
        const start = Number(match[1]);
        const end = Math.min(fullBytes.byteLength - 1, Number(match[2]));
        const slice = fullBytes.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            "content-length": String(slice.byteLength),
            "content-range": `bytes ${start}-${end}/${fullBytes.byteLength}`,
            etag: currentEtag,
          },
        });
      },
    });

    const sourcePost = vi.fn();
    await sw.dispatchMessage({ type: "OFFLINE_MAP_STATUS" }, sourcePost);
    expect(sourcePost).toHaveBeenCalledWith(
      expect.objectContaining({ type: "OFFLINE_MAP_STATE", phase: "sw-idle" }),
    );

    await sw.dispatchMessage({
      type: "OFFLINE_MAP_START",
      url: "https://tidebound.org/map/bay-area-offline.pmtiles",
      expectedBytes: fullBytes.byteLength,
      resume: true,
    });

    // First range request should resume at chunkSize rather than 0
    expect(rangeRequests[0]).toMatch(new RegExp(`^bytes=${chunkSize}-`));
    const saved = await sw.cacheStorage.stores
      .get("offline-map-v1")
      ?.get("/offline/bay-area-offline.pmtiles")
      ?.arrayBuffer();
    expect(saved?.byteLength).toBe(fullBytes.byteLength);
    expect(sw.cacheStorage.stores.has("offline-map-parts-v1")).toBe(false);

    // ETag change should restart cleanly from byte 0
    rangeRequests.length = 0;
    currentEtag = '"etag-v2"';
    const sw2 = loadServiceWorker({
      initialCaches: {
        "offline-map-parts-v1": {
          "/offline/__parts_meta__": new Response(
            JSON.stringify({
              url: "https://tidebound.org/map/bay-area-offline.pmtiles",
              totalBytes: fullBytes.byteLength,
              etag: '"etag-v1"',
              lastModified: null,
              chunkCount: 1,
              loadedBytes: chunk0.byteLength,
              updatedAt: Date.now(),
            }),
          ),
          "/offline/__part__/0": new Response(chunk0, { status: 200 }),
        },
      },
      fetchImpl: async (_input, init) => {
        const rangeHeader = new Headers(init?.headers).get("range") ?? "";
        rangeRequests.push(rangeHeader);
        const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
        const start = match ? Number(match[1]) : 0;
        const end = match ? Math.min(fullBytes.byteLength - 1, Number(match[2])) : fullBytes.byteLength - 1;
        const slice = fullBytes.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            "content-length": String(slice.byteLength),
            "content-range": `bytes ${start}-${end}/${fullBytes.byteLength}`,
            etag: currentEtag,
          },
        });
      },
    });

    await sw2.dispatchMessage({
      type: "OFFLINE_MAP_START",
      url: "https://tidebound.org/map/bay-area-offline.pmtiles",
      expectedBytes: fullBytes.byteLength,
      resume: true,
    });
    expect(rangeRequests[0]).toMatch(new RegExp(`^bytes=${chunkSize}-`));
    expect(rangeRequests[1]).toMatch(/^bytes=0-/);
    const saved2 = await sw2.cacheStorage.stores
      .get("offline-map-v1")
      ?.get("/offline/bay-area-offline.pmtiles")
      ?.arrayBuffer();
    expect(saved2?.byteLength).toBe(fullBytes.byteLength);

    // Cancel aborts active SW download and removes parts cache
    let resolvePendingFetch: ((res: Response) => void) | null = null;
    const sw3 = loadServiceWorker({
      fetchImpl: (_input, init) =>
        new Promise<Response>((resolve, reject) => {
          resolvePendingFetch = resolve;
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    });
    const startPromise = sw3.dispatchMessage({
      type: "OFFLINE_MAP_START",
      url: "https://tidebound.org/map/bay-area-offline.pmtiles",
      expectedBytes: 512,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(resolvePendingFetch).not.toBeNull();

    const statusPost = vi.fn();
    await sw3.dispatchMessage({ type: "OFFLINE_MAP_STATUS" }, statusPost);
    expect(statusPost).toHaveBeenCalledWith(
      expect.objectContaining({ type: "OFFLINE_MAP_STATE", phase: "downloading", mode: "sw" }),
    );

    await sw3.dispatchMessage({ type: "OFFLINE_MAP_CANCEL" });
    await startPromise;
    expect(sw3.cacheStorage.stores.has("offline-map-parts-v1")).toBe(false);
    expect(
      sw3.broadcastMessages.some((m) => (m.data as { phase?: string }).phase === "idle"),
    ).toBe(true);
  });
});
