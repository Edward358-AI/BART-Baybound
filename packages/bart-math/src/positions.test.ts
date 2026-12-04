import { describe, expect, it } from "vitest";

import { deriveTrainPosition, deriveTrainPositions, deriveUpcomingStops } from "./positions";
import { isServiceActiveOnDate, shiftGtfsDate } from "./time";
import {
  createSyntheticData,
  findActiveServiceDate,
  getRealBartStaticData,
  SYNTHETIC_WEEKDAY,
} from "./test-fixtures";
import { EMPTY_OVERLAY } from "./types";

describe("deriveTrainPositions (synthetic fixtures)", () => {
  const data = createSyntheticData();

  it("returns AT_STATION at stop times and omits inactive or canceled trips", () => {
    // Y-S-04 leaves ROCK at 28800 (08:00), reaches EMBR at 30120, DALY at 30900
    const before = deriveTrainPosition(data, EMPTY_OVERLAY, "Y-S-04", {
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28799,
    });
    expect(before).toBeNull();

    const atRock = deriveTrainPosition(data, EMPTY_OVERLAY, "Y-S-04", {
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800,
    });
    expect(atRock).not.toBeNull();
    expect(atRock!.status).toBe("AT_STATION");
    expect(atRock!.nextStationId).toBe("ROCK");
    expect(atRock!.progress).toBe(0);
    expect(atRock!.approximate).toBe(true);

    const after = deriveTrainPosition(data, EMPTY_OVERLAY, "Y-S-04", {
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 30901,
    });
    expect(after).toBeNull();

    const canceledOverlay = {
      trips: { "Y-S-04": { tripId: "Y-S-04", canceled: true } },
    };
    expect(
      deriveTrainPosition(data, canceledOverlay, "Y-S-04", {
        serviceDate: SYNTHETIC_WEEKDAY,
        timeSec: 29000,
      }),
    ).toBeNull();
  });

  it("interpolates IN_TRANSIT trains along the curved GTFS shape and reflects delays", () => {
    // B-W-04 leaves BAYF at 30120 (28800+1320) and reaches WOAK at 31080 (28800+2280).
    // Shape shp_11 bends through (37.78, -122.22) halfway between BAYF (37.697, -122.1265) and WOAK (37.8049, -122.2951).
    // Straight-line midpoint would be (37.75095, -122.2108); the curved shape passes north of 37.77!
    const midClock = { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 30600 }; // exact 50% between 30120 and 31080
    const onTime = deriveTrainPosition(data, EMPTY_OVERLAY, "B-W-04", midClock)!;
    expect(onTime.status).toBe("IN_TRANSIT");
    expect(onTime.previousStationId).toBe("BAYF");
    expect(onTime.nextStationId).toBe("WOAK");
    expect(onTime.progress).toBeCloseTo(0.5, 5);
    expect(onTime.lat).toBeGreaterThan(37.76);
    expect(onTime.bearingDeg).toBeGreaterThanOrEqual(0);
    expect(onTime.bearingDeg).toBeLessThan(360);

    // Apply a 300s (5-minute) delay: at 30600, train is only 180s past delayed BAYF departure (30420)
    const delayed = deriveTrainPosition(
      data,
      { trips: { "B-W-04": { tripId: "B-W-04", delaySec: 300 } } },
      "B-W-04",
      midClock,
    )!;
    expect(delayed.progress).toBeCloseTo(180 / 960, 5);
    expect(delayed.delaySec).toBe(300);
    expect(delayed.realtime).toBe(true);
    expect(delayed.lat).toBeLessThan(onTime.lat);
  });

  it("filters active trains by lineId", () => {
    const all = deriveTrainPositions(data, EMPTY_OVERLAY, {
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 30600,
    });
    const yellowOnly = deriveTrainPositions(
      data,
      EMPTY_OVERLAY,
      { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 30600 },
      { lineId: "yellow" },
    );
    expect(all.length).toBeGreaterThan(yellowOnly.length);
    expect(yellowOnly.length).toBeGreaterThan(0);
    expect(yellowOnly.every((t) => t.lineId === "yellow")).toBe(true);
  });

  it("derives upcoming stops with delays, skipped flags, and null when inactive or canceled", () => {
    const midClock = { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 29000 };
    const stops = deriveUpcomingStops(data, EMPTY_OVERLAY, "Y-S-04", midClock);
    expect(stops).not.toBeNull();
    expect(stops!.map((s) => s.stationId)).toEqual(["MCAR", "19TH", "WOAK", "EMBR", "DALY"]);
    expect(stops![0]!.skipped).toBe(false);

    const delayed = deriveUpcomingStops(
      data,
      {
        trips: {
          "Y-S-04": {
            tripId: "Y-S-04",
            delaySec: 180,
            stopTimeUpdates: [{ stopId: stops![0]!.platformStopId, skipped: true }],
          },
        },
      },
      "Y-S-04",
      midClock,
    );
    expect(delayed).not.toBeNull();
    expect(delayed![0]).toMatchObject({ stationId: "MCAR", skipped: true });
    expect(delayed![2]).toMatchObject({ stationId: "WOAK", delaySec: 180, skipped: false });

    expect(
      deriveUpcomingStops(
        data,
        { trips: { "Y-S-04": { tripId: "Y-S-04", canceled: true } } },
        "Y-S-04",
        midClock,
      ),
    ).toBeNull();
    expect(
      deriveUpcomingStops(data, EMPTY_OVERLAY, "Y-S-04", {
        serviceDate: SYNTHETIC_WEEKDAY,
        timeSec: 30901,
      }),
    ).toBeNull();
  });
});

describe("deriveTrainPositions unmatched platforms", () => {
  const data = createSyntheticData();

  it("marks a train at or next to an unmatched platform as not live", () => {
    // B-W-04 runs BAYF (A50-1) -> WOAK (M10-1) between 30120 and 31080.
    const clock = { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 30600 };
    const live = { trips: { "B-W-04": { tripId: "B-W-04", delaySec: 0 } } };
    expect(deriveTrainPosition(data, live, "B-W-04", clock)!.realtime).toBe(true);
    const nextToUnmatched = { ...live, unmatchedStopIds: ["M10-1"] };
    expect(deriveTrainPosition(data, nextToUnmatched, "B-W-04", clock)!.realtime).toBe(false);
    const elsewhere = { ...live, unmatchedStopIds: ["M90-1"] };
    expect(deriveTrainPosition(data, elsewhere, "B-W-04", clock)!.realtime).toBe(true);
  });

  it("hides unconfirmed trips on realtime lines when hideUnconfirmedRealtime is true, keeping unmatched and empty-overlay fallbacks", () => {
    const clock = { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 30600 };
    const baseline = deriveTrainPositions(data, EMPTY_OVERLAY, clock);
    expect(baseline.length).toBeGreaterThan(2);

    // Empty overlay still falls back to the full timetable even with hideUnconfirmedRealtime
    const emptyFallback = deriveTrainPositions(data, EMPTY_OVERLAY, clock, {
      hideUnconfirmedRealtime: true,
    });
    expect(emptyFallback.map((t) => t.tripId)).toEqual(baseline.map((t) => t.tripId));

    // When live GTFS-RT has at least one trip, unconfirmed trips on realtime lines disappear
    const liveOverlay = { trips: { "B-W-04": { tripId: "B-W-04", delaySec: 0 } } };
    const filtered = deriveTrainPositions(data, liveOverlay, clock, {
      hideUnconfirmedRealtime: true,
    });
    expect(filtered.map((t) => t.tripId)).toEqual(["B-W-04"]);

    // An unconfirmed trip currently touching an unmatched stop stays visible as scheduled
    const yAtClock = baseline.find((t) => t.lineId === "yellow")!;
    const withUnmatched = {
      ...liveOverlay,
      unmatchedStopIds: [yAtClock.nextPlatformStopId],
    };
    const keptWithUnmatched = deriveTrainPositions(data, withUnmatched, clock, {
      hideUnconfirmedRealtime: true,
    });
    expect(keptWithUnmatched.some((t) => t.tripId === yAtClock.tripId && !t.realtime)).toBe(true);
  });

  it("uses each trip's final non-skipped station name as headsign", () => {
    // Y-S-04 fixture headsign is "SFO / SF / Daly City" and terminates at DALY ("Daly City")
    const pos = deriveTrainPosition(data, EMPTY_OVERLAY, "Y-S-04", {
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 29000,
    })!;
    expect(pos.headsign).toBe("Daly City");

    // Skipping DALY (M90-1) makes EMBR ("Embarcadero") the final non-skipped stop
    const shortTurned = deriveTrainPosition(
      data,
      {
        trips: {
          "Y-S-04": {
            tripId: "Y-S-04",
            stopTimeUpdates: [{ stopId: "M90-1", skipped: true }],
          },
        },
      },
      "Y-S-04",
      { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 29000 },
    )!;
    expect(shortTurned.headsign).toBe("Embarcadero");
  });
});

describe("deriveTrainPositions (real BART dataset invariants)", () => {
  const realData = getRealBartStaticData();
  const serviceDate = findActiveServiceDate(realData);

  it("derives valid Bay Area positions during weekday morning peak", () => {
    const trains = deriveTrainPositions(realData, EMPTY_OVERLAY, {
      serviceDate,
      timeSec: 8 * 3600 + 30 * 60,
    });
    expect(trains.length).toBeGreaterThanOrEqual(20);
    expect(trains.length).toBeLessThanOrEqual(120);

    const stationByStopId = new Map<string, string>();
    for (const s of realData.stations) {
      for (const p of s.platforms) {
        stationByStopId.set(p.stopId, s.name);
      }
    }
    const tripById = new Map(realData.timetable.trips.map((t) => [t.id, t]));

    for (const train of trains) {
      expect(Number.isFinite(train.lat)).toBe(true);
      expect(Number.isFinite(train.lng)).toBe(true);
      expect(train.lat).toBeGreaterThan(37.3);
      expect(train.lat).toBeLessThan(38.1);
      expect(train.lng).toBeGreaterThan(-122.6);
      expect(train.lng).toBeLessThan(-121.6);
      expect(train.bearingDeg).toBeGreaterThanOrEqual(0);
      expect(train.bearingDeg).toBeLessThan(360);
      expect(train.progress).toBeGreaterThanOrEqual(0);
      expect(train.progress).toBeLessThanOrEqual(1);
      expect(train.approximate).toBe(true);

      const trip = tripById.get(train.tripId)!;
      const lastStopId =
        realData.timetable.platforms[trip.stopTimes[trip.stopTimes.length - 1]![0]]!;
      expect(train.headsign).toBe(stationByStopId.get(lastStopId));
      expect(train.headsign).not.toContain(" / SF / ");
    }

    // With one live trip in overlay, hideUnconfirmedRealtime omits unconfirmed realtime-line trips
    // while keeping non-realtime lines (e.g. Grey / OAK).
    const liveYellow = trains.find((t) => t.lineId === "yellow")!;
    const liveOnly = deriveTrainPositions(
      realData,
      { trips: { [liveYellow.tripId]: { tripId: liveYellow.tripId, delaySec: 0 } } },
      { serviceDate, timeSec: 8 * 3600 + 30 * 60 },
      { hideUnconfirmedRealtime: true },
    );
    expect(liveOnly.some((t) => t.tripId === liveYellow.tripId && t.realtime)).toBe(true);
    expect(liveOnly.some((t) => t.lineId === "grey" && !t.realtime)).toBe(true);
    expect(liveOnly.every((t) => t.realtime || t.lineId === "grey")).toBe(true);
  });

  it("handles trips extending past their GTFS shape (Yellow -> MLBR) via linear fallback", () => {
    // Dynamically locate a route "1" trip whose last stop is MLBR (where 001A_shp ends at SFIA)
    const mlbrPlatIndices = new Set(
      realData.stations
        .find((s) => s.id === "MLBR")!
        .platforms.map((p) => realData.timetable.platforms.indexOf(p.stopId)),
    );
    const activeCalIds = new Set(Object.keys(realData.timetable.services));
    const lateYellow = realData.timetable.trips.find(
      (t) =>
        t.routeId === "1" &&
        activeCalIds.has(t.serviceId) &&
        mlbrPlatIndices.has(t.stopTimes[t.stopTimes.length - 1]![0]),
    );
    expect(lateYellow).toBeDefined();

    // Find a date where that specific trip runs
    const cal = realData.timetable.services[lateYellow!.serviceId]!;
    let validDate = cal.added[0] ?? cal.startDate;
    for (let d = 0; d < 14; d++) {
      const cand = shiftGtfsDate(cal.startDate, d);
      if (isServiceActiveOnDate(cal, cand)) {
        validDate = cand;
        break;
      }
    }

    const lastIdx = lateYellow!.stopTimes.length - 1;
    const depPrev = lateYellow!.stopTimes[lastIdx - 1]![2];
    const arrMlbr = lateYellow!.stopTimes[lastIdx]![1];
    const midTime = Math.floor((depPrev + arrMlbr) / 2);

    const pos = deriveTrainPosition(realData, EMPTY_OVERLAY, lateYellow!.id, {
      serviceDate: validDate,
      timeSec: midTime,
    });
    expect(pos).not.toBeNull();
    expect(pos!.nextStationId).toBe("MLBR");
    expect(pos!.status).toBe("IN_TRANSIT");
    expect(Number.isFinite(pos!.lat)).toBe(true);
    expect(Number.isFinite(pos!.lng)).toBe(true);
    expect(pos!.progress).toBeGreaterThan(0);
    expect(pos!.progress).toBeLessThan(1);
  });

  it("falls back to the route's longest shape when a trip's GTFS shapeId is missing", () => {
    // Synthetic check: cloning B-W-04 without shapeId still follows curved route 11 shape shp_11
    const base = createSyntheticData();
    const bwTrip = base.timetable.trips.find((t) => t.id === "B-W-04")!;
    const modData = {
      ...base,
      timetable: {
        ...base.timetable,
        trips: [
          ...base.timetable.trips,
          { ...bwTrip, id: "B-W-04-NOSHAPE", shapeId: undefined },
        ],
      },
    };
    const pos = deriveTrainPosition(modData, EMPTY_OVERLAY, "B-W-04-NOSHAPE", {
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 30600,
    });
    expect(pos).not.toBeNull();
    // Same curved midpoint as B-W-04 (straight-line chord midpoint would be ~37.75095)
    expect(pos!.lat).toBeGreaterThan(37.76);
  });

  it("returns upcomingStops while a train dwells at its first station between arrivalSec and departureSec", () => {
    const base = createSyntheticData();
    const orig = base.timetable.trips.find((t) => t.id === "Y-S-04")!;
    const first = orig.stopTimes[0]!;
    const dwellingTrip = {
      ...orig,
      id: "Y-S-04-DWELL",
      stopTimes: [[first[0], first[1] - 120, first[2]] as [number, number, number], ...orig.stopTimes.slice(1)],
    };
    const modData = {
      ...base,
      timetable: { ...base.timetable, trips: [...base.timetable.trips, dwellingTrip] },
    };
    const dwellClock = { serviceDate: SYNTHETIC_WEEKDAY, timeSec: first[1] - 60 };
    expect(deriveTrainPosition(modData, EMPTY_OVERLAY, "Y-S-04-DWELL", dwellClock)).not.toBeNull();
    const stops = deriveUpcomingStops(modData, EMPTY_OVERLAY, "Y-S-04-DWELL", dwellClock);
    expect(stops).not.toBeNull();
    expect(stops!.length).toBe(orig.stopTimes.length - 1);
  });

  it("reflects held departureDelaySec on AT_STATION trains while keeping scheduled layovers at 0", () => {
    const data = createSyntheticData();
    // Y-S-04 arrives/departs ROCK at 28800; when departure slips +300s (held at platform), delaySec is 300.
    const normal = deriveTrainPosition(data, EMPTY_OVERLAY, "Y-S-04", {
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800,
    })!;
    expect(normal.status).toBe("AT_STATION");
    expect(normal.delaySec).toBe(0);

    const heldAtPlatform = deriveTrainPosition(
      data,
      {
        trips: {
          "Y-S-04": {
            tripId: "Y-S-04",
            stopTimeUpdates: [{ stopIndex: 0, arrivalDelaySec: 0, departureDelaySec: 300 }],
          },
        },
      },
      "Y-S-04",
      { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 28950 },
    )!;
    expect(heldAtPlatform.status).toBe("AT_STATION");
    expect(heldAtPlatform.nextStationId).toBe("ROCK");
    expect(heldAtPlatform.delaySec).toBe(300);
  });
});
