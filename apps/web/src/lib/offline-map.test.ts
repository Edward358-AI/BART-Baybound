import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetOfflineMapDownloadManagerForTests,
  cancelOfflineMapDownload,
  createFallbackPmtilesHandler,
  formatMb,
  formatOfflineMapStatusLabel,
  getOfflineMapDownloadState,
  getOfflineMapStatus,
  isValidPmtilesHeaderBytes,
  onOfflineMapChange,
  reconcileOfflineMapDownload,
  removeOfflineMap,
  startOfflineMapDownload,
  subscribeOfflineMapDownload,
  type PmtilesArchiveLike,
} from "./offline-map";

const SAMPLE_HEADER = {
  minZoom: 0,
  maxZoom: 14,
  minLon: -122.5,
  minLat: 37.3,
  maxLon: -121.7,
  maxLat: 38.1,
};

describe("offline map tile fallback", () => {
  it("formats archive sizes cleanly in MB", () => {
    expect(formatMb(43_736_592)).toBe("43.7 MB");
    expect(formatMb(195 * 1_000_000)).toBe("195 MB");
  });

  it("formats compact 1-line offline map link labels for saved and unsaved states", () => {
    expect(formatOfflineMapStatusLabel({ saved: false, bytes: null, backend: null })).toBe(
      "Offline map not saved",
    );
    expect(formatOfflineMapStatusLabel({ saved: true, bytes: 43_736_592, backend: "opfs" })).toBe(
      "Offline map saved (43.7 MB)",
    );
    expect(formatOfflineMapStatusLabel({ saved: true, bytes: null, backend: "cache" })).toBe(
      "Offline map saved (43.7 MB)",
    );
  });

  it("uses online tiles when reachable and falls back per tile when online fails", async () => {
    const onlineTile = new Uint8Array([1, 2, 3]).buffer;
    const offlineTile = new Uint8Array([9, 8, 7]).buffer;

    let failOnline = false;
    const onlineArchive: PmtilesArchiveLike = {
      getHeader: async () => {
        if (failOnline) throw new Error("network down");
        return { ...SAMPLE_HEADER, maxZoom: 15 };
      },
      getZxy: async () => {
        if (failOnline) throw new Error("network down");
        return { data: onlineTile };
      },
    };
    const offlineArchive: PmtilesArchiveLike = {
      getHeader: async () => SAMPLE_HEADER,
      getZxy: async (z) => (z <= 14 ? { data: offlineTile } : undefined),
    };

    const handler = createFallbackPmtilesHandler({
      isOnline: () => true,
      getOnlineArchive: () => onlineArchive,
      getOfflineArchive: async () => offlineArchive,
    });

    const ac = new AbortController();
    const okTile = await handler(
      { url: "pmtiles://https://cdn.example/bay-area.pmtiles/10/164/395", type: "arrayBuffer" },
      ac,
    );
    expect(new Uint8Array(okTile.data as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));

    failOnline = true;
    const fbTile = await handler(
      { url: "pmtiles://https://cdn.example/bay-area.pmtiles/10/164/395", type: "arrayBuffer" },
      ac,
    );
    expect(new Uint8Array(fbTile.data as ArrayBuffer)).toEqual(new Uint8Array([9, 8, 7]));

    const fbJson = await handler(
      { url: "pmtiles://https://cdn.example/bay-area.pmtiles#1", type: "json" },
      ac,
    );
    expect(fbJson.data).toMatchObject({
      maxzoom: 14,
      tiles: ["pmtiles://https://cdn.example/bay-area.pmtiles/{z}/{x}/{y}"],
    });
  });

  it("returns empty bytes instead of throwing when both online and saved map are unavailable", async () => {
    const handler = createFallbackPmtilesHandler({
      isOnline: () => false,
      getOfflineArchive: async () => null,
    });
    const ac = new AbortController();
    const tile = await handler(
      { url: "pmtiles://https://cdn.example/bay-area.pmtiles/12/656/1580", type: "arrayBuffer" },
      ac,
    );
    expect((tile.data as ArrayBuffer).byteLength).toBe(0);

    const tileJson = await handler(
      { url: "pmtiles://https://cdn.example/bay-area.pmtiles", type: "json" },
      ac,
    );
    expect(tileJson.data).toMatchObject({
      maxzoom: 14,
      bounds: [-123.03, 37.1, -121.25, 38.32],
    });
  });

  it("times out a hanging online header request and falls back to the saved archive", async () => {
    const handler = createFallbackPmtilesHandler({
      isOnline: () => true,
      onlineTimeoutMs: 25,
      getOnlineArchive: () => ({
        getHeader: () => new Promise(() => {}),
        getZxy: async () => undefined,
      }),
      getOfflineArchive: async () => ({
        getHeader: async () => SAMPLE_HEADER,
        getZxy: async () => undefined,
      }),
    });

    const res = await handler(
      { url: "pmtiles://https://cdn.example/bay-area.pmtiles", type: "json" },
      new AbortController(),
    );
    expect(res.data).toMatchObject({ maxzoom: 14 });
  });
});

function createMemoryCacheStorage(initial: Record<string, Record<string, Response>> = {}) {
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
    async match() {
      return undefined;
    },
    async has(name: string) {
      return stores.has(name);
    },
  };
}

function makeFakePmtiles(size = 256, version = 3): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(Math.max(128, size)));
  bytes.set([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73, version], 0);
  if (version === 3) {
    bytes[8] = 127; // rootDirectoryOffset = 127
    bytes[16] = 1; // rootDirectoryLength = 1
    bytes[97] = 1; // internalCompression = None
    bytes[98] = 1; // tileCompression = None
  }
  return bytes;
}

describe("offline map validation & download manager", () => {
  const origCaches = globalThis.caches;
  const origFetch = globalThis.fetch;
  const origNav = globalThis.navigator;

  beforeEach(() => {
    _resetOfflineMapDownloadManagerForTests();
  });

  afterEach(() => {
    _resetOfflineMapDownloadManagerForTests();
    Object.defineProperty(globalThis, "caches", {
      value: origCaches,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "fetch", {
      value: origFetch,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: origNav,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it("validates PMTiles magic bytes, version, header length, and expected size", () => {
    const valid = makeFakePmtiles(512, 3);
    expect(isValidPmtilesHeaderBytes(valid.subarray(0, 8), 512, 512)).toBe(true);
    expect(isValidPmtilesHeaderBytes(valid.subarray(0, 8), 512)).toBe(true);
    expect(isValidPmtilesHeaderBytes(makeFakePmtiles(512, 2).subarray(0, 8), 512, 512)).toBe(true);

    expect(isValidPmtilesHeaderBytes(valid.subarray(0, 8), 100, 100)).toBe(false);
    expect(isValidPmtilesHeaderBytes(valid.subarray(0, 8), 512, 1024)).toBe(false);
    expect(isValidPmtilesHeaderBytes(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0x20, 0x03]), 512, 512)).toBe(false);
    expect(isValidPmtilesHeaderBytes(makeFakePmtiles(512, 99).subarray(0, 8), 512, 512)).toBe(false);
  });

  it("formats status labels for active downloading, saving, and paused states", () => {
    const unsaved = { saved: false, bytes: null, backend: null };
    expect(
      formatOfflineMapStatusLabel(unsaved, undefined, {
        phase: "downloading",
        loadedBytes: 42,
        totalBytes: 100,
        pct: 42,
        mode: "sw",
        error: null,
      }),
    ).toBe("Saving offline map… 42%");
    expect(
      formatOfflineMapStatusLabel(unsaved, undefined, {
        phase: "saving",
        loadedBytes: 100,
        totalBytes: 100,
        pct: 100,
        mode: "sw",
        error: null,
      }),
    ).toBe("Saving offline map…");
    expect(
      formatOfflineMapStatusLabel(unsaved, undefined, {
        phase: "paused",
        loadedBytes: 54,
        totalBytes: 100,
        pct: 54,
        mode: "page",
        error: null,
      }),
    ).toBe("Offline map paused (54%)");
  });

  it("rejects downloads cleanly before starting when device storage quota is insufficient", async () => {
    const memCaches = createMemoryCacheStorage();
    Object.defineProperty(globalThis, "caches", { value: memCaches, configurable: true, writable: true });
    Object.defineProperty(globalThis, "navigator", {
      value: {
        onLine: true,
        storage: {
          estimate: vi.fn().mockResolvedValue({ quota: 20_000_000, usage: 5_000_000 }),
          persist: vi.fn().mockResolvedValue(true),
        },
      },
      configurable: true,
      writable: true,
    });
    const fetchSpy = vi.fn();
    Object.defineProperty(globalThis, "fetch", { value: fetchSpy, configurable: true, writable: true });

    await startOfflineMapDownload({ expectedBytes: 43_736_592 });
    const state = getOfflineMapDownloadState();
    expect(state.phase).toBe("error");
    expect(state.error).toMatch(/storage/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("attaches to Background Fetch, re-attaches after reload, and aborts cleanly on cancel", async () => {
    const memCaches = createMemoryCacheStorage();
    Object.defineProperty(globalThis, "caches", { value: memCaches, configurable: true, writable: true });

    const bgListeners = new Map<string, Array<() => void>>();
    const abortFn = vi.fn().mockResolvedValue(true);
    const bgRegistration = {
      id: "tidebound-offline-map-v1",
      downloaded: 10_000_000,
      downloadTotal: 40_000_000,
      result: "",
      failureReason: "",
      addEventListener(type: string, cb: () => void) {
        const list = bgListeners.get(type) ?? [];
        list.push(cb);
        bgListeners.set(type, list);
      },
      removeEventListener(type: string, cb: () => void) {
        const list = bgListeners.get(type) ?? [];
        bgListeners.set(
          type,
          list.filter((fn) => fn !== cb),
        );
      },
      abort: abortFn,
    };

    const bgFetchSpy = vi.fn().mockResolvedValue(bgRegistration);
    let activeBgGet: typeof bgRegistration | undefined = undefined;
    const swReg = {
      active: { postMessage: vi.fn() },
      backgroundFetch: {
        fetch: bgFetchSpy,
        get: vi.fn(async () => activeBgGet),
      },
    };

    Object.defineProperty(globalThis, "navigator", {
      value: {
        onLine: true,
        storage: {
          estimate: vi.fn().mockResolvedValue({ quota: 500_000_000, usage: 0 }),
          persist: vi.fn().mockResolvedValue(true),
        },
        serviceWorker: {
          getRegistration: vi.fn().mockResolvedValue(swReg),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        },
      },
      configurable: true,
      writable: true,
    });

    await startOfflineMapDownload({ expectedBytes: 40_000_000 });
    expect(bgFetchSpy).toHaveBeenCalledTimes(1);
    expect(getOfflineMapDownloadState()).toMatchObject({
      phase: "downloading",
      mode: "background-fetch",
      pct: 25,
    });

    // Simulate OS progress update
    bgRegistration.downloaded = 20_000_000;
    for (const cb of bgListeners.get("progress") ?? []) cb();
    expect(getOfflineMapDownloadState().pct).toBe(50);

    // Simulate reload: reset singleton, then reconcile with active Background Fetch
    _resetOfflineMapDownloadManagerForTests();
    activeBgGet = bgRegistration;
    bgRegistration.downloaded = 30_000_000;
    const reconciled = await reconcileOfflineMapDownload();
    expect(reconciled).toMatchObject({
      phase: "downloading",
      mode: "background-fetch",
      pct: 75,
    });

    await cancelOfflineMapDownload();
    expect(abortFn).toHaveBeenCalledTimes(1);
    expect(getOfflineMapDownloadState().phase).toBe("idle");
  });

  it("downloads in resumable 206 Range chunks, reconciles paused/stale parts, and validates before saving", async () => {
    const fullBytes = makeFakePmtiles(9_000_000, 3);
    const chunkSize = 4 * 1024 * 1024;
    const memCaches = createMemoryCacheStorage();
    Object.defineProperty(globalThis, "caches", { value: memCaches, configurable: true, writable: true });
    Object.defineProperty(globalThis, "navigator", {
      value: {
        onLine: true,
        storage: {
          estimate: vi.fn().mockResolvedValue({ quota: 500_000_000, usage: 0 }),
          persist: vi.fn().mockResolvedValue(true),
        },
      },
      configurable: true,
      writable: true,
    });

    const requestedRanges: string[] = [];
    let currentEtag = '"map-v1"';
    Object.defineProperty(globalThis, "fetch", {
      value: vi.fn(async (_url: string, init?: RequestInit) => {
        const range = new Headers(init?.headers).get("range") ?? "";
        requestedRanges.push(range);
        const match = /^bytes=(\d+)-(\d+)$/.exec(range);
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
      }),
      configurable: true,
      writable: true,
    });

    const states: string[] = [];
    const unsubState = subscribeOfflineMapDownload((s) => states.push(s.phase));
    const changeSpy = vi.fn();
    const unsubChange = onOfflineMapChange(changeSpy);

    await startOfflineMapDownload({ expectedBytes: fullBytes.byteLength });
    unsubState();
    unsubChange();

    expect(requestedRanges).toHaveLength(3);
    expect(states).toContain("downloading");
    expect(states).toContain("saving");
    expect(states[states.length - 1]).toBe("saved");
    expect(changeSpy).toHaveBeenCalled();
    expect(memCaches.stores.has("offline-map-parts-v1")).toBe(false);
    expect(await getOfflineMapStatus()).toMatchObject({
      saved: true,
      bytes: fullBytes.byteLength,
      backend: "cache",
    });

    await removeOfflineMap();
    expect(await getOfflineMapStatus()).toEqual({ saved: false, bytes: null, backend: null });

    // Interrupted partial download recovery + stale (>24h) cleanup
    _resetOfflineMapDownloadManagerForTests();
    const partsCache = await memCaches.open("offline-map-parts-v1");
    const chunk0 = fullBytes.slice(0, chunkSize);
    await partsCache.put("/offline/__part__/0", new Response(chunk0, { status: 200 }));
    await partsCache.put(
      "/offline/__parts_meta__",
      new Response(
        JSON.stringify({
          url: "/map/bay-area-offline.pmtiles",
          totalBytes: fullBytes.byteLength,
          etag: '"map-v1"',
          lastModified: null,
          chunkCount: 1,
          loadedBytes: chunk0.byteLength,
          updatedAt: Date.now() - 10_000,
        }),
      ),
    );

    const pausedState = await reconcileOfflineMapDownload();
    expect(pausedState).toMatchObject({
      phase: "paused",
      loadedBytes: chunk0.byteLength,
      totalBytes: fullBytes.byteLength,
    });

    // Resume after ETag changed restarts cleanly from byte 0
    requestedRanges.length = 0;
    currentEtag = '"map-v2"';
    await startOfflineMapDownload({ resume: true, expectedBytes: fullBytes.byteLength });
    expect(requestedRanges[0]).toMatch(new RegExp(`^bytes=${chunkSize}-`));
    expect(requestedRanges[1]).toMatch(/^bytes=0-/);
    expect(await getOfflineMapStatus()).toMatchObject({
      saved: true,
      bytes: fullBytes.byteLength,
      backend: "cache",
    });

    // Stale (>24h) partial cache gets cleaned up on reconcile
    await removeOfflineMap();
    _resetOfflineMapDownloadManagerForTests();
    const staleParts = await memCaches.open("offline-map-parts-v1");
    await staleParts.put("/offline/__part__/0", new Response(chunk0, { status: 200 }));
    await staleParts.put(
      "/offline/__parts_meta__",
      new Response(
        JSON.stringify({
          url: "/map/bay-area-offline.pmtiles",
          totalBytes: fullBytes.byteLength,
          etag: '"map-v2"',
          lastModified: null,
          chunkCount: 1,
          loadedBytes: chunk0.byteLength,
          updatedAt: Date.now() - 25 * 60 * 60 * 1000,
        }),
      ),
    );
    const staleReconciled = await reconcileOfflineMapDownload();
    expect(staleReconciled.phase).toBe("idle");
    expect(memCaches.stores.has("offline-map-parts-v1")).toBe(false);
  });

  it("rejects corrupt non-PMTiles payloads and never commits them to offline-map-v1", async () => {
    const badBytes = new TextEncoder().encode("<html>502 Bad Gateway</html>".repeat(10));
    const memCaches = createMemoryCacheStorage();
    Object.defineProperty(globalThis, "caches", { value: memCaches, configurable: true, writable: true });
    Object.defineProperty(globalThis, "navigator", {
      value: {
        onLine: true,
        storage: {
          estimate: vi.fn().mockResolvedValue({ quota: 500_000_000, usage: 0 }),
          persist: vi.fn().mockResolvedValue(true),
        },
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "fetch", {
      value: vi.fn(async () =>
        new Response(new Blob([badBytes]), {
          status: 200,
          headers: { "content-length": String(badBytes.byteLength) },
        }),
      ),
      configurable: true,
      writable: true,
    });

    await startOfflineMapDownload({ expectedBytes: badBytes.byteLength });
    expect(getOfflineMapDownloadState().phase).toBe("error");
    expect(await getOfflineMapStatus()).toEqual({ saved: false, bytes: null, backend: null });
    expect(memCaches.stores.has("offline-map-parts-v1")).toBe(false);
  });
});
