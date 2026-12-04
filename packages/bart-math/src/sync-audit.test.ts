import { describe, expect, it } from "vitest";

import { getActiveResolvedTrips, getTransitIndex } from "./index-data";
import { planSync, replanSync } from "./sync";
import {
  buildLockedTripsForRiders,
  evaluateRiderProgressTick,
  TRANSFER_LEAD_SEC,
} from "./sync-progress";
import { findActiveServiceDate, getRealBartStaticData } from "./test-fixtures";
import { EMPTY_OVERLAY } from "./types";

describe("SYNC_AUDIT regressions (bart-math)", () => {
  const staticData = getRealBartStaticData();
  const serviceDate = findActiveServiceDate(staticData);
  const morningSec = 8 * 3600 + 30 * 60;

  // SYNC_AUDIT #1
  it("#1 keeps a BOARDED Leg-0 rider on their train inside the T-10m transfer window before arriving", () => {
    const itin = planSync(staticData, EMPTY_OVERLAY, {
      riders: [
        { id: "r1", origin: "DUBL" },
        { id: "r2", origin: "RICH" },
      ],
      destination: "SFIA",
      serviceDate,
      timeSec: morningSec,
    });
    expect(itin).not.toBeNull();
    const multiRider = itin!.riders.find((rp) => rp.legs.length >= 2);
    expect(multiRider).toBeDefined();
    const leg0 = multiRider!.legs[0]!;
    const leg1 = multiRider!.legs[1]!;

    // Pick a moment while Rider is strictly mid-Leg 0 (well before arriving at transfer) yet <= 10m before Leg 1
    const midLeg0Sec = Math.max(leg0.departureSec + 60, leg1.departureSec - (TRANSFER_LEAD_SEC - 60));
    expect(midLeg0Sec).toBeLessThan(leg0.arrivalSec - 60);

    const res = evaluateRiderProgressTick(
      staticData,
      EMPTY_OVERLAY,
      itin!,
      {
        id: multiRider!.riderId,
        origin: multiRider!.origin,
        activeLegIndex: 0,
        progress: "BOARDED",
        boardedTripId: leg0.tripId,
        progressUpdatedAtMs: 1_000,
      },
      {
        nowMs: 20_000,
        clock: { serviceDate, timeSec: midLeg0Sec },
        feedsFresh: false,
      },
    );

    expect(res.next.activeLegIndex).toBe(0);
    expect(res.next.progress).toBe("BOARDED");
    expect(res.next.boardedTripId).toBe(leg0.tripId);
  });

  // SYNC_AUDIT #3b
  it("#3b anchors waiting transfer riders to boardingStationId instead of original origin", () => {
    const locked = buildLockedTripsForRiders(
      staticData,
      EMPTY_OVERLAY,
      [
        {
          id: "r1",
          origin: "DUBL",
          boardingStationId: "BAYF",
          progress: "WAITING",
          boardedTripId: null,
        },
      ],
      { serviceDate, timeSec: morningSec },
    );

    expect(locked[0]!.origin).toBe("BAYF");
  });

  // SYNC_AUDIT #14
  it("#14 caches getActiveResolvedTrips per overlay and skips rival planSync when maxTimeShiftSec === 0", () => {
    const index = getTransitIndex(staticData);
    const first = getActiveResolvedTrips(index, EMPTY_OVERLAY, serviceDate);
    const second = getActiveResolvedTrips(index, EMPTY_OVERLAY, serviceDate);
    expect(second).toBe(first);

    const itin = planSync(staticData, EMPTY_OVERLAY, {
      riders: [
        { id: "r1", origin: "ROCK" },
        { id: "r2", origin: "19TH" },
      ],
      destination: "EMBR",
      serviceDate,
      timeSec: morningSec,
    })!;
    const res = replanSync(staticData, EMPTY_OVERLAY, itin, {
      nowSec: itin.riders[0]!.departureSec - 600,
    });
    expect(res.status).toBe("SYNC_OK");
    if (res.status === "SYNC_OK") {
      expect(res.maxTimeShiftSec).toBe(0);
    }
  });

  // SYNC_AUDIT Appendix #1
  it("Appendix #1 clears stale post-midnight earliestDepartureSec (>= 86400) after 03:00 AM rollover", () => {
    const locked = buildLockedTripsForRiders(
      staticData,
      EMPTY_OVERLAY,
      [
        {
          id: "r1",
          origin: "ROCK",
          earliestDepartureSec: 88_200,
          progress: "WAITING",
          boardedTripId: null,
        },
      ],
      { serviceDate, timeSec: 4 * 3600 + 300 },
    );
    expect(locked[0]!.earliestDepartureSec).toBeUndefined();
  });
});
