import { describe, expect, it } from "vitest";

import { buildFollowTrainMapHref, buildMapSyncUrl } from "./map-url";

describe("buildMapSyncUrl", () => {
  it("returns /map when no persistent filter or sync code is active", () => {
    expect(buildMapSyncUrl({})).toBe("/map");
    expect(buildMapSyncUrl({ line: null, sync: null })).toBe("/map");
  });

  it("preserves line filter and sync code without persisting ephemeral train or station selections", () => {
    expect(buildMapSyncUrl({ line: "YELLOW" })).toBe("/map?line=YELLOW");
    expect(buildMapSyncUrl({ sync: "ABCD" })).toBe("/map?sync=ABCD");
    expect(buildMapSyncUrl({ line: "ORANGE", sync: "ABCD" })).toBe("/map?line=ORANGE&sync=ABCD");
  });
});

describe("buildFollowTrainMapHref", () => {
  it("builds a /map deep link with follow=1 enabled", () => {
    expect(buildFollowTrainMapHref("TRIP 123")).toBe("/map?train=TRIP%20123&follow=1");
  });
});
