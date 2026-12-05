import { describe, expect, it } from "vitest";

import {
  createFallbackPmtilesHandler,
  formatMb,
  formatOfflineMapStatusLabel,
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
