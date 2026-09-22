import { describe, expect, it } from "vitest";

import { DATA_VERSION, meta, stations } from "./index";

describe("bart-data", () => {
  it("exposes a semver-shaped dataset format version", () => {
    expect(DATA_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(meta.formatVersion).toBe(DATA_VERSION);
  });

  it("exports typed station data", () => {
    const embarcadero = stations.find((s) => s.id === "EMBR");
    expect(embarcadero?.name).toMatch(/Embarcadero/);
  });
});
