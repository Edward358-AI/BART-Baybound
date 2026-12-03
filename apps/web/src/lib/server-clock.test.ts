import { describe, expect, it } from "vitest";

import { noteServerTime, serverNowMs } from "./server-clock";

describe("server clock", () => {
  it("follows the server when the device clock runs fast, and ignores snapshots without a time", () => {
    const server = Date.UTC(2026, 11, 3, 17, 27, 0);
    const device = server + 25 * 60_000; // 25 minutes fast
    noteServerTime({ version: 1, updatedAtMs: server - 4_000, ageMs: 4_000, stale: false }, device);
    expect(serverNowMs(device + 10_000)).toBe(server + 10_000);

    noteServerTime({ version: 0, updatedAtMs: null, ageMs: null, stale: false }, device);
    expect(serverNowMs(device)).toBe(server);
  });
});
