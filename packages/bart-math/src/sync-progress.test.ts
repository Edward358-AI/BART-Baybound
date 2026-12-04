import { describe, expect, it } from "vitest";

import { getTransitIndex } from "./index-data";
import { planSync } from "./sync";
import {
  buildLockedTripsForRiders,
  deriveMissedStopRecovery,
  evaluateRiderProgressTick,
  formatCarPosition,
  isGhostUnconfirmedLeg,
  type SyncRiderProgressState,
} from "./sync-progress";
import { findActiveServiceDate, getRealBartStaticData } from "./test-fixtures";
import { EMPTY_OVERLAY } from "./types";

describe("sync-progress state machine & recovery helpers", () => {
  const staticData = getRealBartStaticData();
  const serviceDate = findActiveServiceDate(staticData);
  const morningSec = 8 * 3600 + 30 * 60;

  it("progresses through WAITING -> BOARDING_PROMPT -> BOARDED -> ARRIVAL_PROMPT -> LIKELY_ARRIVED", () => {
    const itin = planSync(staticData, EMPTY_OVERLAY, {
      riders: [
        { id: "r1", origin: "ROCK" },
        { id: "r2", origin: "19TH" },
      ],
      destination: "EMBR",
      serviceDate,
      timeSec: morningSec,
    });
    expect(itin).not.toBeNull();
    const leg = itin!.riders[0]!.legs[0]!;

    let state: SyncRiderProgressState = {
      id: "r1",
      origin: "ROCK",
      activeLegIndex: 0,
      progress: "WAITING",
      boardedTripId: null,
      progressUpdatedAtMs: 1_000,
    };

    // 4 min before departure -> BOARDING_PROMPT + BOARDING_5M push hint
    const rPrompt = evaluateRiderProgressTick(staticData, EMPTY_OVERLAY, itin!, state, {
      nowMs: 2_000,
      clock: { serviceDate, timeSec: leg.departureSec - 240 },
      feedsFresh: false,
    });
    expect(rPrompt.changed).toBe(true);
    expect(rPrompt.next.progress).toBe("BOARDING_PROMPT");
    expect(rPrompt.pushHint).toBe("BOARDING_5M");
    state = { ...rPrompt.next, progress: "BOARDED", boardedTripId: leg.tripId };

    // Mid-trip -> liveTrainStatus attached
    const midSec = Math.round((leg.departureSec + leg.arrivalSec) / 2);
    const rLive = evaluateRiderProgressTick(staticData, EMPTY_OVERLAY, itin!, state, {
      nowMs: 3_000,
      clock: { serviceDate, timeSec: midSec },
      feedsFresh: false,
    });
    expect(rLive.changed).toBe(true);
    expect(rLive.next.liveTrainStatus?.tripId).toBe(leg.tripId);
    state = rLive.next;

    // Final leg at T - 3 min before arrival -> ARRIVAL_PROMPT
    const rArr = evaluateRiderProgressTick(staticData, EMPTY_OVERLAY, itin!, state, {
      nowMs: 4_000,
      clock: { serviceDate, timeSec: leg.arrivalSec - 180 },
      feedsFresh: false,
    });
    expect(rArr.changed).toBe(true);
    expect(rArr.next.progress).toBe("ARRIVAL_PROMPT");
    state = rArr.next;

    // Quiet completion at T + 6 min -> LIKELY_ARRIVED with undo window
    const rQuiet = evaluateRiderProgressTick(staticData, EMPTY_OVERLAY, itin!, state, {
      nowMs: 5_000,
      clock: { serviceDate, timeSec: leg.arrivalSec + 360 },
      feedsFresh: false,
    });
    expect(rQuiet.changed).toBe(true);
    expect(rQuiet.next.progress).toBe("LIKELY_ARRIVED");
    expect(rQuiet.next.undoDeadlineMs).toBeGreaterThan(5_000);
  });

  it("auto-advances transfer leg when boarded train arrives and handles ASSUMED_MISSED + grace expiry", () => {
    const itin = planSync(staticData, EMPTY_OVERLAY, {
      riders: [
        { id: "r1", origin: "RICH" },
        { id: "r2", origin: "DUBL" },
      ],
      destination: "EMBR",
      serviceDate,
      timeSec: morningSec,
    });
    expect(itin).not.toBeNull();
    const rider1 = itin!.riders[0]!;
    const leg0 = rider1.legs[0]!;

    // 1. ASSUMED_MISSED + grace expiry
    const assumedRes = evaluateRiderProgressTick(
      staticData,
      EMPTY_OVERLAY,
      itin!,
      {
        id: "r1",
        origin: "RICH",
        activeLegIndex: 0,
        progress: "BOARDING_PROMPT",
        boardedTripId: null,
        progressUpdatedAtMs: 1_000,
      },
      {
        nowMs: 100_000,
        clock: { serviceDate, timeSec: leg0.departureSec + 130 },
        feedsFresh: false,
      },
    );
    expect(assumedRes.next.progress).toBe("ASSUMED_MISSED");
    expect(assumedRes.triggerStandby).toMatchObject({ missedTripId: leg0.tripId });

    const committedRes = evaluateRiderProgressTick(
      staticData,
      EMPTY_OVERLAY,
      itin!,
      assumedRes.next,
      {
        nowMs: 180_000,
        clock: { serviceDate, timeSec: leg0.departureSec + 210 },
        feedsFresh: false,
      },
    );
    expect(committedRes.next.progress).toBe("MISSED");
    expect(committedRes.triggerAutoMissCommit).toMatchObject({ missedTripId: leg0.tripId });

    // 2. Multi-leg transfer auto-advance when boarded on first leg
    if (rider1.legs.length >= 2) {
      const adv = evaluateRiderProgressTick(
        staticData,
        EMPTY_OVERLAY,
        itin!,
        {
          id: "r1",
          origin: "RICH",
          activeLegIndex: 0,
          progress: "BOARDED",
          boardedTripId: leg0.tripId,
          progressUpdatedAtMs: 1_000,
        },
        {
          nowMs: 50_000,
          clock: { serviceDate, timeSec: leg0.arrivalSec + 45 },
          feedsFresh: false,
        },
      );
      expect(adv.changed).toBe(true);
      expect(adv.next.activeLegIndex).toBe(1);
    }
  });

  it("detects unconfirmed ghost legs, builds locked trips, and computes overshoot return train", () => {
    const itin = planSync(staticData, EMPTY_OVERLAY, {
      riders: [
        { id: "r1", origin: "ROCK" },
        { id: "r2", origin: "19TH" },
      ],
      destination: "EMBR",
      serviceDate,
      timeSec: morningSec,
    });
    expect(itin).not.toBeNull();
    const leg = itin!.riders[0]!.legs[0]!;

    // Ghost detection when overlay has live updates for OTHER trips, ETD at origin has no matching train
    const ghost = isGhostUnconfirmedLeg(
      staticData,
      { trips: { "SOME-OTHER-TRIP": { tripId: "SOME-OTHER-TRIP", delaySec: 0 } } },
      [{ minutes: 2, isLeaving: false, platformCode: leg.originPlatformCode, lineId: "blue" }],
      leg,
      { serviceDate, timeSec: leg.departureSec - 600 },
      true,
      true,
    );
    expect(ghost).toBe(true);

    // Not ghost if TripUpdate exists for this trip
    expect(
      isGhostUnconfirmedLeg(
        staticData,
        { trips: { [leg.tripId]: { tripId: leg.tripId, delaySec: 0 } } },
        [],
        leg,
        { serviceDate, timeSec: leg.departureSec - 600 },
        true,
        true,
      ),
    ).toBe(false);

    // buildLockedTripsForRiders extracts currentStopIndex for BOARDED riders
    const locked = buildLockedTripsForRiders(
      staticData,
      EMPTY_OVERLAY,
      [
        { id: "r1", origin: "ROCK", progress: "BOARDED", boardedTripId: leg.tripId },
        { id: "r2", origin: "19TH", progress: "WAITING", boardedTripId: null },
      ],
      { serviceDate, timeSec: leg.departureSec + 60 },
    );
    expect(locked[0]?.lockedTrip?.tripId).toBe(leg.tripId);
    expect(locked[1]?.lockedTrip).toBeUndefined();

    // Early BOARDED tap before train reaches rider's origin clamps stopIndex >= originStopIndex
    const earlyLocked = buildLockedTripsForRiders(
      staticData,
      EMPTY_OVERLAY,
      [{ id: "r2", origin: itin!.meetStationId, progress: "BOARDED", boardedTripId: leg.tripId }],
      { serviceDate, timeSec: leg.departureSec - 300 },
    );
    const trip = getTransitIndex(staticData).tripById.get(leg.tripId)!;
    const idx = getTransitIndex(staticData);
    const expectedMinStopIdx = trip.stopTimes.findIndex(
      ([pi]) => idx.platformByIndex[pi]?.stationId === itin!.meetStationId,
    );
    expect(earlyLocked[0]?.lockedTrip?.currentStopIndex).toBeGreaterThanOrEqual(expectedMinStopIdx);

    expect(formatCarPosition({ mode: "zone", value: "front" })).toBe("Front car");
    expect(formatCarPosition({ mode: "zone", value: "middle" })).toBe("Middle car");
    expect(formatCarPosition({ mode: "zone", value: "back" })).toBe("Back car");
    expect(formatCarPosition({ mode: "car", car: 3, totalCars: 8 })).toBe("Car 3 of 8");

    // deriveMissedStopRecovery from EMBR while riding past EMBR toward MONT/POWL
    const index = getTransitIndex(staticData);
    const rawTrip = index.tripById.get(leg.tripId)!;
    const embrStop = rawTrip.stopTimes.find(
      ([pi]) => index.platformByIndex[pi]?.stationId === "EMBR",
    );
    if (embrStop) {
      const recovery = deriveMissedStopRecovery(staticData, EMPTY_OVERLAY, leg.tripId, "EMBR", {
        serviceDate,
        timeSec: embrStop[1] + 40,
      });
      expect(recovery).not.toBeNull();
      expect(recovery!.overshootStationId).not.toBe("EMBR");
      expect(recovery!.targetStationId).toBe("EMBR");
    }
  });

  it("prompts 10 min before transfer departure with TRANSFER_10M and auto-misses +2 min later", () => {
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

    // At T-12m before leg1 (assuming still mid-leg0), should NOT prompt transfer yet
    if (leg1.departureSec - 12 * 60 < leg0.arrivalSec) {
      const earlyCheck = evaluateRiderProgressTick(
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
          nowMs: 10_000,
          clock: { serviceDate, timeSec: leg1.departureSec - 12 * 60 },
          feedsFresh: false,
        },
      );
      expect(earlyCheck.next.activeLegIndex).toBe(0);
      expect(earlyCheck.next.progress).toBe("BOARDED");
    }

    // At T-9m before leg1 -> advances to activeLegIndex 1 with BOARDING_PROMPT + TRANSFER_10M push
    const promptRes = evaluateRiderProgressTick(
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
        clock: { serviceDate, timeSec: leg1.departureSec - 9 * 60 },
        feedsFresh: false,
      },
    );
    expect(promptRes.changed).toBe(true);
    expect(promptRes.next.activeLegIndex).toBe(1);
    expect(promptRes.next.progress).toBe("BOARDING_PROMPT");
    expect(promptRes.next.boardedTripId).toBeNull();
    expect(promptRes.pushHint).toBe("TRANSFER_10M");

    // +130s after leg1 departure without Boarding -> ASSUMED_MISSED for leg1.tripId -> MISSED after grace
    const assumedRes = evaluateRiderProgressTick(staticData, EMPTY_OVERLAY, itin!, promptRes.next, {
      nowMs: 100_000,
      clock: { serviceDate, timeSec: leg1.departureSec + 130 },
      feedsFresh: false,
    });
    expect(assumedRes.next.progress).toBe("ASSUMED_MISSED");
    expect(assumedRes.triggerStandby).toMatchObject({ missedTripId: leg1.tripId });

    const commitRes = evaluateRiderProgressTick(staticData, EMPTY_OVERLAY, itin!, assumedRes.next, {
      nowMs: 180_000,
      clock: { serviceDate, timeSec: leg1.departureSec + 210 },
      feedsFresh: false,
    });
    expect(commitRes.next.progress).toBe("MISSED");
    expect(commitRes.triggerAutoMissCommit).toMatchObject({ missedTripId: leg1.tripId });
  });
});
