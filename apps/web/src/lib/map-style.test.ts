import { LIGHT_LINE_COLORS, LIGHT_TOKENS } from "@tidebound/bart-ui";
import { describe, expect, it } from "vitest";

import {
  buildMapStyle,
  buildTrainsGeoJson,
  parseTrainIconId,
  resolveMapTap,
  trainArrowOffset,
  trainIconId,
  trainIconSize,
  trainsAtPoint,
} from "./map-style";

const state = { trains: [], activeLineIds: [], selectedTripId: null, followedTripId: null };
const TRAIN_LAYERS = ["bart-trains", "bart-trains-top"];

describe("buildMapStyle", () => {
  for (const theme of ["dark", "light"] as const) {
    const style = buildMapStyle(theme, "http://localhost:3000", state);

    it(`${theme}: needs no sprite and draws every label in sentence-case Manrope`, () => {
      for (const layer of style.layers) {
        // The train arrows are images the canvas draws itself, not sprite icons.
        if (layer.type !== "symbol" || TRAIN_LAYERS.includes(layer.id)) continue;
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
      // BART draws on top of the basemap, and the selected train on top of every other train.
      expect(ids.slice(-2)).toEqual(TRAIN_LAYERS);
    });

    it(`${theme}: never hides a train to make room for another`, () => {
      for (const layer of style.layers.filter((l) => TRAIN_LAYERS.includes(l.id))) {
        if (layer.type !== "symbol") throw new Error(layer.id);
        expect(layer.layout?.["icon-allow-overlap"]).toBe(true);
        expect(layer.layout?.["icon-ignore-placement"]).toBe(true);
      }
    });
  }

  it("omits gray route casing in both themes by using light-calibrated line colors", () => {
    const ids = (theme: "dark" | "light") =>
      buildMapStyle(theme, "http://localhost:3000", state).layers.map((l) => l.id);
    expect(ids("light")).not.toContain("bart-lines-casing");
    expect(ids("dark")).not.toContain("bart-lines-casing");

    const lightTrainIcons = buildTrainsGeoJson("light", {
      trains: [
        {
          tripId: "trip-1",
          routeId: "yellow",
          lineId: "yellow",
          headsign: "Antioch",
          directionId: 0,
          lat: 37.8,
          lng: -122.27,
          bearingDeg: 45,
          status: "IN_TRANSIT",
          previousStationId: "12TH",
          nextStationId: "19TH",
          nextPlatformStopId: "19TH_1",
          nextPlatformCode: "1",
          progress: 0.5,
          delaySec: 0,
          etaNextSec: 60,
          realtime: true,
          approximate: true,
          cars: 8,
          upcomingStops: [],
        },
      ],
      activeLineIds: [],
      selectedTripId: null,
      followedTripId: null,
    });
    expect(lightTrainIcons.features[0]?.properties.icon).toBe(
      `train:${LIGHT_LINE_COLORS.yellow}:${LIGHT_TOKENS.bg}`,
    );
  });

  it("offsets shared route strokes by 1px gaps using a top-level zoom step", () => {
    for (const theme of ["dark", "light"] as const) {
      const style = buildMapStyle(theme, "http://localhost:3000", state);
      const layer = style.layers.find((l) => l.id === "bart-lines");
      if (!layer || layer.type !== "line") throw new Error("bart-lines missing");
      expect(layer.paint?.["line-offset"]).toEqual([
        "step",
        ["zoom"],
        ["*", ["get", "offset"], 3],
        11,
        ["*", ["get", "offset"], 4],
      ]);
    }
  });

  it("names each train arrow by the colors the canvas needs to draw it", () => {
    expect(parseTrainIconId(trainIconId("#FFC20E", "#808080", null))).toEqual({
      fill: "#FFC20E",
      ring: "#808080",
      selectRing: null,
    });
    expect(parseTrainIconId(trainIconId("#FFC20E", "#000000", "#EDEDED"))?.selectRing).toBe(
      "#EDEDED",
    );
    expect(parseTrainIconId("some-basemap-icon")).toBeNull();
  });
});

describe("crowded trains", () => {
  // Screen px = degrees, so test trains can be placed by pixel.
  const project = (t: { lng: number; lat: number }) => ({ x: t.lng, y: t.lat });
  const train = (tripId: string, lng: number, lat: number, bearingDeg: number) => ({
    tripId,
    lng,
    lat,
    bearingDeg,
  });

  it("shrinks arrows when zoomed out, and their lane offset with them", () => {
    expect(trainIconSize(5)).toBe(0.65);
    expect(trainIconSize(16)).toBe(1);
    expect(trainIconSize(11)).toBeCloseTo(0.825);
    expect(Math.hypot(trainArrowOffset(0, 9).x, trainArrowOffset(0, 9).y)).toBeCloseTo(7 * 0.65);
  });

  it("puts each arrow to the right of the way it's heading", () => {
    const east = trainArrowOffset(90, 13);
    expect(east.x).toBeCloseTo(0);
    expect(east.y).toBeCloseTo(7); // heading east, the right-hand side is south (screen down)
    const north = trainArrowOffset(0, 13);
    expect(north.x).toBeCloseTo(7);
    expect(north.y).toBeCloseTo(0);
  });

  it("tells apart two trains passing on one track by their lanes", () => {
    const north = train("north", 100, 100, 0);
    const south = train("south", 100, 100, 180);
    const both = [north, south];
    // At zoom 13 the northbound arrow is drawn at x 107, the southbound one at x 93.
    expect(trainsAtPoint(both, project, 13, { x: 107, y: 100 })).toEqual([north]);
    expect(trainsAtPoint(both, project, 13, { x: 93, y: 101 })).toEqual([south]);
    // Between the lanes, both are in reach, so the rider picks.
    expect(trainsAtPoint(both, project, 13, { x: 100, y: 100 })).toHaveLength(2);
  });

  it("lists every train stacked under a tap, nearest first, and ignores ones out of reach", () => {
    const a = train("a", 100, 100, 0);
    const b = train("b", 101, 100, 0);
    const far = train("far", 200, 200, 0);
    expect(
      trainsAtPoint([far, b, a], project, 13, { x: 107, y: 100 }).map((t) => t.tripId),
    ).toEqual(["a", "b"]);
    expect(trainsAtPoint([far], project, 13, { x: 107, y: 100 })).toEqual([]);
  });

  it("prioritizes direct train hits, then station labels, then train reach, then station circles", () => {
    const t = train("t1", 100, 100, 0);
    expect(
      resolveMapTap({
        directTrainHits: [t],
        reachTrainHits: [t],
        labelStationId: "EMBR",
        circleStationId: "EMBR",
      }),
    ).toEqual({ kind: "trains", trains: [t] });
    expect(
      resolveMapTap({
        directTrainHits: [],
        reachTrainHits: [t],
        labelStationId: "PHIL",
        circleStationId: null,
      }),
    ).toEqual({ kind: "station", stationId: "PHIL" });
    expect(
      resolveMapTap({
        directTrainHits: [],
        reachTrainHits: [t],
        labelStationId: null,
        circleStationId: "PHIL",
      }),
    ).toEqual({ kind: "trains", trains: [t] });
    expect(
      resolveMapTap({
        directTrainHits: [],
        reachTrainHits: [],
        labelStationId: null,
        circleStationId: "PHIL",
      }),
    ).toEqual({ kind: "station", stationId: "PHIL" });
    expect(
      resolveMapTap({
        directTrainHits: [],
        reachTrainHits: [],
        labelStationId: null,
        circleStationId: null,
      }),
    ).toEqual({ kind: "empty" });
  });

  it("adds a station selection ring layer only when selectedStationId is set", () => {
    const unselected = buildMapStyle("dark", "http://localhost:3000", state);
    expect(unselected.layers.some((l) => l.id === "bart-station-selected")).toBe(false);

    const selected = buildMapStyle("dark", "http://localhost:3000", {
      ...state,
      selectedStationId: "PHIL",
    });
    expect(selected.layers.some((l) => l.id === "bart-station-selected")).toBe(true);
  });
});
