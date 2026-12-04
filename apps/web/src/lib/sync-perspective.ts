import type { SyncBreakReason, SyncItinerary } from "@tidebound/bart-math";

import type { SyncChangedFields, SyncSession } from "./types";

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
