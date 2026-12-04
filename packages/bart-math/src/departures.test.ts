import { describe, expect, it } from "vitest";

import { deriveScheduledDepartures } from "./departures";
import { createSyntheticData, SYNTHETIC_WEEKDAY } from "./test-fixtures";
import { EMPTY_OVERLAY } from "./types";

describe("deriveScheduledDepartures (synthetic fixtures)", () => {
  const data = createSyntheticData();
  // 08:00 at Daly City: Yellow and Blue trains start here, and other trains end here.
  const now = { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 28800 };

  it("lists timetable departures in time order and leaves out trains ending here", () => {
    const deps = deriveScheduledDepartures(data, EMPTY_OVERLAY, { stationId: "DALY", now });
    expect(deps.length).toBeGreaterThan(0);
    expect(deps.length).toBeLessThanOrEqual(12);
    for (const [i, d] of deps.entries()) {
      expect(d.departureSec).toBe(d.scheduledDepartureSec);
      expect(d.departureSec).toBeGreaterThanOrEqual(now.timeSec);
      expect(d.departureSec).toBeLessThanOrEqual(now.timeSec + 2 * 3600);
      expect(d.destinationStationId).not.toBe("DALY");
      expect(d.realtime).toBe(false);
      if (i > 0) expect(d.departureSec).toBeGreaterThanOrEqual(deps[i - 1]!.departureSec);
    }
    expect(deps.map((d) => d.tripId)).toContain("Y-N-B1");
  });

  it("shifts delayed trips, drops canceled ones, and filters by line", () => {
    const overlay = {
      trips: {
        "Y-N-B1": { tripId: "Y-N-B1", delaySec: 300 },
        "Y-N-B2": { tripId: "Y-N-B2", canceled: true },
      },
    };
    const deps = deriveScheduledDepartures(data, overlay, { stationId: "DALY", now });
    const b1 = deps.find((d) => d.tripId === "Y-N-B1")!;
    expect(b1.delaySec).toBe(300);
    expect(b1.departureSec).toBe(b1.scheduledDepartureSec + 300);
    expect(b1.realtime).toBe(true);
    expect(deps.some((d) => d.tripId === "Y-N-B2")).toBe(false);

    const blue = deriveScheduledDepartures(data, overlay, {
      stationId: "DALY",
      now,
      lineIds: ["blue"],
    });
    expect(blue.length).toBeGreaterThan(0);
    expect(blue.every((d) => d.lineId === "blue")).toBe(true);
  });

  it("marks departures from unmatched platforms as not live", () => {
    const overlay = {
      trips: { "Y-N-B1": { tripId: "Y-N-B1", delaySec: 60 } },
      unmatchedStopIds: ["M90-2"],
    };
    const deps = deriveScheduledDepartures(data, overlay, { stationId: "DALY", now });
    expect(deps.find((d) => d.tripId === "Y-N-B1")!.realtime).toBe(false);
  });

  it("uses the last non-skipped stop as destination when the final stop is skipped", () => {
    // Y-S-04 runs ROCK -> MCAR -> 19TH -> WOAK -> EMBR -> DALY; skip DALY (M90-1).
    const overlay = {
      trips: {
        "Y-S-04": {
          tripId: "Y-S-04",
          stopTimeUpdates: [{ stopId: "M90-1", skipped: true }],
        },
      },
    };
    const atEmbr = deriveScheduledDepartures(data, overlay, {
      stationId: "EMBR",
      now: { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 28_000 },
    });
    expect(atEmbr.some((d) => d.tripId === "Y-S-04")).toBe(false);

    const atWoak = deriveScheduledDepartures(data, overlay, {
      stationId: "WOAK",
      now: { serviceDate: SYNTHETIC_WEEKDAY, timeSec: 28_000 },
    });
    const trip = atWoak.find((d) => d.tripId === "Y-S-04")!;
    expect(trip.destinationStationId).toBe("EMBR");
  });
});
