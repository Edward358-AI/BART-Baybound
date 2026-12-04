import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { describe, expect, it } from "vitest";

import { noteServerTime, resetServerClockForTest, serverNowMs } from "./server-clock";

describe("server clock", () => {
  it("follows the server when the device clock runs fast, and ignores snapshots without a time", () => {
    resetServerClockForTest();
    const server = Date.UTC(2026, 11, 3, 17, 27, 0);
    const device = server + 25 * 60_000; // 25 minutes fast
    noteServerTime({ version: 1, updatedAtMs: server - 4_000, ageMs: 4_000, stale: false }, device);
    expect(serverNowMs(device + 10_000)).toBe(server + 10_000);

    noteServerTime({ version: 0, updatedAtMs: null, ageMs: null, stale: false }, device);
    expect(serverNowMs(device)).toBe(server);
  });

  it("persists offsetMs to localStorage so offline reloads keep server time", () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    };
    try {
      resetServerClockForTest();
      const server = Date.UTC(2026, 11, 3, 18, 0, 0);
      const device = server - 12 * 60_000; // 12 minutes slow
      noteServerTime({ version: 2, updatedAtMs: server, ageMs: 0, stale: false }, device);
      expect(store.get(STORAGE_KEYS.serverClockOffset)).toBe(String(12 * 60_000));

      resetServerClockForTest();
      expect(serverNowMs(device + 5_000)).toBe(server + 5_000);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      resetServerClockForTest();
    }
  });
});
