import { describe, expect, it } from "vitest";

import { clampSyncPadding } from "./sync-padding";

describe("clampSyncPadding", () => {
  it("clamps min and max within valid bounds", () => {
    expect(clampSyncPadding(-3, 8, "min")).toEqual({ minMinutes: 0, maxMinutes: 8 });
    expect(clampSyncPadding(5, 99, "max")).toEqual({ minMinutes: 5, maxMinutes: 60 });
    expect(clampSyncPadding(5, 0, "max")).toEqual({ minMinutes: 1, maxMinutes: 1 });
  });

  it("raises max when min exceeds it, and lowers min when max drops below it", () => {
    expect(clampSyncPadding(12, 8, "min")).toEqual({ minMinutes: 12, maxMinutes: 12 });
    expect(clampSyncPadding(10, 6, "max")).toEqual({ minMinutes: 6, maxMinutes: 6 });
  });
});
