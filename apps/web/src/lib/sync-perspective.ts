import { ARRIVAL_LEAD_SEC, type SyncBreakReason, type SyncItinerary, type TripLeg } from "@tidebound/bart-math";

import type { SyncChangedFields, SyncSession, SyncSessionRider } from "./types";

export type LocalRiderPlan = SyncItinerary["riders"][number];

/** Picks the rider plan matching `myRiderId` (falling back to the first rider). */
export function pickLocalRiderPlan(
  itinerary: SyncItinerary | null | undefined,
  myRiderId: string | null | undefined,
): LocalRiderPlan | null {
  const riders = itinerary?.riders;
  if (!riders || riders.length === 0) return null;
  if (myRiderId) {
    return riders.find((r) => r.riderId === myRiderId) ?? riders[0]!;
  }
  return riders[0]!;
}

/** Computes field-level diff highlights relative to `myRiderId`'s leg. */
export function diffItineraryFields(
  prev: SyncItinerary | null | undefined,
  next: SyncItinerary | null | undefined,
  myRiderId?: string | null,
): SyncChangedFields | undefined {
  if (!prev || !next) return undefined;
  const changed: SyncChangedFields = {};
  const pLocal = pickLocalRiderPlan(prev, myRiderId);
  const nLocal = pickLocalRiderPlan(next, myRiderId);
  if (pLocal && nLocal) {
    if (pLocal.departureSec !== nLocal.departureSec) changed.departureTime = true;
    if (pLocal.legs[0]?.originPlatformCode !== nLocal.legs[0]?.originPlatformCode) {
      changed.platform = true;
    }
  }
  if (prev.meetTimeSec !== next.meetTimeSec) changed.meetTime = true;
  if (pLocal && nLocal && pLocal.finalArrivalSec !== nLocal.finalArrivalSec) {
    changed.arrivalTime = true;
  }
  return Object.keys(changed).length > 0 ? changed : undefined;
}

/** Resolves `isSelf` and `friendLabel` for `formatSyncBreakReason` relative to `myRiderId`. */
export function resolveBreakBannerActor(
  session: Pick<SyncSession, "riders">,
  myRiderId: string | null | undefined,
  reason: SyncBreakReason,
): { isSelf: boolean; friendLabel?: string } {
  const selfId = myRiderId ?? session.riders[0]?.id;
  const isSelf = selfId ? reason.riderId === selfId : false;
  const actor =
    session.riders.find((r) => r.id === reason.riderId) ??
    session.riders.find((r) => r.id !== selfId);
  const friendLabel = isSelf ? session.riders.find((r) => r.id !== selfId)?.label : actor?.label;
  return {
    isSelf,
    friendLabel: friendLabel && friendLabel !== "You" ? friendLabel : undefined,
  };
}

/**
 * Only offer "Missed stop" once the boarded train is heading to (or past) this leg's
 * actual exit station (transfer stop or final destination), rather than stops ahead.
 */
export function canShowMissedStop(
  rider: Pick<SyncSessionRider, "progress" | "boardedTripId" | "liveTrainStatus">,
  activeLeg:
    | Pick<TripLeg, "destinationStationId" | "destinationStopIndex" | "departureSec" | "arrivalSec">
    | undefined,
  nowSec: number | null,
): boolean {
  if (!rider.boardedTripId || !activeLeg) return false;
  if (rider.progress !== "BOARDED" && rider.progress !== "ARRIVAL_PROMPT") return false;

  const live = rider.liveTrainStatus;
  if (live) {
    if (live.nextStationId === activeLeg.destinationStationId) return true;
    if (live.stopIndex !== undefined && live.stopIndex >= activeLeg.destinationStopIndex) {
      return true;
    }
    return nowSec !== null && nowSec >= activeLeg.arrivalSec - 60;
  }

  if (rider.progress === "ARRIVAL_PROMPT") return true;
  return (
    nowSec !== null &&
    nowSec >= activeLeg.departureSec &&
    nowSec >= activeLeg.arrivalSec - ARRIVAL_LEAD_SEC
  );
}
