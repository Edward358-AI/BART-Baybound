import { describe, expect, it } from "vitest";

import { buildMapStyle, parseTrainIconId, trainIconId } from "./map-style";

const state = { trains: [], activeLineIds: [], selectedTripId: null };

describe("buildMapStyle", () => {
  for (const theme of ["dark", "light"] as const) {
    const style = buildMapStyle(theme, "http://localhost:3000", state);

    it(`${theme}: needs no sprite and draws every label in sentence-case Manrope`, () => {
      for (const layer of style.layers) {
        // The train arrows are images the canvas draws itself, not sprite icons.
        if (layer.type !== "symbol" || layer.id === "bart-trains") continue;
        expect(layer.layout?.["icon-image"], layer.id).toBeUndefined();
        expect(layer.layout?.["text-transform"], layer.id).toBeUndefined();
        expect(JSON.stringify(layer.layout?.["text-font"]), layer.id).toContain("Manrope");
      }
    });

    it(`${theme}: keeps the basemap to land, water, roads, and labels`, () => {
      const ids = style.layers.map((l) => l.id);
      expect(ids).toContain("water");
      expect(ids).toContain("roads_major");
      expect(ids.some((id) => /buildings|pois|landuse_park|boundaries|roads_rail/.test(id))).toBe(
        false,
      );
      // BART draws on top of the basemap.
      expect(ids.at(-1)).toBe("bart-trains");
    });
  }

  it("cases the route strokes only in the light theme", () => {
    const ids = (theme: "dark" | "light") =>
      buildMapStyle(theme, "http://localhost:3000", state).layers.map((l) => l.id);
    expect(ids("light")).toContain("bart-lines-casing");
    expect(ids("dark")).not.toContain("bart-lines-casing");
  });

  it("names each train arrow by the colors the canvas needs to draw it", () => {
    expect(parseTrainIconId(trainIconId("#FFC20E", "#808080"))).toEqual({
      fill: "#FFC20E",
      ring: "#808080",
    });
    expect(parseTrainIconId("some-basemap-icon")).toBeNull();
  });
});
