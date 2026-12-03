import { transfers } from "@tidebound/bart-data";
import { describe, expect, it } from "vitest";

import { planTrip, reevaluateTripItinerary } from "./planner";
import {
  createSyntheticData,
  findActiveServiceDate,
  getRealBartStaticData,
  SYNTHETIC_WEEKDAY,
} from "./test-fixtures";
import { EMPTY_OVERLAY } from "./types";

describe("planTrip (synthetic fixtures)", () => {
  const data = createSyntheticData();

  it("plans direct same-line trips in departAt and arriveBy modes", () => {
    // 08:00 = 28800. Yellow South departs ROCK every 15 min: 28800, 29700, 30600...
    const departResults = planTrip(data, EMPTY_OVERLAY, {
      origin: "ROCK",
      destination: "EMBR",
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800,
      mode: "departAt",
      maxResults: 2,
    });

    expect(departResults).toHaveLength(2);
    expect(departResults[0]!.transferCount).toBe(0);
    expect(departResults[0]!.departureSec).toBe(28800);
    expect(departResults[0]!.arrivalSec).toBe(28800 + 1320);
    expect(departResults[0]!.legs[0]!.lineId).toBe("yellow");
    expect(departResults[1]!.departureSec).toBe(29700);

    const arriveResults = planTrip(data, EMPTY_OVERLAY, {
      origin: "ROCK",
      destination: "EMBR",
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800 + 1320,
      mode: "arriveBy",
      maxResults: 2,
    });
    expect(arriveResults).toHaveLength(2);
    expect(arriveResults[0]!.arrivalSec).toBe(28800 + 1320);
    expect(arriveResults[0]!.departureSec).toBe(28800);
    expect(arriveResults[1]!.arrivalSec).toBe(27900 + 1320);
  });

  it("plans cross-line transfers using platform rules", () => {
    // RICH (Orange South 08:00 = 28800 -> MCAR 08:10 = 29400) -> Yellow South at MCAR (08:19 = 29940 -> EMBR 08:37 = 31020)
    const results = planTrip(data, EMPTY_OVERLAY, {
      origin: "RICH",
      destination: "EMBR",
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800,
      mode: "departAt",
      maxResults: 1,
    });

    expect(results).toHaveLength(1);
    const itin = results[0]!;
    expect(itin.transferCount).toBe(1);
    expect(itin.transfers[0]!.stationId).toBe("MCAR");
    expect(itin.transfers[0]!.minTransferSec).toBe(0);
    expect(itin.transfers[0]!.marginSec).toBeGreaterThanOrEqual(0);
    expect(itin.legs[0]!.lineId).toBe("orange");
    expect(itin.legs[1]!.lineId).toBe("yellow");
    expect(itin.arrivalSec).toBe(31020);
  });

  it("shifts times and reroutes onto the next connecting train when delays break a transfer", () => {
    // Small +200s delay on O-S-04 still catches the 29940 Yellow train at MCAR
    const smallOverlay = {
      trips: { "O-S-04": { tripId: "O-S-04", delaySec: 200 } },
    };
    const shifted = planTrip(data, smallOverlay, {
      origin: "RICH",
      destination: "EMBR",
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800,
      mode: "departAt",
      maxResults: 1,
    });
    expect(shifted).toHaveLength(1);
    expect(shifted[0]!.legs[0]!.tripId).toBe("O-S-04");
    expect(shifted[0]!.legs[0]!.departureSec).toBe(29000);
    expect(shifted[0]!.legs[0]!.departureDelaySec).toBe(200);
    expect(shifted[0]!.legs[1]!.departureSec).toBe(29940);

    // Larger +600s delay on O-S-04 misses Yellow 29940 at MCAR -> routes onto next on-time
    // O-S-05 (29700) + Yellow 30840 (rather than departing earlier on delayed O-S-04 for the same arrival).
    const bigOverlay = {
      trips: {
        "O-S-04": { tripId: "O-S-04", delaySec: 600 },
      },
    };
    const rerouted = planTrip(data, bigOverlay, {
      origin: "RICH",
      destination: "EMBR",
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800,
      mode: "departAt",
      maxResults: 1,
    });
    expect(rerouted).toHaveLength(1);
    const itin = rerouted[0]!;
    expect(itin.legs[0]!.tripId).toBe("O-S-05");
    expect(itin.legs[0]!.departureSec).toBe(29700);
    expect(itin.legs[1]!.departureSec).toBe(30840);
    expect(itin.transfers[0]!.marginSec).toBeGreaterThanOrEqual(0);

    // Original clean plan becomes invalid under the 600s delay overlay
    const clean = planTrip(data, EMPTY_OVERLAY, {
      origin: "RICH",
      destination: "EMBR",
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800,
      mode: "departAt",
      maxResults: 1,
    })[0]!;
    expect(reevaluateTripItinerary(data, bigOverlay, clean).valid).toBe(false);
  });

  it("skips canceled trips and handles edge inputs", () => {
    const overlay = {
      trips: {
        "Y-S-04": { tripId: "Y-S-04", canceled: true },
      },
    };
    const results = planTrip(data, overlay, {
      origin: "ROCK",
      destination: "EMBR",
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28800,
      maxResults: 1,
    });
    expect(results).toHaveLength(1);
    expect(results[0]!.legs[0]!.tripId).toBe("Y-S-05");

    expect(
      planTrip(data, EMPTY_OVERLAY, {
        origin: "EMBR",
        destination: "EMBR",
        serviceDate: SYNTHETIC_WEEKDAY,
        timeSec: 28800,
      }),
    ).toEqual([]);

    expect(() =>
      planTrip(data, EMPTY_OVERLAY, {
        origin: "ZZZZ",
        destination: "EMBR",
        serviceDate: SYNTHETIC_WEEKDAY,
        timeSec: 28800,
      }),
    ).toThrow(/origin/i);
  });
});

describe("planTrip (real BART dataset invariants)", () => {
  const realData = getRealBartStaticData();
  const serviceDate = findActiveServiceDate(realData);

  it("plans direct, cross-branch, and airport-connector trips respecting GTFS transfer rules", () => {
    // Direct corridor
    const direct = planTrip(realData, EMPTY_OVERLAY, {
      origin: "EMBR",
      destination: "POWL",
      serviceDate,
      timeSec: 8 * 3600 + 30 * 60,
      maxResults: 2,
    });
    expect(direct.length).toBeGreaterThan(0);
    expect(direct[0]!.transferCount).toBe(0);
    expect(direct[0]!.fareCents).toBeGreaterThan(0);

    // Cross-branch requiring transfer (Richmond -> Dublin/Pleasanton)
    const crossBranch = planTrip(realData, EMPTY_OVERLAY, {
      origin: "RICH",
      destination: "DUBL",
      serviceDate,
      timeSec: 8 * 3600 + 30 * 60,
      maxResults: 2,
    });
    expect(crossBranch.length).toBeGreaterThan(0);
    for (const itin of crossBranch) {
      expect(itin.transferCount).toBeGreaterThanOrEqual(1);
      for (const leg of itin.legs) {
        expect(leg.originStationId).not.toBe(leg.destinationStationId);
        expect(leg.departureSec).toBeLessThanOrEqual(leg.arrivalSec);
      }
      for (const xfer of itin.transfers) {
        expect(xfer.marginSec).toBeGreaterThanOrEqual(0);
      }
    }

    // Oakland Airport -> Embarcadero must enforce the 240s COLS H10 -> A30-* transfer rule
    const oakToEmbr = planTrip(realData, EMPTY_OVERLAY, {
      origin: "OAKL",
      destination: "EMBR",
      serviceDate,
      timeSec: 9 * 3600,
      maxResults: 2,
    });
    expect(oakToEmbr.length).toBeGreaterThan(0);
    const colsRule = transfers.find((r) => r.fromStopId === "H10");
    expect(colsRule?.minTransferTimeSec).toBe(240);
    expect(oakToEmbr[0]!.transfers[0]!.stationId).toBe("COLS");
    expect(oakToEmbr[0]!.transfers[0]!.minTransferSec).toBe(240);
    expect(oakToEmbr[0]!.transfers[0]!.waitSec).toBeGreaterThanOrEqual(240);

    // arriveBy obeys target arrival ceiling
    const targetArr = 9 * 3600 + 30 * 60;
    const arriveBy = planTrip(realData, EMPTY_OVERLAY, {
      origin: "ROCK",
      destination: "EMBR",
      serviceDate,
      timeSec: targetArr,
      mode: "arriveBy",
      maxResults: 2,
    });
    expect(arriveBy.length).toBeGreaterThan(0);
    for (const itin of arriveBy) {
      expect(itin.arrivalSec).toBeLessThanOrEqual(targetArr);
    }
  });
});
