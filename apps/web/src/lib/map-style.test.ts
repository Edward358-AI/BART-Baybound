import type { Disruption } from "@tidebound/bart-math";
import { DARK_TOKENS, LIGHT_LINE_COLORS, LIGHT_TOKENS } from "@tidebound/bart-ui";
import { describe, expect, it } from "vitest";

import { getOrderedStationsForLine } from "./bart-timetable";
import {
  buildMapStyle,
  buildTrainsGeoJson,
  calloutImageId,
  DELAY_BADGE_MIN_ZOOM,
  delayRingImageId,
  deriveMapSyncHighlight,
  parseCalloutImageId,
  parseDelayRingImageId,
  parseTrainIconId,
  resolveMapTap,
  SYNC_HIGHLIGHT_COLORS,
  trainArrowOffset,
  trainIconId,
  trainIconSize,
  trainsAtPoint,
} from "./map-style";
import type { SyncSession } from "./types";

const state = { trains: [], activeLineIds: [], selectedTripId: null, followedTripId: null };
const TRAIN_LAYERS = ["bart-trains", "bart-trains-top"];
/** Symbol layers whose images (arrows, chips, badges) the canvas draws itself. */
const CANVAS_IMAGE_LAYERS = [
  ...TRAIN_LAYERS,
  "bart-disruption-chips",
  "bart-train-delays",
  "bart-train-delay-rings",
  "bart-elevator-badges",
  "bart-sync-station-labels",
  "bart-sync-train-labels",
];

describe("buildMapStyle", () => {
  for (const theme of ["dark", "light"] as const) {
    const style = buildMapStyle(theme, "http://localhost:3000", state);

    it(`${theme}: needs no sprite and draws every label in sentence-case Manrope`, () => {
      for (const layer of style.layers) {
        if (layer.type !== "symbol") continue;
        if (!CANVAS_IMAGE_LAYERS.includes(layer.id)) {
          expect(layer.layout?.["icon-image"], layer.id).toBeUndefined();
        }
        expect(layer.layout?.["text-transform"], layer.id).toBeUndefined();
        if (layer.layout?.["text-field"] === undefined) continue;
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

  it("puts disruption chips after labels and marked stretches last, and trains still win", () => {
    const t = train("t1", 100, 100, 0);
    const none = {
      directTrainHits: [],
      reachTrainHits: [],
      labelStationId: null,
      circleStationId: null,
    };
    const chip = { kind: "disruption", disruptionId: "chip" };
    expect(resolveMapTap({ ...none, directTrainHits: [t], chipDisruptionId: "chip" })).toEqual({
      kind: "trains",
      trains: [t],
    });
    expect(resolveMapTap({ ...none, labelStationId: "PHIL", chipDisruptionId: "chip" })).toEqual({
      kind: "station",
      stationId: "PHIL",
    });
    expect(
      resolveMapTap({
        ...none,
        reachTrainHits: [t],
        chipDisruptionId: "chip",
        circleStationId: "PHIL",
      }),
    ).toEqual(chip);
    expect(resolveMapTap({ ...none, reachTrainHits: [t], stretchDisruptionId: "stretch" })).toEqual(
      { kind: "trains", trains: [t] },
    );
    expect(
      resolveMapTap({ ...none, circleStationId: "PHIL", stretchDisruptionId: "stretch" }),
    ).toEqual({ kind: "station", stationId: "PHIL" });
    expect(resolveMapTap({ ...none, stretchDisruptionId: "stretch" })).toEqual({
      kind: "disruption",
      disruptionId: "stretch",
    });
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

describe("disruptions on the map", () => {
  const origin = "http://localhost:3000";
  const red = getOrderedStationsForLine("red").stations.map((s) => s.id);
  const closure: Disruption = {
    id: "closed|red",
    kind: "no-service",
    cause: "schedule",
    lineId: "red",
    directionId: null,
    stationIds: red.slice(-3),
    alertIds: [],
    sinceMs: 0,
  };
  const delay: Disruption = {
    ...closure,
    id: "delayed|red",
    kind: "delayed",
    cause: "late-trains",
    stationIds: red.slice(0, 3),
    delaySec: 600,
  };
  const layer = (style: ReturnType<typeof buildMapStyle>, id: string) => {
    const found = style.layers.find((l) => l.id === id);
    if (!found) throw new Error(`${id} missing`);
    return found;
  };

  it("glows under the lines, ghosts and chips over them, and badges under the trains", () => {
    const ids = buildMapStyle("dark", origin, state).layers.map((l) => l.id);
    const at = (id: string) => ids.indexOf(id);
    for (const id of [
      "bart-disruption-glow",
      "bart-disruption-ghost",
      "bart-disruption-chips",
      "bart-train-delays",
      "bart-train-delay-rings",
      "bart-elevator-badges",
    ]) {
      expect(at(id), id).toBeGreaterThan(-1);
    }
    expect(at("bart-disruption-glow")).toBeLessThan(at("bart-lines"));
    expect(at("bart-disruption-ghost")).toBeGreaterThan(at("bart-lines"));
    expect(at("bart-disruption-chips")).toBeGreaterThan(at("bart-disruption-ghost"));
    expect(at("bart-disruption-chips")).toBeGreaterThan(at("bart-station-labels"));
    expect(at("bart-disruption-chips")).toBeLessThan(at("bart-trains"));
    expect(at("bart-elevator-badges")).toBeGreaterThan(at("bart-stations"));
    expect(at("bart-train-delays")).toBeLessThan(at("bart-trains"));
    expect(at("bart-train-delay-rings")).toBeLessThan(at("bart-trains"));
  });

  it("cuts a closed stretch out of the solid line and draws it as the ghost", () => {
    const style = buildMapStyle("dark", origin, { ...state, disruptions: [closure, delay] });
    const lines = style.sources["bart-lines"];
    if (lines?.type !== "geojson" || typeof lines.data !== "object") throw new Error("bart-lines");
    const features = (lines.data as { features: Array<{ properties: { closedBy?: string } }> })
      .features;
    expect(features.some((f) => f.properties.closedBy === closure.id)).toBe(true);
    expect(features.some((f) => f.properties.closedBy === delay.id)).toBe(false);
    const solidLines = layer(style, "bart-lines");
    if (solidLines.type !== "line") throw new Error("bart-lines");
    expect(JSON.stringify(solidLines.filter)).toContain("closedBy");
    const ghost = layer(style, "bart-disruption-ghost");
    if (ghost.type !== "line") throw new Error("ghost");
    expect(JSON.stringify(ghost.filter)).toContain("closedBy");
    expect(ghost.paint?.["line-dasharray"]).toBeDefined();
  });

  it("hides chips on lines a filter leaves out", () => {
    const chips = (activeLineIds: string[]) => {
      const l = layer(
        buildMapStyle("dark", origin, { ...state, activeLineIds, disruptions: [delay] }),
        "bart-disruption-chips",
      );
      if (l.type !== "symbol") throw new Error("chips");
      return l;
    };
    expect(JSON.stringify(chips([]).filter)).not.toContain("yellow");
    expect(JSON.stringify(chips(["yellow"]).filter)).toContain('["literal",["yellow"]]');
  });

  it("puts elevator badges only on stations with an elevator alert, and never hides them", () => {
    const style = buildMapStyle("dark", origin, { ...state, elevatorStationIds: ["12TH"] });
    const badges = layer(style, "bart-elevator-badges");
    if (badges.type !== "symbol") throw new Error("badges");
    expect(JSON.stringify(badges.filter)).toContain("12TH");
    expect(badges.layout?.["icon-allow-overlap"]).toBe(true);
  });

  it("gives minutes badges only to live trains running 3 or more minutes late", () => {
    const base = {
      routeId: "yellow",
      lineId: "yellow",
      headsign: "Antioch",
      directionId: 0 as const,
      lat: 37.8,
      lng: -122.27,
      bearingDeg: 45,
      status: "IN_TRANSIT" as const,
      previousStationId: "12TH",
      nextStationId: "19TH",
      nextPlatformStopId: "19TH_1",
      nextPlatformCode: "1",
      progress: 0.5,
      etaNextSec: 60,
      approximate: true as const,
      cars: 8,
      upcomingStops: [],
    };
    const data = buildTrainsGeoJson("dark", {
      ...state,
      trains: [
        { ...base, tripId: "late", delaySec: 720, realtime: true },
        { ...base, tripId: "ontime", delaySec: 60, realtime: true },
        { ...base, tripId: "scheduled", delaySec: 720, realtime: false },
      ],
    });
    const delays = Object.fromEntries(
      data.features.map((f) => [f.properties.tripId, (f.properties as { delay?: string }).delay]),
    );
    expect(delays).toEqual({ late: "+12", ontime: undefined, scheduled: undefined });
  });

  it("keeps tiered delay rings at all zooms, unveils sorted 4-way +N badges at DELAY_BADGE_MIN_ZOOM, and sorts disruption chips", () => {
    const style = buildMapStyle("dark", origin, state);
    const delaysLayer = layer(style, "bart-train-delays");
    if (delaysLayer.type !== "symbol") throw new Error("delays");
    expect(delaysLayer.minzoom).toBe(DELAY_BADGE_MIN_ZOOM);
    expect(delaysLayer.layout?.["text-variable-anchor"]).toEqual([
      "left",
      "right",
      "top",
      "bottom",
    ]);
    expect(JSON.stringify(delaysLayer.layout?.["symbol-sort-key"])).toContain("delaySortKey");

    const ringsLayer = layer(style, "bart-train-delay-rings");
    if (ringsLayer.type !== "symbol") throw new Error("rings");
    expect(ringsLayer.maxzoom).toBeUndefined();
    expect(ringsLayer.paint?.["icon-opacity"]).toBeDefined();

    const chipsLayer = layer(style, "bart-disruption-chips");
    if (chipsLayer.type !== "symbol") throw new Error("chips");
    expect(JSON.stringify(chipsLayer.layout?.["symbol-sort-key"])).toContain("sortKey");

    expect(parseCalloutImageId(calloutImageId("#161A20", "#38414E", "top-left"))).toEqual({
      fill: "#161A20",
      stroke: "#38414E",
      corner: "top-left",
    });
    expect(parseCalloutImageId("callout:#161A20:#38414E:invalid")).toBeNull();
    expect(parseDelayRingImageId(delayRingImageId("#A88BFF", 2))).toEqual({
      color: "#A88BFF",
      tier: 2,
    });
    expect(parseDelayRingImageId("delay-ring:#A88BFF:9")).toBeNull();

    const base = {
      routeId: "yellow",
      lineId: "yellow",
      headsign: "Antioch",
      directionId: 0 as const,
      lat: 37.8,
      lng: -122.27,
      bearingDeg: 45,
      status: "IN_TRANSIT" as const,
      previousStationId: "12TH",
      nextStationId: "19TH",
      nextPlatformStopId: "19TH_1",
      nextPlatformCode: "1",
      progress: 0.5,
      etaNextSec: 60,
      approximate: true as const,
      cars: 8,
      upcomingStops: [],
    };
    const data = buildTrainsGeoJson("dark", {
      ...state,
      trains: [
        { ...base, tripId: "t1", delaySec: 240, realtime: true },
        { ...base, tripId: "t2", delaySec: 420, realtime: true },
        { ...base, tripId: "t3", delaySec: 720, realtime: true },
        { ...base, tripId: "ok", delaySec: 60, realtime: true },
      ],
    });
    const tiers = Object.fromEntries(
      data.features.map((f) => [
        f.properties.tripId,
        parseDelayRingImageId((f.properties as { delayRing?: string }).delayRing ?? "")?.tier,
      ]),
    );
    expect(tiers).toEqual({ t1: 1, t2: 2, t3: 3, ok: undefined });

    const sortKeys = Object.fromEntries(
      data.features.map((f) => [
        f.properties.tripId,
        (f.properties as { delaySortKey?: number }).delaySortKey,
      ]),
    );
    expect(sortKeys).toEqual({ t1: -240, t2: -420, t3: -720, ok: undefined });
    expect(sortKeys.t3!).toBeLessThan(sortKeys.t2!);
    expect(sortKeys.t2!).toBeLessThan(sortKeys.t1!);
  });

  it("badges held trains with Held (+Nm), critical tier-3 ring, and top sort priority", () => {
    const base = {
      routeId: "yellow",
      lineId: "yellow",
      headsign: "Antioch",
      directionId: 0 as const,
      lat: 37.8,
      lng: -122.27,
      bearingDeg: 45,
      status: "IN_TRANSIT" as const,
      previousStationId: "12TH",
      nextStationId: "19TH",
      nextPlatformStopId: "19TH_1",
      nextPlatformCode: "1",
      progress: 0.5,
      etaNextSec: 60,
      approximate: true as const,
      cars: 8,
      upcomingStops: [],
    };
    const data = buildTrainsGeoJson("dark", {
      ...state,
      trains: [
        { ...base, tripId: "held", delaySec: 120, heldSec: 300, realtime: true },
        { ...base, tripId: "late", delaySec: 720, realtime: true },
      ],
    });
    const heldFeat = data.features.find((f) => f.properties.tripId === "held")!;
    const lateFeat = data.features.find((f) => f.properties.tripId === "late")!;
    expect(heldFeat.properties).toMatchObject({
      delay: "Held (+5m)",
      held: true,
      delayRing: delayRingImageId(DARK_TOKENS.signalCritical, 3),
    });
    expect((heldFeat.properties as { delaySortKey: number }).delaySortKey).toBeLessThan(
      (lateFeat.properties as { delaySortKey: number }).delaySortKey,
    );

    const style = buildMapStyle("dark", origin, state);
    const delaysLayer = layer(style, "bart-train-delays");
    if (delaysLayer.type !== "symbol") throw new Error("delays");
    expect(JSON.stringify(delaysLayer.layout?.["icon-image"])).toContain(
      DARK_TOKENS.signalCritical,
    );
    expect(JSON.stringify(delaysLayer.paint?.["text-color"])).toContain(DARK_TOKENS.signalCritical);
  });

  it("derives cyan self and magenta friend highlights for boarded trains and unboarded origins", () => {
    const syncSession: SyncSession = {
      code: "AB12CD",
      createdAtMs: 1_000,
      updatedAtMs: 2_000,
      expiresAtMs: 15_000_000,
      hostRiderId: "rider-1",
      isLocked: false,
      revision: 3,
      padding: { minMinutes: 5, maxMinutes: 8 },
      status: "SYNC_OK",
      itinerary: null,
      lastSnapshotVersion: 1,
      lastBreakReasons: [],
      riders: [
        {
          id: "rider-1",
          label: "Edward",
          origin: "DUBL",
          joinedAtMs: 1_000,
          progress: "BOARDED",
          boardedTripId: "trip-self",
        },
        {
          id: "rider-2",
          label: "John",
          origin: "HAYW",
          joinedAtMs: 1_100,
          progress: "BOARDED",
          boardedTripId: "trip-friend",
        },
        {
          id: "rider-3",
          label: "Maya",
          origin: "19TH",
          joinedAtMs: 1_200,
          progress: "WAITING",
        },
        {
          id: "rider-4",
          label: "Sam",
          origin: "EMBR",
          joinedAtMs: 1_300,
          progress: "ARRIVED",
        },
      ],
    };

    const highlight = deriveMapSyncHighlight(syncSession, "rider-1");
    expect(highlight).toEqual({
      trains: [
        { tripId: "trip-self", role: "self", label: "You" },
        { tripId: "trip-friend", role: "friend", label: "John" },
      ],
      stations: [{ stationId: "19TH", role: "friend", label: "Maya" }],
    });

    const baseTrain = {
      routeId: "blue",
      lineId: "blue",
      headsign: "Daly City",
      directionId: 0 as const,
      lat: 37.7,
      lng: -122.1,
      bearingDeg: 270,
      status: "IN_TRANSIT" as const,
      previousStationId: "DUBL",
      nextStationId: "WDUB",
      nextPlatformStopId: "WDUB_2",
      nextPlatformCode: "2",
      progress: 0.4,
      delaySec: 0,
      etaNextSec: 90,
      realtime: true,
      approximate: true as const,
      cars: 6,
      upcomingStops: [],
    };
    const trainsGeo = buildTrainsGeoJson("dark", {
      ...state,
      syncHighlight: highlight,
      trains: [
        { ...baseTrain, tripId: "trip-self" },
        { ...baseTrain, tripId: "trip-friend" },
      ],
    });
    const selfFeature = trainsGeo.features.find((f) => f.properties.tripId === "trip-self")!;
    const friendFeature = trainsGeo.features.find((f) => f.properties.tripId === "trip-friend")!;
    expect(selfFeature.properties.top).toBe(true);
    expect(selfFeature.properties.syncLabel).toBe("You");
    expect(selfFeature.properties.icon).toBe(
      `train:${SYNC_HIGHLIGHT_COLORS.dark.self}:${DARK_TOKENS.bg}`,
    );
    expect(friendFeature.properties.top).toBe(true);
    expect(friendFeature.properties.syncLabel).toBe("John");
    expect(friendFeature.properties.icon).toBe(
      `train:${SYNC_HIGHLIGHT_COLORS.dark.friend}:${DARK_TOKENS.bg}`,
    );

    const styled = buildMapStyle("dark", "http://localhost:3000", {
      ...state,
      syncHighlight: highlight,
      trains: [
        { ...baseTrain, tripId: "trip-self" },
        { ...baseTrain, tripId: "trip-friend" },
      ],
    });
    const layerIds = styled.layers.map((l) => l.id);
    expect(layerIds).toContain("bart-sync-stations-ring");
    expect(layerIds).toContain("bart-sync-station-labels");
    expect(layerIds).toContain("bart-sync-train-labels");
    expect(layerIds.slice(-2)).toEqual(TRAIN_LAYERS);
  });
});
