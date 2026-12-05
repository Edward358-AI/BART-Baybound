import type { StationId } from "@tidebound/bart-data";

import type { FareCategoryKey } from "./fares";
import {
  getActiveResolvedTrips,
  getTransferTimeSec,
  getTransitIndex,
  resolveTripSchedule,
  type ResolvedStop,
  type ResolvedTrip,
  type TransitIndex,
} from "./index-data";
import {
  assembleItinerary,
  buildTripLeg,
  findLatestDeparturePareto,
  planTrip,
  type TripItinerary,
  type TripLeg,
  type TripTransfer,
} from "./planner";
import { DEFAULT_SYNC_PADDING, formatServiceTime } from "./time";
import type { BartStaticData, RealtimeOverlay, SyncPadding } from "./types";

export const DEFAULT_HYSTERESIS_SEC = 180;
export const DEFAULT_TIME_SHIFT_TOLERANCE_SEC = 30;
export const DEFAULT_SYNC_SEARCH_WINDOW_SEC = 2 * 3600;
/** Extra margin added on top of GTFS transfer rules when transferring off a scheduled bus leg. */
export const MIN_BUS_TRANSFER_BUFFER_SEC = 600;
const BUS_XFER_OPTS = { minBusTransferBufferSec: MIN_BUS_TRANSFER_BUFFER_SEC };

export interface SyncLockedTrip {
  tripId: string;
  /** Non-skipped stop index along the trip from which downstream exits/transfers remain valid. */
  currentStopIndex: number;
}

export interface SyncRiderInput {
  id: string;
  origin: StationId;
  /** Earliest time this rider can depart their origin (seconds since midnight). Defaults to `params.timeSec`. */
  earliestDepartureSec?: number;
  /** Set when this rider is already riding a moving train (`BOARDED`). */
  lockedTrip?: SyncLockedTrip;
}

export type SyncPriority = "meet-asap" | "fastest";

export interface PlanSyncParams {
  riders: SyncRiderInput[];
  /** Optional shared destination beyond the meet point. */
  destination?: StationId;
  /** Optional preferred/constrained meeting station. */
  nexusHint?: StationId;
  /** Optimization goal when Meeting station is Auto: meet ASAP (default) or fastest final arrival. */
  priority?: SyncPriority;
  /** GTFS service date (`YYYYMMDD`). */
  serviceDate: string;
  /** Default departure floor in seconds since service-day midnight. */
  timeSec: number;
  /** Desired meet/transfer buffer window in minutes (default: 5–8 min). */
  padding?: SyncPadding;
  maxTransfersPerRider?: number;
  searchWindowSec?: number;
  fareCategory?: FareCategoryKey;
  /** Fall back outside `padding` when BART headways don't align with `[minMinutes, maxMinutes]` (default: true). */
  allowRelaxedPadding?: boolean;
  includeBus?: boolean;
}

export interface SyncRiderPlan {
  riderId: string;
  origin: StationId;
  approachLegs: TripLeg[];
  approachTransfers: TripTransfer[];
  sharedLeg: TripLeg | null;
  legs: TripLeg[];
  transfers: TripTransfer[];
  departureSec: number;
  arrivalAtMeetSec: number;
  finalArrivalSec: number;
  meetWaitSec: number;
  instructions: string[];
}

export type SyncKind = "same-train" | "nexus-board" | "nexus-meet";

export interface SyncRequestSnapshot {
  riders: Array<{
    id: string;
    origin: StationId;
    earliestDepartureSec: number;
    lockedTrip?: SyncLockedTrip;
  }>;
  destination?: StationId;
  nexusHint?: StationId;
  priority?: SyncPriority;
  serviceDate: string;
  timeSec: number;
  padding: SyncPadding;
  maxTransfersPerRider: number;
  searchWindowSec: number;
  fareCategory: FareCategoryKey;
  allowRelaxedPadding: boolean;
  includeBus: boolean;
}

export interface SyncItinerary {
  kind: SyncKind;
  serviceDate: string;
  meetStationId: StationId;
  sharedTripId: string | null;
  sharedLineId: string | null;
  meetTimeSec: number;
  destination: StationId | null;
  arrivalSpreadSec: number;
  totalWaitSec: number;
  withinPadding: boolean;
  scoreSec: number;
  riders: SyncRiderPlan[];
  request: SyncRequestSnapshot;
}

export interface SyncBreakReason {
  riderId: string;
  kind:
    | "TRIP_CANCELED"
    | "TRIP_UNCONFIRMED_LIVE"
    | "STOP_SKIPPED"
    | "MISSED_TRANSFER"
    | "MISSED_MEET_TRAIN";
  stationId?: StationId;
  tripId?: string;
  marginSec?: number;
  message: string;
}

export interface ReplanSyncOptions {
  /** Minimum score gain (seconds) required for a rival plan to replace a valid itinerary (default: 180). */
  hysteresisSec?: number;
  /** Minimum time delta (seconds) to emit `ADJUSTED` rather than `SYNC_OK` (default: 30). */
  timeShiftToleranceSec?: number;
  /** Optional current clock floor (seconds since midnight) applied when finding replacements or rivals. */
  nowSec?: number;
  /** Override whether to search for a better rival plan (defaults to `maxTimeShiftSec > 0`). */
  checkRival?: boolean;
}

export type ReplanSyncResult =
  | {
      status: "SYNC_OK";
      itinerary: SyncItinerary;
      maxTimeShiftSec: number;
    }
  | {
      status: "ADJUSTED";
      itinerary: SyncItinerary;
      previousItinerary: SyncItinerary;
      planChanged: boolean;
      maxTimeShiftSec: number;
      scoreImprovementSec: number;
    }
  | {
      status: "BROKEN";
      newItinerary: SyncItinerary | null;
      brokenItinerary: SyncItinerary;
      reasons: SyncBreakReason[];
    };

interface NormalizedRider {
  id: string;
  origin: StationId;
  earliestDepartureSec: number;
  lockedTrip?: SyncLockedTrip;
}

interface ResolvedLockedTrip {
  rt: ResolvedTrip;
  stops: ResolvedStop[];
  anchorStop: ResolvedStop;
}

function lineLabel(index: TransitIndex, lineId: string): string {
  return index.lineById.get(lineId)?.name ?? lineId;
}

function buildRiderInstructions(
  index: TransitIndex,
  kind: SyncKind,
  meetStationId: StationId,
  meetTimeSec: number,
  destination: StationId | null,
  legs: TripLeg[],
  transfers: TripTransfer[],
  meetWaitSec: number,
): string[] {
  if (legs.length === 0) {
    return [`Meet at ${meetStationId} at ${formatServiceTime(meetTimeSec)}`];
  }

  const lines: string[] = [];
  const first = legs[0]!;
  const firstLine = lineLabel(index, first.lineId);

  if (kind === "same-train" && destination === null && first.stopCount === 0) {
    lines.push(
      `Board ${firstLine} (${first.headsign}) at ${first.originStationId} Platform ${first.originPlatformCode} at ${formatServiceTime(first.departureSec)}`,
    );
    return lines;
  }

  lines.push(
    `Board ${firstLine} (${first.headsign}) at ${first.originStationId} Platform ${first.originPlatformCode} at ${formatServiceTime(first.departureSec)}`,
  );

  for (let i = 0; i < legs.length - 1; i++) {
    const next = legs[i + 1]!;
    const xfer = transfers[i]!;
    const nextLine = lineLabel(index, next.lineId);
    const bufMin = Math.round(xfer.waitSec / 60);
    lines.push(
      `Transfer at ${xfer.stationId} (Platform ${xfer.fromPlatformCode} -> Platform ${xfer.toPlatformCode}) to ${nextLine} at ${formatServiceTime(next.departureSec)} (${bufMin} min buffer)`,
    );
  }

  const last = legs[legs.length - 1]!;
  if (last.stopCount > 0) {
    lines.push(`Exit at ${last.destinationStationId} at ${formatServiceTime(last.arrivalSec)}`);
  } else if (kind === "nexus-meet" && meetWaitSec > 0) {
    lines.push(
      `Wait at ${meetStationId} (${Math.round(meetWaitSec / 60)} min) until ${formatServiceTime(meetTimeSec)}`,
    );
  }
  return lines;
}

function computePaddingPenalty(
  kind: SyncKind,
  meetWaitsSec: number[],
  arrivalSpreadSec: number,
  hasTransferringRider: boolean[],
  minPaddingSec: number,
  maxPaddingSec: number,
): { withinPadding: boolean; penaltySec: number } {
  if (kind === "same-train") {
    return { withinPadding: true, penaltySec: 0 };
  }

  if (kind === "nexus-meet") {
    const within = arrivalSpreadSec <= maxPaddingSec;
    const excess = Math.max(0, arrivalSpreadSec - maxPaddingSec);
    return { withinPadding: within, penaltySec: excess * 0.5 };
  }

  // kind === "nexus-board"
  let within = true;
  let penalty = 0;
  for (let i = 0; i < meetWaitsSec.length; i++) {
    if (!hasTransferringRider[i]) continue;
    const w = meetWaitsSec[i]!;
    if (w < minPaddingSec) {
      within = false;
      penalty += (minPaddingSec - w) * 1.5;
    } else if (w > maxPaddingSec) {
      within = false;
      penalty += (w - maxPaddingSec) * 0.5;
    }
  }
  return { withinPadding: within, penaltySec: penalty };
}

function scoreAndFinalizeSync(
  index: TransitIndex,
  kind: SyncKind,
  meetStationId: StationId,
  sharedTripId: string | null,
  sharedLineId: string | null,
  meetTimeSec: number,
  destination: StationId | null,
  request: SyncRequestSnapshot,
  riderDrafts: Array<{
    rider: NormalizedRider;
    approachLegs: TripLeg[];
    approachTransfers: TripTransfer[];
    sharedLeg: TripLeg | null;
    legs: TripLeg[];
    transfers: TripTransfer[];
    departureSec: number;
    arrivalAtMeetSec: number;
    finalArrivalSec: number;
    meetWaitSec: number;
  }>,
): SyncItinerary {
  const n = riderDrafts.length;
  const minPaddingSec = request.padding.minMinutes * 60;
  const maxPaddingSec = request.padding.maxMinutes * 60;

  let minMeetArr = Infinity;
  let maxMeetArr = -Infinity;
  let totalWaitSec = 0;
  let finishSum = 0;
  let totalTransfers = 0;

  const meetWaits: number[] = [];
  const transferringFlags: boolean[] = [];

  for (const d of riderDrafts) {
    if (d.arrivalAtMeetSec < minMeetArr) minMeetArr = d.arrivalAtMeetSec;
    if (d.arrivalAtMeetSec > maxMeetArr) maxMeetArr = d.arrivalAtMeetSec;

    const originWait = Math.max(0, d.departureSec - d.rider.earliestDepartureSec);
    const hasMeetTransfer =
      kind === "nexus-board" &&
      d.transfers.length > d.approachTransfers.length &&
      d.transfers[d.approachTransfers.length]?.stationId === meetStationId;
    const extraTransfersWait = d.transfers
      .slice(d.approachTransfers.length + (hasMeetTransfer ? 1 : 0))
      .reduce((s, x) => s + x.waitSec, 0);
    const internalWait = d.approachTransfers.reduce((s, x) => s + x.waitSec, 0) + extraTransfersWait;
    totalWaitSec += originWait + internalWait + d.meetWaitSec;

    finishSum += d.finalArrivalSec - d.rider.earliestDepartureSec;
    totalTransfers +=
      destination === null && kind === "nexus-board"
        ? d.approachTransfers.length
        : d.transfers.length;

    meetWaits.push(d.meetWaitSec);
    transferringFlags.push(d.approachLegs.length > 0 && d.sharedLeg !== null);
  }

  const arrivalSpreadSec = kind === "same-train" ? 0 : Math.max(0, maxMeetArr - minMeetArr);
  const { withinPadding, penaltySec: padPenalty } = computePaddingPenalty(
    kind,
    meetWaits,
    arrivalSpreadSec,
    transferringFlags,
    minPaddingSec,
    maxPaddingSec,
  );

  const avgFinish = finishSum / n;
  const avgWait = totalWaitSec / n;
  const transferPenalty = (totalTransfers * 60) / n;
  const spreadPenalty = kind === "same-train" ? 0 : arrivalSpreadSec * 0.25;
  const scoreSec = Math.round(
    avgFinish + 0.35 * avgWait + spreadPenalty + transferPenalty + padPenalty / n,
  );

  const riders: SyncRiderPlan[] = riderDrafts.map((d) => ({
    riderId: d.rider.id,
    origin: d.rider.origin,
    approachLegs: d.approachLegs,
    approachTransfers: d.approachTransfers,
    sharedLeg: d.sharedLeg,
    legs: d.legs,
    transfers: d.transfers,
    departureSec: d.departureSec,
    arrivalAtMeetSec: d.arrivalAtMeetSec,
    finalArrivalSec: d.finalArrivalSec,
    meetWaitSec: d.meetWaitSec,
    instructions: buildRiderInstructions(
      index,
      kind,
      meetStationId,
      meetTimeSec,
      destination,
      d.legs,
      d.transfers,
      d.meetWaitSec,
    ),
  }));

  return {
    kind,
    serviceDate: request.serviceDate,
    meetStationId,
    sharedTripId,
    sharedLineId,
    meetTimeSec,
    destination,
    arrivalSpreadSec,
    totalWaitSec,
    withinPadding,
    scoreSec,
    riders,
    request,
  };
}

function expandReachableFrontier(
  index: TransitIndex,
  activeTrips: ResolvedTrip[],
  maxArrSec: number,
  maxTransfers: number,
  bestAtStation: Map<StationId, number>,
  initialFrontier: Map<string, { arrSec: number; routeId: string }>,
): Map<StationId, number> {
  let frontierByPlatform = initialFrontier;

  for (let k = 1; k <= maxTransfers; k++) {
    if (frontierByPlatform.size === 0) break;
    const prevByStation = new Map<
      StationId,
      Array<{ stopId: string; routeId: string; arrSec: number }>
    >();
    for (const [key, val] of frontierByPlatform) {
      const stopId = key.split("|")[0]!;
      const plat = index.platformByStopId.get(stopId);
      if (!plat) continue;
      const list = prevByStation.get(plat.stationId);
      const entry = { stopId, routeId: val.routeId, arrSec: val.arrSec };
      if (list) list.push(entry);
      else prevByStation.set(plat.stationId, [entry]);
    }

    const nextFrontier = new Map<string, { arrSec: number; routeId: string }>();

    for (const rt of activeTrips) {
      const stops = rt.stops;
      if (stops.length < 2) continue;
      let boarded = false;
      for (let i = 0; i < stops.length; i++) {
        const stop = stops[i]!;
        if (stop.skipped) continue;
        if (stop.arrivalSec > maxArrSec) break;

        const prevCandidates = prevByStation.get(stop.stationId);
        if (prevCandidates) {
          for (const prev of prevCandidates) {
            const minXfer = getTransferTimeSec(
              index,
              prev.stopId,
              stop.platformStopId,
              prev.routeId,
              rt.route.routeId,
              BUS_XFER_OPTS,
            );
            if (minXfer !== null && prev.arrSec + minXfer <= stop.departureSec) {
              boarded = true;
              break;
            }
          }
        }
        if (!boarded) continue;

        const curBest = bestAtStation.get(stop.stationId);
        if (curBest === undefined || stop.arrivalSec < curBest) {
          bestAtStation.set(stop.stationId, stop.arrivalSec);
          const key = `${stop.platformStopId}|${rt.route.routeId}`;
          const prevF = nextFrontier.get(key);
          if (!prevF || stop.arrivalSec < prevF.arrSec) {
            nextFrontier.set(key, { arrSec: stop.arrivalSec, routeId: rt.route.routeId });
          }
        }
      }
    }
    frontierByPlatform = nextFrontier;
  }

  return bestAtStation;
}

/** Compute earliest arrival time per reachable station within `maxTransfers` rounds for a rider. */
function computeReachableStations(
  index: TransitIndex,
  activeTrips: ResolvedTrip[],
  origin: StationId,
  minDepSec: number,
  maxArrSec: number,
  maxTransfers: number,
): Map<StationId, number> {
  const bestAtStation = new Map<StationId, number>();
  bestAtStation.set(origin, minDepSec);

  const frontierByPlatform = new Map<string, { arrSec: number; routeId: string }>();

  // Round 0
  for (const rt of activeTrips) {
    const stops = rt.stops;
    if (stops.length < 2) continue;
    let boarded = false;
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i]!;
      if (stop.skipped) continue;
      if (!boarded) {
        if (
          stop.stationId === origin &&
          stop.departureSec >= minDepSec &&
          stop.departureSec <= maxArrSec
        ) {
          boarded = true;
        }
        continue;
      }
      if (stop.arrivalSec > maxArrSec) break;
      const curBest = bestAtStation.get(stop.stationId);
      if (curBest === undefined || stop.arrivalSec < curBest) {
        bestAtStation.set(stop.stationId, stop.arrivalSec);
      }
      const key = `${stop.platformStopId}|${rt.route.routeId}`;
      const prevF = frontierByPlatform.get(key);
      if (!prevF || stop.arrivalSec < prevF.arrSec) {
        frontierByPlatform.set(key, { arrSec: stop.arrivalSec, routeId: rt.route.routeId });
      }
    }
  }

  return expandReachableFrontier(
    index,
    activeTrips,
    maxArrSec,
    maxTransfers,
    bestAtStation,
    frontierByPlatform,
  );
}

/** Compute earliest arrival per reachable station starting strictly aboard a locked moving train. */
function computeLockedReachableStations(
  index: TransitIndex,
  activeTrips: ResolvedTrip[],
  locked: ResolvedLockedTrip,
  maxArrSec: number,
  maxTransfers: number,
): Map<StationId, number> {
  const bestAtStation = new Map<StationId, number>();
  const frontierByPlatform = new Map<string, { arrSec: number; routeId: string }>();

  for (const stop of locked.stops) {
    if (stop.arrivalSec > maxArrSec) break;
    const curBest = bestAtStation.get(stop.stationId);
    if (curBest === undefined || stop.arrivalSec < curBest) {
      bestAtStation.set(stop.stationId, stop.arrivalSec);
    }
    const key = `${stop.platformStopId}|${locked.rt.route.routeId}`;
    const prevF = frontierByPlatform.get(key);
    if (!prevF || stop.arrivalSec < prevF.arrSec) {
      frontierByPlatform.set(key, { arrSec: stop.arrivalSec, routeId: locked.rt.route.routeId });
    }
  }

  return expandReachableFrontier(
    index,
    activeTrips,
    maxArrSec,
    maxTransfers,
    bestAtStation,
    frontierByPlatform,
  );
}

function buildLockedAnchorLeg(locked: ResolvedLockedTrip, riderOrigin: StationId): TripLeg | null {
  const anchorIdx = locked.anchorStop.stopIndex;
  const startStop =
    locked.rt.stops.find(
      (s) => !s.skipped && s.stopIndex < anchorIdx && s.stationId === riderOrigin,
    ) ??
    [...locked.rt.stops].reverse().find((s) => !s.skipped && s.stopIndex < anchorIdx);
  return startStop ? buildTripLeg(locked.rt, startStop.stopIndex, anchorIdx) : null;
}

function buildLockedFeederPareto(
  index: TransitIndex,
  activeTrips: ResolvedTrip[],
  locked: ResolvedLockedTrip,
  riderOrigin: StationId,
  nexusId: StationId,
  upperArrSec: number,
  maxTransfersPerRider: number,
): TripLeg[][] {
  const results: TripLeg[][] = [];
  if (
    maxTransfersPerRider >= 1 &&
    locked.anchorStop.stationId !== nexusId &&
    index.stationById.get(locked.anchorStop.stationId)?.isTransfer
  ) {
    const lockedAnchorLeg = buildLockedAnchorLeg(locked, riderOrigin);
    const anchorTransfers = findLatestDeparturePareto(
      index,
      activeTrips,
      locked.anchorStop.stationId,
      nexusId,
      locked.anchorStop.arrivalSec,
      upperArrSec,
      maxTransfersPerRider - 1,
      BUS_XFER_OPTS,
    );
    for (const rest of anchorTransfers) {
      if (rest.length === 0) continue;
      const firstRest = rest[0]!;
      const minXfer = getTransferTimeSec(
        index,
        locked.anchorStop.platformStopId,
        firstRest.originPlatformStopId,
        locked.rt.route.routeId,
        firstRest.routeId,
        BUS_XFER_OPTS,
      );
      if (minXfer !== null && firstRest.departureSec - locked.anchorStop.arrivalSec >= minXfer) {
        results.push(lockedAnchorLeg ? [lockedAnchorLeg, ...rest] : rest);
      }
    }
  }

  for (let i = 1; i < locked.stops.length; i++) {
    const exitStop = locked.stops[i]!;
    if (exitStop.arrivalSec > upperArrSec) break;
    const lockedLeg = buildTripLeg(locked.rt, locked.anchorStop.stopIndex, exitStop.stopIndex);
    if (exitStop.stationId === nexusId) {
      results.push([lockedLeg]);
      continue;
    }
    if (maxTransfersPerRider < 1) continue;
    const subPareto = findLatestDeparturePareto(
      index,
      activeTrips,
      exitStop.stationId,
      nexusId,
      exitStop.arrivalSec,
      upperArrSec,
      maxTransfersPerRider - 1,
      BUS_XFER_OPTS,
    );
    for (const rest of subPareto) {
      if (rest.length === 0) continue;
      const firstRest = rest[0]!;
      const minXfer = getTransferTimeSec(
        index,
        lockedLeg.destinationPlatformStopId,
        firstRest.originPlatformStopId,
        lockedLeg.routeId,
        firstRest.routeId,
        BUS_XFER_OPTS,
      );
      if (minXfer !== null && firstRest.departureSec - lockedLeg.arrivalSec >= minXfer) {
        results.push([lockedLeg, ...rest]);
      }
    }
  }
  return results;
}

const KIND_PRIORITY: Record<SyncKind, number> = {
  "same-train": 0,
  "nexus-board": 1,
  "nexus-meet": 2,
};

function computeMeetAsapScore(itinerary: SyncItinerary): number {
  const n = Math.max(1, itinerary.riders.length);
  const minEarliest =
    itinerary.request.riders.length > 0
      ? Math.min(...itinerary.request.riders.map((r) => r.earliestDepartureSec))
      : itinerary.request.timeSec;
  const meetElapsed = Math.max(0, itinerary.meetTimeSec - minEarliest);
  const avgFinish =
    itinerary.riders.reduce((s, r) => s + (r.finalArrivalSec - minEarliest), 0) / n;
  const totalTransfers = itinerary.riders.reduce(
    (s, r) =>
      s +
      (itinerary.destination === null && itinerary.kind === "nexus-board"
        ? r.approachTransfers.length
        : r.transfers.length),
    0,
  );
  const avgTransfers = totalTransfers / n;
  const padPenalty = itinerary.withinPadding ? 0 : 180;
  return Math.round(
    meetElapsed +
      0.2 * avgFinish +
      0.15 * (itinerary.totalWaitSec / n) +
      itinerary.arrivalSpreadSec * 0.25 +
      avgTransfers * 60 +
      padPenalty,
  );
}

function isBetterSync(a: SyncItinerary, b: SyncItinerary): boolean {
  if (a.scoreSec !== b.scoreSec) return a.scoreSec < b.scoreSec;
  if (a.withinPadding !== b.withinPadding) return a.withinPadding;
  if (KIND_PRIORITY[a.kind] !== KIND_PRIORITY[b.kind]) {
    return KIND_PRIORITY[a.kind] < KIND_PRIORITY[b.kind];
  }
  if (a.meetTimeSec !== b.meetTimeSec) return a.meetTimeSec < b.meetTimeSec;
  if (a.meetStationId !== b.meetStationId) return a.meetStationId < b.meetStationId;
  return (a.sharedTripId ?? "") < (b.sharedTripId ?? "");
}

function isBetterMeetAsap(a: SyncItinerary, b: SyncItinerary): boolean {
  const sa = computeMeetAsapScore(a);
  const sb = computeMeetAsapScore(b);
  if (sa !== sb) return sa < sb;
  if (a.withinPadding !== b.withinPadding) return a.withinPadding;
  if (a.meetTimeSec !== b.meetTimeSec) return a.meetTimeSec < b.meetTimeSec;
  if (a.scoreSec !== b.scoreSec) return a.scoreSec < b.scoreSec;
  if (KIND_PRIORITY[a.kind] !== KIND_PRIORITY[b.kind]) {
    return KIND_PRIORITY[a.kind] < KIND_PRIORITY[b.kind];
  }
  if (a.meetStationId !== b.meetStationId) return a.meetStationId < b.meetStationId;
  return (a.sharedTripId ?? "") < (b.sharedTripId ?? "");
}

function buildFeederPlanFromLegs(
  index: TransitIndex,
  serviceDate: string,
  origin: StationId,
  nexusId: StationId,
  legs: TripLeg[],
  fareCategory: FareCategoryKey,
  sharedStop: ResolvedStop,
  sharedTrip: ResolvedTrip,
): {
  approachLegs: TripLeg[];
  approachTransfers: TripTransfer[];
  minTransferToSharedSec: number;
  waitAtSharedSec: number;
} | null {
  const itin = assembleItinerary(
    index,
    serviceDate,
    origin,
    nexusId,
    legs,
    fareCategory,
    BUS_XFER_OPTS,
  );
  if (!itin) return null;
  const lastLeg = itin.legs[itin.legs.length - 1]!;
  const minXfer = getTransferTimeSec(
    index,
    lastLeg.destinationPlatformStopId,
    sharedStop.platformStopId,
    lastLeg.routeId,
    sharedTrip.route.routeId,
    BUS_XFER_OPTS,
  );
  if (minXfer === null) return null;
  const wait = sharedStop.departureSec - lastLeg.arrivalSec;
  if (wait < minXfer) return null;

  return {
    approachLegs: itin.legs,
    approachTransfers: itin.transfers,
    minTransferToSharedSec: minXfer,
    waitAtSharedSec: wait,
  };
}

/**
 * Compute an optimal Train Sync itinerary for 2+ riders starting at different
 * origins so they converge on the same train or meet at a transfer station.
 */
export function planSync(
  data: BartStaticData,
  overlay: RealtimeOverlay,
  params: PlanSyncParams,
): SyncItinerary | null {
  if (params.riders.length < 2) {
    throw new Error("planSync requires at least 2 riders");
  }

  const index = getTransitIndex(data);
  const riders: NormalizedRider[] = params.riders.map((r) => {
    if (!index.stationById.has(r.origin)) {
      throw new Error(`Unknown rider origin station "${r.origin}"`);
    }
    return {
      id: r.id,
      origin: r.origin,
      earliestDepartureSec: r.earliestDepartureSec ?? params.timeSec,
      ...(r.lockedTrip ? { lockedTrip: r.lockedTrip } : {}),
    };
  });

  if (params.destination !== undefined && !index.stationById.has(params.destination)) {
    throw new Error(`Unknown destination station "${params.destination}"`);
  }
  if (params.nexusHint !== undefined && !index.stationById.has(params.nexusHint)) {
    throw new Error(`Unknown nexusHint station "${params.nexusHint}"`);
  }

  const transferAttempts =
    params.maxTransfersPerRider !== undefined ? [params.maxTransfersPerRider] : [2, 3];
  for (const maxTransfersPerRider of transferAttempts) {
    const result = planSyncWithTransferCap(
      data,
      index,
      overlay,
      params,
      riders,
      maxTransfersPerRider,
    );
    if (result) return result;
  }
  return null;
}

function planSyncWithTransferCap(
  data: BartStaticData,
  index: TransitIndex,
  overlay: RealtimeOverlay,
  params: PlanSyncParams,
  riders: NormalizedRider[],
  maxTransfersPerRider: number,
): SyncItinerary | null {
  const padding = params.padding ?? DEFAULT_SYNC_PADDING;
  const searchWindowSec = params.searchWindowSec ?? DEFAULT_SYNC_SEARCH_WINDOW_SEC;
  const fareCategory = params.fareCategory ?? "clipper";
  const allowRelaxedPadding = params.allowRelaxedPadding ?? true;
  const includeBus = params.includeBus ?? true;

  const minPaddingSec = padding.minMinutes * 60;
  const maxPaddingSec = padding.maxMinutes * 60;

  const request: SyncRequestSnapshot = {
    riders,
    destination: params.destination,
    nexusHint: params.nexusHint,
    priority: params.priority ?? "meet-asap",
    serviceDate: params.serviceDate,
    timeSec: params.timeSec,
    padding,
    maxTransfersPerRider,
    searchWindowSec,
    fareCategory,
    allowRelaxedPadding,
    includeBus,
  };

  const lockedByRider: Array<ResolvedLockedTrip | null> = [];
  for (const r of riders) {
    if (!r.lockedTrip) {
      lockedByRider.push(null);
      continue;
    }
    const trip = index.tripById.get(r.lockedTrip.tripId);
    if (!trip) return null;
    const rt = resolveTripSchedule(trip, index, overlay, params.serviceDate);
    if (rt.canceled) return null;
    const stops = rt.stops.filter(
      (s) => !s.skipped && s.stopIndex >= r.lockedTrip!.currentStopIndex,
    );
    if (stops.length === 0) return null;
    lockedByRider.push({ rt, stops, anchorStop: stops[0]! });
  }

  const minOriginDep = Math.min(
    ...riders.map((r) => r.earliestDepartureSec),
    ...lockedByRider.flatMap((l) => (l ? [l.anchorStop.arrivalSec] : [])),
  );
  const maxOriginDep = Math.max(...riders.map((r) => r.earliestDepartureSec));
  const maxTimeHorizon = maxOriginDep + searchWindowSec + 5400;

  const activeTrips = getActiveResolvedTrips(index, overlay, params.serviceDate, {
    includeBus,
  }).filter((rt) => {
    const stops = rt.stops;
    if (stops.length < 2) return false;
    return (
      stops[stops.length - 1]!.arrivalSec >= minOriginDep &&
      stops[0]!.departureSec <= maxTimeHorizon
    );
  });

  // Candidate nexus stations derived strictly from data (never hardcoded)
  const candidateNexusSet = new Set<StationId>();
  if (params.nexusHint) {
    candidateNexusSet.add(params.nexusHint);
  } else {
    for (const stn of data.stations) {
      if (stn.isTransfer) {
        candidateNexusSet.add(stn.id);
      }
    }
    if (params.destination) {
      candidateNexusSet.add(params.destination);
    }
  }

  const reachableByRider = riders.map((r, rIdx) => {
    const locked = lockedByRider[rIdx];
    const maxArr = r.earliestDepartureSec + searchWindowSec + 3600;
    if (locked) {
      return computeLockedReachableStations(
        index,
        activeTrips,
        locked,
        Math.max(maxArr, locked.anchorStop.arrivalSec + searchWindowSec + 3600),
        maxTransfersPerRider,
      );
    }
    return computeReachableStations(
      index,
      activeTrips,
      r.origin,
      r.earliestDepartureSec,
      maxArr,
      maxTransfersPerRider,
    );
  });

  let bestFastest: SyncItinerary | null = null;
  let bestMeetAsap: SyncItinerary | null = null;
  const consider = (candidate: SyncItinerary | null) => {
    if (!candidate) return;
    if (!bestFastest || isBetterSync(candidate, bestFastest)) {
      bestFastest = candidate;
    }
    if (!bestMeetAsap || isBetterMeetAsap(candidate, bestMeetAsap)) {
      bestMeetAsap = candidate;
    }
  };

  // If every rider already starts at destination (and no different nexusHint is forced),
  // stay at destination with zero-leg drafts rather than taking an out-and-back loop.
  if (
    params.destination !== undefined &&
    !lockedByRider.some((l) => l !== null) &&
    riders.every((r) => r.origin === params.destination) &&
    (!params.nexusHint || params.nexusHint === params.destination)
  ) {
    const meetTimeSec = Math.max(...riders.map((r) => r.earliestDepartureSec));
    const stationaryDrafts = riders.map((rider) => ({
      rider,
      approachLegs: [],
      approachTransfers: [],
      sharedLeg: null,
      legs: [],
      transfers: [],
      departureSec: rider.earliestDepartureSec,
      arrivalAtMeetSec: rider.earliestDepartureSec,
      finalArrivalSec: meetTimeSec,
      meetWaitSec: Math.max(0, meetTimeSec - rider.earliestDepartureSec),
    }));
    const stationaryPlan = scoreAndFinalizeSync(
      index,
      "nexus-meet",
      params.destination,
      null,
      null,
      meetTimeSec,
      params.destination,
      request,
      stationaryDrafts,
    );
    if (stationaryPlan) return stationaryPlan;
  }

  // ---- Candidate Family A: same-train -------------------------------------
  for (const rt of activeTrips) {
    const activeStops = rt.stops.filter((s) => !s.skipped);
    if (activeStops.length < 2) continue;

    // For each rider, find valid boarding indices on `rt`
    const boardOptionsPerRider: number[][] = [];
    let allCanBoard = true;
    for (let rIdx = 0; rIdx < riders.length; rIdx++) {
      const rider = riders[rIdx]!;
      const locked = lockedByRider[rIdx];
      if (locked) {
        if (rt.trip.id !== locked.rt.trip.id) {
          allCanBoard = false;
          break;
        }
        const anchorIdx = activeStops.findIndex((s) => s.stopIndex === locked.anchorStop.stopIndex);
        if (anchorIdx === -1) {
          allCanBoard = false;
          break;
        }
        boardOptionsPerRider.push([anchorIdx]);
        continue;
      }
      const indices: number[] = [];
      for (let i = 0; i < activeStops.length; i++) {
        const s = activeStops[i]!;
        if (
          s.stationId === rider.origin &&
          s.departureSec >= rider.earliestDepartureSec &&
          s.departureSec <= rider.earliestDepartureSec + searchWindowSec
        ) {
          // If destination is absent and we're not at a hint, avoid terminal boarding only
          // when someone else needs to reach this stop (allow if i < activeStops.length - 1 or all board at same stop).
          indices.push(i);
        }
      }
      if (indices.length === 0) {
        allCanBoard = false;
        break;
      }
      boardOptionsPerRider.push(indices);
    }
    if (!allCanBoard) continue;

    // Usually each station appears once per trip (at most twice for SFIA reversal).
    // Pick earliest valid boarding stop per rider (or latest non-terminal if SFIA duplicate).
    const chosenBoardIdx = boardOptionsPerRider.map((opts) => opts[0]!);
    const maxBoardIdx = Math.max(...chosenBoardIdx);

    let destIdx: number | null = null;
    if (params.destination) {
      for (let k = maxBoardIdx + 1; k < activeStops.length; k++) {
        if (activeStops[k]!.stationId === params.destination) {
          destIdx = k;
          break;
        }
      }
      if (destIdx === null) continue;
    }

    let meetIdx = maxBoardIdx;
    if (params.nexusHint) {
      const hintIdx = activeStops.findIndex(
        (s, idx) =>
          idx >= maxBoardIdx &&
          (destIdx === null || idx <= destIdx) &&
          s.stationId === params.nexusHint,
      );
      if (hintIdx === -1) continue;
      if (params.destination === undefined) {
        // Without a destination, require boarding/meeting at nexusHint
        meetIdx = hintIdx;
      } else {
        // With a destination, either riders converge at nexusHint or stay on train through nexusHint
        meetIdx = activeStops[maxBoardIdx]!.stationId === params.nexusHint ? maxBoardIdx : hintIdx;
      }
    }

    const meetStop = activeStops[meetIdx]!;
    const endIdx = destIdx ?? meetIdx;
    const endStop = activeStops[endIdx]!;

    // Avoid invalid reverse-order legs if a rider boarded at endIdx with destination === null
    const drafts = riders.map((rider, rIdx) => {
      const bIdx = chosenBoardIdx[rIdx]!;
      const boardStop = activeStops[bIdx]!;
      const targetIdx = Math.max(bIdx, endIdx);
      const sharedLeg = buildTripLeg(rt, boardStop.stopIndex, activeStops[targetIdx]!.stopIndex);
      const finalArrivalSec =
        params.destination !== undefined ? endStop.arrivalSec : meetStop.departureSec;
      return {
        rider,
        approachLegs: [],
        approachTransfers: [],
        sharedLeg,
        legs: [sharedLeg],
        transfers: [],
        departureSec: boardStop.departureSec,
        arrivalAtMeetSec: meetStop.departureSec,
        finalArrivalSec,
        meetWaitSec: 0,
      };
    });

    consider(
      scoreAndFinalizeSync(
        index,
        "same-train",
        meetStop.stationId,
        rt.trip.id,
        rt.route.lineId,
        meetStop.departureSec,
        params.destination ?? null,
        request,
        drafts,
      ),
    );
  }

  // ---- Candidate Family B: nexus-board ------------------------------------
  const reverseMemo = new Map<string, Array<{ upper: number; pareto: TripLeg[][] }>>();
  const queryFeederPareto = (
    rider: NormalizedRider,
    riderIdx: number,
    nexusId: StationId,
    upperArrSec: number,
  ): TripLeg[][] => {
    const earliestReach = reachableByRider[riderIdx]!.get(nexusId);
    if (earliestReach === undefined || earliestReach > upperArrSec) {
      return [];
    }
    const locked = lockedByRider[riderIdx];
    const key = `${rider.id}|${nexusId}`;
    const cachedList = reverseMemo.get(key);
    if (cachedList) {
      for (const entry of cachedList) {
        if (entry.upper === upperArrSec) {
          return entry.pareto;
        }
        if (entry.upper > upperArrSec) {
          if (entry.pareto.length === 0) {
            return [];
          }
          const allFit = entry.pareto.every(
            (legs) => legs[legs.length - 1]!.arrivalSec <= upperArrSec,
          );
          if (allFit) {
            return entry.pareto;
          }
        }
      }
    }
    const pareto = locked
      ? buildLockedFeederPareto(
          index,
          activeTrips,
          locked,
          rider.origin,
          nexusId,
          upperArrSec,
          maxTransfersPerRider,
        )
      : findLatestDeparturePareto(
          index,
          activeTrips,
          rider.origin,
          nexusId,
          rider.earliestDepartureSec,
          upperArrSec,
          maxTransfersPerRider,
          BUS_XFER_OPTS,
        );
    if (cachedList) {
      cachedList.push({ upper: upperArrSec, pareto });
    } else {
      reverseMemo.set(key, [{ upper: upperArrSec, pareto }]);
    }
    return pareto;
  };

  interface NexusBoardSlot {
    rt: ResolvedTrip;
    activeStops: ResolvedStop[];
    mIdx: number;
    destStopIdx: number;
    directBoardIdxPerRider: number[];
    finalArr: number;
    lowerBoundScore: number;
    tailExtraLegs: TripLeg[];
    tailExtraTransfers: TripTransfer[];
  }

  const activeTripMap = new Map<string, { rt: ResolvedTrip; activeStops: ResolvedStop[] }>();
  for (const rt of activeTrips) {
    const activeStops = rt.stops.filter((s) => !s.skipped);
    if (activeStops.length >= 2) {
      activeTripMap.set(rt.trip.id, { rt, activeStops });
    }
  }

  const computeDirectBoardIdxPerRider = (
    rt: ResolvedTrip,
    activeStops: ResolvedStop[],
    mIdx: number,
  ): number[] =>
    riders.map((rider, rIdx) => {
      const locked = lockedByRider[rIdx];
      if (locked) {
        if (rt.trip.id !== locked.rt.trip.id) return -1;
        const idx = activeStops.findIndex((s) => s.stopIndex === locked.anchorStop.stopIndex);
        return idx !== -1 && idx <= mIdx ? idx : -1;
      }
      for (let i = 0; i <= mIdx; i++) {
        const s = activeStops[i]!;
        if (
          s.stationId === rider.origin &&
          s.departureSec >= rider.earliestDepartureSec &&
          s.departureSec <= rider.earliestDepartureSec + searchWindowSec
        ) {
          return i;
        }
      }
      return -1;
    });

  const boardSlots: NexusBoardSlot[] = [];

  for (const { rt, activeStops } of activeTripMap.values()) {
    let destStopIdx = activeStops.length - 1;
    if (params.destination) {
      let found = -1;
      for (let k = 1; k < activeStops.length; k++) {
        if (activeStops[k]!.stationId === params.destination) {
          found = k;
          break;
        }
      }
      if (found === -1) continue;
      destStopIdx = found;
    }

    const endLimitIdx = params.destination ? destStopIdx - 1 : activeStops.length - 1;
    for (let mIdx = 0; mIdx <= endLimitIdx; mIdx++) {
      const meetStop = activeStops[mIdx]!;
      const nexusId = meetStop.stationId;
      if (!candidateNexusSet.has(nexusId)) continue;
      if (meetStop.departureSec < minOriginDep) continue;
      if (meetStop.departureSec > maxOriginDep + searchWindowSec + 3600) continue;

      // Without an explicit destination, only consider nexus-board on `rt` if at
      // least one rider actually starts on `rt` (before/at meetStop) so there is a real shared train.
      const directBoardIdxPerRider = computeDirectBoardIdxPerRider(rt, activeStops, mIdx);

      const hasRiderAlreadyOnShared = directBoardIdxPerRider.some((idx) => idx !== -1);
      if (!params.destination && !hasRiderAlreadyOnShared) {
        continue;
      }

      // Skip if every rider can ride `rt` directly (covered by same-train)
      if (directBoardIdxPerRider.every((idx) => idx !== -1)) {
        continue;
      }
      // If someone already starts at the final destination, prefer nexus-meet at destination
      // instead of routing that rider out-and-back via an intermediate transfer station.
      if (
        params.destination &&
        !params.nexusHint &&
        riders.some((r) => r.origin === params.destination)
      ) {
        continue;
      }

      // Quick reachability pruning before querying reverse RAPTOR
      let allPotentiallyReachable = true;
      for (let rIdx = 0; rIdx < riders.length; rIdx++) {
        if (directBoardIdxPerRider[rIdx] !== -1) continue;
        const earliestReach = reachableByRider[rIdx]!.get(nexusId);
        if (earliestReach === undefined || earliestReach > meetStop.departureSec) {
          allPotentiallyReachable = false;
          break;
        }
      }
      if (!allPotentiallyReachable) continue;

      const finalArr = params.destination
        ? activeStops[destStopIdx]!.arrivalSec
        : meetStop.departureSec;
      const lowerBoundScore = Math.round(
        riders.reduce((s, r) => s + (finalArr - r.earliestDepartureSec), 0) / riders.length,
      );
      boardSlots.push({
        rt,
        activeStops,
        mIdx,
        destStopIdx,
        directBoardIdxPerRider,
        finalArr,
        lowerBoundScore,
        tailExtraLegs: [],
        tailExtraTransfers: [],
      });
    }
  }

  // Multi-leg shared tails from meeting station to destination (e.g., WDUB + WARM -> BAYF -> MCAR -> NCON)
  if (params.destination !== undefined) {
    const multiSharedNexuses: StationId[] = [];
    if (params.nexusHint) {
      if (
        params.nexusHint !== params.destination &&
        reachableByRider.every((m) => m.has(params.nexusHint!))
      ) {
        multiSharedNexuses.push(params.nexusHint);
      }
    } else {
      for (const n of candidateNexusSet) {
        if (n !== params.destination && reachableByRider.every((m) => m.has(n))) {
          multiSharedNexuses.push(n);
        }
      }
    }

    const seenSlots = new Set<string>(
      boardSlots.map((s) => `${s.rt.trip.id}|${s.mIdx}|${s.destStopIdx}|0`),
    );

    for (const nexusId of multiSharedNexuses) {
      const earliestAllAtNexus = Math.max(
        ...riders.map((_, idx) => reachableByRider[idx]!.get(nexusId) ?? Infinity),
      );
      if (!Number.isFinite(earliestAllAtNexus)) continue;
      const tails = planTrip(data, overlay, {
        origin: nexusId,
        destination: params.destination,
        serviceDate: params.serviceDate,
        timeSec: earliestAllAtNexus,
        mode: "departAt",
        maxTransfers: Math.max(1, maxTransfersPerRider),
        maxResults: 4,
        searchWindowSec,
        fareCategory,
        includeBus,
        minBusTransferBufferSec: MIN_BUS_TRANSFER_BUFFER_SEC,
      });

      for (const tail of tails) {
        if (tail.legs.length < 2) continue;
        const firstLeg = tail.legs[0]!;
        const activeEntry = activeTripMap.get(firstLeg.tripId);
        if (!activeEntry) continue;
        const { rt, activeStops } = activeEntry;
        const mIdx = activeStops.findIndex(
          (s) => s.stopIndex === firstLeg.originStopIndex && s.stationId === nexusId,
        );
        const legEndIdx = activeStops.findIndex(
          (s) => s.stopIndex === firstLeg.destinationStopIndex,
        );
        if (mIdx === -1 || legEndIdx <= mIdx) continue;
        if (!params.nexusHint && riders.some((r) => r.origin === params.destination)) continue;

        const meetStop = activeStops[mIdx]!;
        if (meetStop.departureSec < minOriginDep) continue;
        if (meetStop.departureSec > maxOriginDep + searchWindowSec + 3600) continue;

        const directBoardIdxPerRider = computeDirectBoardIdxPerRider(rt, activeStops, mIdx);
        let allPotentiallyReachable = true;
        for (let rIdx = 0; rIdx < riders.length; rIdx++) {
          if (directBoardIdxPerRider[rIdx] !== -1) continue;
          const earliestReach = reachableByRider[rIdx]!.get(nexusId);
          if (earliestReach === undefined || earliestReach > meetStop.departureSec) {
            allPotentiallyReachable = false;
            break;
          }
        }
        if (!allPotentiallyReachable) continue;

        const finalArr = tail.arrivalSec;
        const tailKey = tail.legs
          .slice(1)
          .map((l) => l.tripId)
          .join(",");
        const dedupeKey = `${rt.trip.id}|${mIdx}|${legEndIdx}|${tailKey}`;
        if (seenSlots.has(dedupeKey)) continue;
        seenSlots.add(dedupeKey);

        const lowerBoundScore = Math.round(
          riders.reduce((s, r) => s + (finalArr - r.earliestDepartureSec), 0) / riders.length,
        );
        boardSlots.push({
          rt,
          activeStops,
          mIdx,
          destStopIdx: legEndIdx,
          directBoardIdxPerRider,
          finalArr,
          lowerBoundScore,
          tailExtraLegs: tail.legs.slice(1),
          tailExtraTransfers: tail.transfers,
        });
      }
    }
  }

  boardSlots.sort((a, b) => a.lowerBoundScore - b.lowerBoundScore);

  for (const slot of boardSlots) {
    if (
      bestFastest !== null &&
      slot.lowerBoundScore > (bestFastest as SyncItinerary).scoreSec &&
      bestMeetAsap !== null &&
      Math.max(0, slot.activeStops[slot.mIdx]!.departureSec - minOriginDep) >
        computeMeetAsapScore(bestMeetAsap as SyncItinerary)
    ) {
      continue;
    }

    const {
      rt,
      activeStops,
      mIdx,
      destStopIdx,
      directBoardIdxPerRider,
      finalArr,
      tailExtraLegs,
      tailExtraTransfers,
    } = slot;
    const meetStop = activeStops[mIdx]!;
    const nexusId = meetStop.stationId;

    const riderDrafts: Array<{
      rider: NormalizedRider;
      approachLegs: TripLeg[];
      approachTransfers: TripTransfer[];
      sharedLeg: TripLeg | null;
      legs: TripLeg[];
      transfers: TripTransfer[];
      departureSec: number;
      arrivalAtMeetSec: number;
      finalArrivalSec: number;
      meetWaitSec: number;
    }> = [];

    let candidateValid = true;
    for (let rIdx = 0; rIdx < riders.length; rIdx++) {
      const rider = riders[rIdx]!;
      const directIdx = directBoardIdxPerRider[rIdx]!;

      if (directIdx !== -1) {
        const boardStop = activeStops[directIdx]!;
        const legEndIdx = params.destination ? destStopIdx : mIdx;
        const sharedLeg = buildTripLeg(rt, boardStop.stopIndex, activeStops[legEndIdx]!.stopIndex);
        riderDrafts.push({
          rider,
          approachLegs: [],
          approachTransfers: [],
          sharedLeg,
          legs: [sharedLeg, ...tailExtraLegs],
          transfers: [...tailExtraTransfers],
          departureSec: boardStop.departureSec,
          arrivalAtMeetSec: meetStop.arrivalSec,
          finalArrivalSec: finalArr,
          meetWaitSec: 0,
        });
        continue;
      }

      // Rider needs a feeder itinerary from rider.origin (or locked anchor) -> nexusId to board `rt` at `meetStop`
      const locked = lockedByRider[rIdx];
      if (!params.nexusHint && !locked && params.destination) {
        const endIdx = tailExtraLegs.length > 0 ? destStopIdx : destStopIdx - 1;
        let servesDownstreamOrigin = false;
        for (let idx = mIdx + 1; idx <= endIdx; idx++) {
          const stop = activeStops[idx];
          if (
            stop &&
            stop.stationId === rider.origin &&
            stop.departureSec >= rider.earliestDepartureSec &&
            stop.departureSec <= rider.earliestDepartureSec + searchWindowSec
          ) {
            servesDownstreamOrigin = true;
            break;
          }
        }
        if (servesDownstreamOrigin) {
          candidateValid = false;
          break;
        }
      }
      if (!locked && rider.origin === nexusId) {
        if (
          meetStop.departureSec < rider.earliestDepartureSec ||
          meetStop.departureSec > rider.earliestDepartureSec + searchWindowSec
        ) {
          candidateValid = false;
          break;
        }
        // Starts right at nexusId and boards `rt` directly
        const legEndIdx = params.destination ? destStopIdx : mIdx;
        const sharedLeg = buildTripLeg(rt, meetStop.stopIndex, activeStops[legEndIdx]!.stopIndex);
        riderDrafts.push({
          rider,
          approachLegs: [],
          approachTransfers: [],
          sharedLeg,
          legs: [sharedLeg, ...tailExtraLegs],
          transfers: [...tailExtraTransfers],
          departureSec: meetStop.departureSec,
          arrivalAtMeetSec: meetStop.departureSec,
          finalArrivalSec: finalArr,
          meetWaitSec: 0,
        });
        continue;
      }

      if (locked && locked.anchorStop.stationId === nexusId) {
        const minXfer = getTransferTimeSec(
          index,
          locked.anchorStop.platformStopId,
          meetStop.platformStopId,
          locked.rt.route.routeId,
          rt.route.routeId,
          BUS_XFER_OPTS,
        );
        const wait = meetStop.departureSec - locked.anchorStop.arrivalSec;
        if (
          minXfer === null ||
          wait < minXfer ||
          (!allowRelaxedPadding && (wait < minPaddingSec || wait > maxPaddingSec))
        ) {
          candidateValid = false;
          break;
        }
        const legEndIdx = params.destination ? destStopIdx : mIdx;
        const sharedLeg = buildTripLeg(rt, meetStop.stopIndex, activeStops[legEndIdx]!.stopIndex);
        const lockedApproachLeg = buildLockedAnchorLeg(locked, rider.origin);
        const meetXfer: TripTransfer = {
          stationId: nexusId,
          fromPlatformStopId: locked.anchorStop.platformStopId,
          fromPlatformCode: locked.anchorStop.platformCode,
          toPlatformStopId: sharedLeg.originPlatformStopId,
          toPlatformCode: sharedLeg.originPlatformCode,
          fromRouteId: locked.rt.route.routeId,
          toRouteId: rt.route.routeId,
          minTransferSec: minXfer,
          waitSec: wait,
          marginSec: wait - minXfer,
        };
        if (lockedApproachLeg) {
          riderDrafts.push({
            rider,
            approachLegs: [lockedApproachLeg],
            approachTransfers: [],
            sharedLeg,
            legs: [lockedApproachLeg, sharedLeg, ...tailExtraLegs],
            transfers: [meetXfer, ...tailExtraTransfers],
            departureSec: lockedApproachLeg.departureSec,
            arrivalAtMeetSec: lockedApproachLeg.arrivalSec,
            finalArrivalSec: finalArr,
            meetWaitSec: wait,
          });
        } else {
          riderDrafts.push({
            rider,
            approachLegs: [],
            approachTransfers: [],
            sharedLeg,
            legs: [sharedLeg, ...tailExtraLegs],
            transfers: [meetXfer, ...tailExtraTransfers],
            departureSec: locked.anchorStop.arrivalSec,
            arrivalAtMeetSec: locked.anchorStop.arrivalSec,
            finalArrivalSec: finalArr,
            meetWaitSec: wait,
          });
        }
        continue;
      }

      // 1. Ideal padding query: arrive <= meetStop.departureSec - minPaddingSec
      const riderFloorSec = locked ? locked.anchorStop.arrivalSec : rider.earliestDepartureSec;
      const feederOrigin = locked ? locked.anchorStop.stationId : rider.origin;
      const idealUpper = meetStop.departureSec - minPaddingSec;
      const feederCandidates: Array<{
        approachLegs: TripLeg[];
        approachTransfers: TripTransfer[];
        minTransferToSharedSec: number;
        waitAtSharedSec: number;
        feederScore: number;
      }> = [];

      const evalParetoList = (paretoList: TripLeg[][]) => {
        for (const legs of paretoList) {
          const built = buildFeederPlanFromLegs(
            index,
            params.serviceDate,
            feederOrigin,
            nexusId,
            legs,
            fareCategory,
            meetStop,
            rt,
          );
          if (!built) continue;
          if (
            !allowRelaxedPadding &&
            (built.waitAtSharedSec < minPaddingSec || built.waitAtSharedSec > maxPaddingSec)
          ) {
            continue;
          }
          const firstDep = built.approachLegs[0]!.departureSec;
          const originWait = locked ? 0 : Math.max(0, firstDep - rider.earliestDepartureSec);
          const internalWait = built.approachTransfers.reduce((s, x) => s + x.waitSec, 0);
          const padPen = computePaddingPenalty(
            "nexus-board",
            [built.waitAtSharedSec],
            0,
            [true],
            minPaddingSec,
            maxPaddingSec,
          ).penaltySec;
          const feederScore =
            0.35 * (originWait + internalWait + built.waitAtSharedSec) +
            built.approachTransfers.length * 60 +
            padPen;
          feederCandidates.push({ ...built, feederScore });
        }
      };

      if (idealUpper >= riderFloorSec) {
        evalParetoList(queryFeederPareto(rider, rIdx, nexusId, idealUpper));
      }

      const hasInWindowFeeder = feederCandidates.some(
        (f) => f.waitAtSharedSec >= minPaddingSec && f.waitAtSharedSec <= maxPaddingSec,
      );
      if (allowRelaxedPadding && !hasInWindowFeeder) {
        // Fallback: allow tighter arrival right up to meetStop.departureSec (still >= minTransferSec)
        evalParetoList(queryFeederPareto(rider, rIdx, nexusId, meetStop.departureSec));
      }

      if (feederCandidates.length === 0) {
        candidateValid = false;
        break;
      }

      feederCandidates.sort((a, b) => a.feederScore - b.feederScore);
      const bestFeeder = feederCandidates[0]!;
      const lastApproach = bestFeeder.approachLegs[bestFeeder.approachLegs.length - 1]!;
      const legEndIdx = params.destination ? destStopIdx : mIdx;
      const sharedLeg = buildTripLeg(rt, meetStop.stopIndex, activeStops[legEndIdx]!.stopIndex);
      const meetXfer: TripTransfer = {
        stationId: nexusId,
        fromPlatformStopId: lastApproach.destinationPlatformStopId,
        fromPlatformCode: lastApproach.destinationPlatformCode,
        toPlatformStopId: sharedLeg.originPlatformStopId,
        toPlatformCode: sharedLeg.originPlatformCode,
        fromRouteId: lastApproach.routeId,
        toRouteId: sharedLeg.routeId,
        minTransferSec: bestFeeder.minTransferToSharedSec,
        waitSec: bestFeeder.waitAtSharedSec,
        marginSec: bestFeeder.waitAtSharedSec - bestFeeder.minTransferToSharedSec,
      };
      riderDrafts.push({
        rider,
        approachLegs: bestFeeder.approachLegs,
        approachTransfers: bestFeeder.approachTransfers,
        sharedLeg,
        legs: [...bestFeeder.approachLegs, sharedLeg, ...tailExtraLegs],
        transfers: [...bestFeeder.approachTransfers, meetXfer, ...tailExtraTransfers],
        departureSec: bestFeeder.approachLegs[0]!.departureSec,
        arrivalAtMeetSec: lastApproach.arrivalSec,
        finalArrivalSec: finalArr,
        meetWaitSec: bestFeeder.waitAtSharedSec,
      });
    }

    if (!candidateValid) continue;

    consider(
      scoreAndFinalizeSync(
        index,
        "nexus-board",
        nexusId,
        rt.trip.id,
        rt.route.lineId,
        meetStop.departureSec,
        params.destination ?? null,
        request,
        riderDrafts,
      ),
    );
  }

  // ---- Candidate Family C: nexus-meet (meet at a nexus station) ----------
  const allowNexusMeet =
    params.destination === undefined ||
    params.nexusHint === undefined ||
    params.nexusHint === params.destination;
  const runNexusMeet =
    allowNexusMeet && (params.destination === undefined || (bestFastest === null && bestMeetAsap === null));
  if (runNexusMeet) {
    const meetNexuses: StationId[] = [];
    if (params.destination !== undefined && !params.nexusHint) {
      meetNexuses.push(params.destination);
    } else {
      for (const n of candidateNexusSet) {
        if (reachableByRider.every((m) => m.has(n))) {
          meetNexuses.push(n);
        }
      }
    }

    for (const nexusId of meetNexuses) {
      const minPossibleMeet = Math.max(
        ...riders.map((_, idx) => reachableByRider[idx]!.get(nexusId) ?? Infinity),
      );
      if (Number.isFinite(minPossibleMeet)) {
        const lowerBound = Math.round(
          riders.reduce((s, r) => s + (minPossibleMeet - r.earliestDepartureSec), 0) /
            riders.length,
        );
        if (
          bestFastest !== null &&
          lowerBound > (bestFastest as SyncItinerary).scoreSec &&
          bestMeetAsap !== null &&
          Math.max(0, minPossibleMeet - minOriginDep) >
            computeMeetAsapScore(bestMeetAsap as SyncItinerary)
        ) {
          continue;
        }
      }

      const optionsPerRider: TripItinerary[][] = [];
      let viable = true;

      for (let rIdx = 0; rIdx < riders.length; rIdx++) {
        const rider = riders[rIdx]!;
        const locked = lockedByRider[rIdx];
        if (locked) {
          if (locked.anchorStop.stationId === nexusId) {
            optionsPerRider.push([
              {
                origin: nexusId,
                destination: nexusId,
                serviceDate: params.serviceDate,
                legs: [],
                transfers: [],
                departureSec: locked.anchorStop.arrivalSec,
                arrivalSec: locked.anchorStop.arrivalSec,
                durationSec: 0,
                transferCount: 0,
                fareCents: 0,
                fareCategory: String(fareCategory),
              },
            ]);
            continue;
          }
          const lockedItins: TripItinerary[] = [];
          if (
            maxTransfersPerRider >= 1 &&
            index.stationById.get(locked.anchorStop.stationId)?.isTransfer
          ) {
            const subFromAnchor = planTrip(data, overlay, {
              origin: locked.anchorStop.stationId,
              destination: nexusId,
              serviceDate: params.serviceDate,
              timeSec: locked.anchorStop.arrivalSec,
              mode: "departAt",
              maxTransfers: maxTransfersPerRider - 1,
              maxResults: 3,
              searchWindowSec,
              fareCategory,
              includeBus,
              minBusTransferBufferSec: MIN_BUS_TRANSFER_BUFFER_SEC,
            });
            for (const sub of subFromAnchor) {
              if (sub.legs.length === 0) continue;
              const minXfer = getTransferTimeSec(
                index,
                locked.anchorStop.platformStopId,
                sub.legs[0]!.originPlatformStopId,
                locked.rt.route.routeId,
                sub.legs[0]!.routeId,
                BUS_XFER_OPTS,
              );
              if (
                minXfer !== null &&
                sub.legs[0]!.departureSec - locked.anchorStop.arrivalSec >= minXfer
              ) {
                lockedItins.push(sub);
              }
            }
          }
          for (let i = 1; i < locked.stops.length; i++) {
            const exitStop = locked.stops[i]!;
            const lockedLeg = buildTripLeg(
              locked.rt,
              locked.anchorStop.stopIndex,
              exitStop.stopIndex,
            );
            if (exitStop.stationId === nexusId) {
              const directItin = assembleItinerary(
                index,
                params.serviceDate,
                locked.anchorStop.stationId,
                nexusId,
                [lockedLeg],
                fareCategory,
                BUS_XFER_OPTS,
              );
              if (directItin) lockedItins.push(directItin);
              continue;
            }
            if (
              maxTransfersPerRider < 1 ||
              !index.stationById.get(exitStop.stationId)?.isTransfer
            ) {
              continue;
            }
            const subTrips = planTrip(data, overlay, {
              origin: exitStop.stationId,
              destination: nexusId,
              serviceDate: params.serviceDate,
              timeSec: exitStop.arrivalSec,
              mode: "departAt",
              maxTransfers: maxTransfersPerRider - 1,
              maxResults: 3,
              searchWindowSec,
              fareCategory,
              includeBus,
              minBusTransferBufferSec: MIN_BUS_TRANSFER_BUFFER_SEC,
            });
            for (const sub of subTrips) {
              if (sub.legs.length === 0) continue;
              const minXfer = getTransferTimeSec(
                index,
                lockedLeg.destinationPlatformStopId,
                sub.legs[0]!.originPlatformStopId,
                lockedLeg.routeId,
                sub.legs[0]!.routeId,
                BUS_XFER_OPTS,
              );
              if (minXfer === null || sub.legs[0]!.departureSec - lockedLeg.arrivalSec < minXfer) {
                continue;
              }
              const fullItin = assembleItinerary(
                index,
                params.serviceDate,
                locked.anchorStop.stationId,
                nexusId,
                [lockedLeg, ...sub.legs],
                fareCategory,
                BUS_XFER_OPTS,
              );
              if (fullItin) lockedItins.push(fullItin);
            }
          }
          if (lockedItins.length === 0) {
            viable = false;
            break;
          }
          lockedItins.sort((a, b) => a.arrivalSec - b.arrivalSec);
          optionsPerRider.push(lockedItins.slice(0, 6));
          continue;
        }

        if (rider.origin === nexusId) {
          // Synthetic zero-leg stay-at-nexus placeholder
          optionsPerRider.push([
            {
              origin: nexusId,
              destination: nexusId,
              serviceDate: params.serviceDate,
              legs: [],
              transfers: [],
              departureSec: rider.earliestDepartureSec,
              arrivalSec: rider.earliestDepartureSec,
              durationSec: 0,
              transferCount: 0,
              fareCents: 0,
              fareCategory: String(fareCategory),
            },
          ]);
          continue;
        }
        const trips = planTrip(data, overlay, {
          origin: rider.origin,
          destination: nexusId,
          serviceDate: params.serviceDate,
          timeSec: rider.earliestDepartureSec,
          mode: "departAt",
          maxTransfers: maxTransfersPerRider,
          maxResults: 6,
          searchWindowSec,
          fareCategory,
          includeBus,
          minBusTransferBufferSec: MIN_BUS_TRANSFER_BUFFER_SEC,
        });
        if (trips.length === 0) {
          viable = false;
          break;
        }
        optionsPerRider.push(trips);
      }
      if (!viable) continue;

      // Use every non-stationary rider's itinerary arrival time as an anchor meet time
      const anchorTimes = new Set<number>();
      for (let rIdx = 0; rIdx < riders.length; rIdx++) {
        const curStn = lockedByRider[rIdx]?.anchorStop.stationId ?? riders[rIdx]!.origin;
        if (curStn === nexusId) continue;
        for (const opt of optionsPerRider[rIdx]!) {
          anchorTimes.add(opt.arrivalSec);
        }
      }
      if (anchorTimes.size === 0) {
        anchorTimes.add(Math.max(...riders.map((r) => r.earliestDepartureSec)));
      }

      for (const anchorArr of anchorTimes) {
        const chosenOpts: TripItinerary[] = [];
        for (let rIdx = 0; rIdx < riders.length; rIdx++) {
          const opts = optionsPerRider[rIdx]!;
          const curStn = lockedByRider[rIdx]?.anchorStop.stationId ?? riders[rIdx]!.origin;
          if (curStn === nexusId) {
            chosenOpts.push(opts[0]!);
            continue;
          }
          // Prefer closest arrival <= anchorArr, else closest overall
          let bestOpt = opts[0]!;
          let bestPenalty = Infinity;
          for (const opt of opts) {
            const diff = anchorArr - opt.arrivalSec;
            const pen = diff >= 0 ? diff : Math.abs(diff) * 2 + 120;
            if (pen < bestPenalty) {
              bestPenalty = pen;
              bestOpt = opt;
            }
          }
          chosenOpts.push(bestOpt);
        }

        const meetTimeSec = Math.max(...chosenOpts.map((o) => o.arrivalSec));
        const minArr = Math.min(...chosenOpts.map((o) => o.arrivalSec));
        const spread = meetTimeSec - minArr;
        if (!allowRelaxedPadding && spread > maxPaddingSec) {
          continue;
        }

        const drafts = riders.map((rider, rIdx) => {
          const opt = chosenOpts[rIdx]!;
          const arrAtMeet = opt.arrivalSec;
          return {
            rider,
            approachLegs: opt.legs,
            approachTransfers: opt.transfers,
            sharedLeg: null,
            legs: opt.legs,
            transfers: opt.transfers,
            departureSec: opt.departureSec,
            arrivalAtMeetSec: arrAtMeet,
            finalArrivalSec: meetTimeSec,
            meetWaitSec: Math.max(0, meetTimeSec - arrAtMeet),
          };
        });

        consider(
          scoreAndFinalizeSync(
            index,
            "nexus-meet",
            nexusId,
            null,
            null,
            meetTimeSec,
            params.destination ?? null,
            request,
            drafts,
          ),
        );
      }
    }
  }

  if (!bestFastest && !bestMeetAsap) return null;
  if (!params.destination) {
    return bestFastest ?? bestMeetAsap;
  }
  if (request.priority !== "fastest") {
    return bestMeetAsap ?? bestFastest;
  }
  const fast = bestFastest as SyncItinerary | null;
  const asap = bestMeetAsap as SyncItinerary | null;
  if (fast && asap) {
    const fastFinal = Math.max(...fast.riders.map((r) => r.finalArrivalSec));
    const asapFinal = Math.max(...asap.riders.map((r) => r.finalArrivalSec));
    return fastFinal < asapFinal ? fast : asap;
  }
  return fast ?? asap;
}

function isSameSyncPlan(a: SyncItinerary, b: SyncItinerary): boolean {
  if (
    a.kind !== b.kind ||
    a.meetStationId !== b.meetStationId ||
    a.sharedTripId !== b.sharedTripId ||
    a.riders.length !== b.riders.length
  ) {
    return false;
  }
  for (let i = 0; i < a.riders.length; i++) {
    const ra = a.riders[i]!;
    const rb = b.riders[i]!;
    if (ra.riderId !== rb.riderId || ra.legs.length !== rb.legs.length) {
      return false;
    }
    for (let j = 0; j < ra.legs.length; j++) {
      if (ra.legs[j]!.tripId !== rb.legs[j]!.tripId) {
        return false;
      }
    }
  }
  return true;
}

function computeMaxTimeShift(oldItin: SyncItinerary, newItin: SyncItinerary): number {
  let maxShift = Math.abs(newItin.meetTimeSec - oldItin.meetTimeSec);
  for (let i = 0; i < oldItin.riders.length; i++) {
    const o = oldItin.riders[i]!;
    const n = newItin.riders[i]!;
    maxShift = Math.max(
      maxShift,
      Math.abs(n.departureSec - o.departureSec),
      Math.abs(n.arrivalAtMeetSec - o.arrivalAtMeetSec),
      Math.abs(n.finalArrivalSec - o.finalArrivalSec),
    );
    const len = Math.min(o.legs.length, n.legs.length);
    for (let j = 0; j < len; j++) {
      maxShift = Math.max(
        maxShift,
        Math.abs(n.legs[j]!.departureSec - o.legs[j]!.departureSec),
        Math.abs(n.legs[j]!.arrivalSec - o.legs[j]!.arrivalSec),
      );
    }
  }
  return maxShift;
}

function reResolveLeg(
  oldLeg: TripLeg,
  riderId: string,
  serviceDate: string,
  index: TransitIndex,
  overlay: RealtimeOverlay,
  reasons: SyncBreakReason[],
): TripLeg {
  const trip = index.tripById.get(oldLeg.tripId);
  if (!trip) {
    reasons.push({
      riderId,
      kind: "TRIP_CANCELED",
      tripId: oldLeg.tripId,
      message: `Trip ${oldLeg.tripId} is missing from timetable`,
    });
    return oldLeg;
  }

  const resolved = resolveTripSchedule(trip, index, overlay, serviceDate);
  if (resolved.canceled) {
    reasons.push({
      riderId,
      kind: "TRIP_CANCELED",
      tripId: oldLeg.tripId,
      message: `Trip ${oldLeg.tripId} was canceled`,
    });
    return oldLeg;
  }

  const fromStop = resolved.stops[oldLeg.originStopIndex];
  const toStop = resolved.stops[oldLeg.destinationStopIndex];
  if (!fromStop || fromStop.skipped) {
    reasons.push({
      riderId,
      kind: "STOP_SKIPPED",
      stationId: oldLeg.originStationId,
      tripId: oldLeg.tripId,
      message: `Stop ${oldLeg.originStationId} skipped on trip ${oldLeg.tripId}`,
    });
    return oldLeg;
  }
  if (!toStop || toStop.skipped) {
    reasons.push({
      riderId,
      kind: "STOP_SKIPPED",
      stationId: oldLeg.destinationStationId,
      tripId: oldLeg.tripId,
      message: `Stop ${oldLeg.destinationStationId} skipped on trip ${oldLeg.tripId}`,
    });
    return oldLeg;
  }

  return buildTripLeg(resolved, oldLeg.originStopIndex, oldLeg.destinationStopIndex);
}

/**
 * Re-evaluate an existing `SyncItinerary` against a fresh realtime overlay:
 * re-checks every leg, internal transfer margin, and meet connection, and
 * applies hysteresis so small oscillating delays do not flap plans.
 */
export function replanSync(
  data: BartStaticData,
  newOverlay: RealtimeOverlay,
  itinerary: SyncItinerary,
  options?: ReplanSyncOptions,
): ReplanSyncResult {
  const index = getTransitIndex(data);
  const hysteresisSec = options?.hysteresisSec ?? DEFAULT_HYSTERESIS_SEC;
  const timeShiftToleranceSec = options?.timeShiftToleranceSec ?? DEFAULT_TIME_SHIFT_TOLERANCE_SEC;

  const reasons: SyncBreakReason[] = [];
  const resolvedSharedLegsPerRider: TripLeg[][] = [];
  const resolvedApproachLegsPerRider: TripLeg[][] = [];

  for (const oldRider of itinerary.riders) {
    const newApproach = oldRider.approachLegs.map((leg) =>
      reResolveLeg(leg, oldRider.riderId, itinerary.serviceDate, index, newOverlay, reasons),
    );
    const oldShared = oldRider.legs.slice(oldRider.approachLegs.length);
    const newShared =
      oldShared.length > 0
        ? oldShared.map((leg) =>
            reResolveLeg(leg, oldRider.riderId, itinerary.serviceDate, index, newOverlay, reasons),
          )
        : oldRider.sharedLeg
          ? [
              reResolveLeg(
                oldRider.sharedLeg,
                oldRider.riderId,
                itinerary.serviceDate,
                index,
                newOverlay,
                reasons,
              ),
            ]
          : [];

    resolvedApproachLegsPerRider.push(newApproach);
    resolvedSharedLegsPerRider.push(newShared);
  }

  // Determine updated meetTimeSec
  let meetTimeSec = itinerary.meetTimeSec;
  if (itinerary.kind === "same-train" && itinerary.sharedTripId) {
    const trip = index.tripById.get(itinerary.sharedTripId);
    if (trip) {
      const resolved = resolveTripSchedule(trip, index, newOverlay, itinerary.serviceDate);
      if (!resolved.canceled) {
        const meetStop = resolved.stops.find(
          (s) => !s.skipped && s.stationId === itinerary.meetStationId,
        );
        if (meetStop) {
          meetTimeSec = meetStop.departureSec;
        }
      }
    }
  } else if (itinerary.kind === "nexus-board") {
    const firstShared = resolvedSharedLegsPerRider.find((ls) => ls.length > 0)?.[0];
    if (firstShared) {
      // Find the meet station stop departure time
      const trip = index.tripById.get(firstShared.tripId);
      if (trip) {
        const resolved = resolveTripSchedule(trip, index, newOverlay, itinerary.serviceDate);
        const stopAtMeet = resolved.stops.find(
          (s) => !s.skipped && s.stationId === itinerary.meetStationId,
        );
        if (stopAtMeet) {
          meetTimeSec = stopAtMeet.departureSec;
        }
      }
    }
  } else {
    // nexus-meet
    let maxArr = -Infinity;
    for (let i = 0; i < itinerary.riders.length; i++) {
      const app = resolvedApproachLegsPerRider[i]!;
      if (app.length > 0) {
        maxArr = Math.max(maxArr, app[app.length - 1]!.arrivalSec);
      }
    }
    if (Number.isFinite(maxArr)) {
      meetTimeSec = maxArr;
    }
  }

  // Verify every internal transfer and meet transfer, and build updated rider drafts
  const reqRidersMap = new Map(itinerary.request.riders.map((r) => [r.id, r]));
  const drafts = itinerary.riders.map((oldRider, rIdx) => {
    const reqRider = reqRidersMap.get(oldRider.riderId) ?? {
      id: oldRider.riderId,
      origin: oldRider.origin,
      earliestDepartureSec: itinerary.request.timeSec,
    };
    const approachLegs = resolvedApproachLegsPerRider[rIdx]!;
    const sharedLegs = resolvedSharedLegsPerRider[rIdx]!;
    const sharedLeg = sharedLegs[0] ?? null;

    const approachTransfers: TripTransfer[] = [];
    for (let i = 0; i < approachLegs.length - 1; i++) {
      const prev = approachLegs[i]!;
      const next = approachLegs[i + 1]!;
      const minXfer = getTransferTimeSec(
        index,
        prev.destinationPlatformStopId,
        next.originPlatformStopId,
        prev.routeId,
        next.routeId,
        BUS_XFER_OPTS,
      );
      const waitSec = next.departureSec - prev.arrivalSec;
      const marginSec = minXfer === null ? -1 : waitSec - minXfer;
      if (minXfer === null || marginSec < 0) {
        reasons.push({
          riderId: oldRider.riderId,
          kind: "MISSED_TRANSFER",
          stationId: prev.destinationStationId,
          tripId: next.tripId,
          marginSec,
          message: `Missed transfer at ${prev.destinationStationId} onto trip ${next.tripId} (margin ${marginSec}s)`,
        });
      }
      approachTransfers.push({
        stationId: prev.destinationStationId,
        fromPlatformStopId: prev.destinationPlatformStopId,
        fromPlatformCode: prev.destinationPlatformCode,
        toPlatformStopId: next.originPlatformStopId,
        toPlatformCode: next.originPlatformCode,
        fromRouteId: prev.routeId,
        toRouteId: next.routeId,
        minTransferSec: minXfer ?? 0,
        waitSec,
        marginSec,
      });
    }

    const allTransfers = [...approachTransfers];
    let meetWaitSec = 0;
    let lockedAnchorArrSec: number | null = null;
    if (itinerary.kind === "nexus-board" && approachLegs.length > 0 && sharedLeg) {
      const lastApp = approachLegs[approachLegs.length - 1]!;
      const minXfer = getTransferTimeSec(
        index,
        lastApp.destinationPlatformStopId,
        sharedLeg.originPlatformStopId,
        lastApp.routeId,
        sharedLeg.routeId,
        BUS_XFER_OPTS,
      );
      const waitSec = sharedLeg.departureSec - lastApp.arrivalSec;
      const marginSec = minXfer === null ? -1 : waitSec - minXfer;
      if (minXfer === null || marginSec < 0) {
        reasons.push({
          riderId: oldRider.riderId,
          kind: "MISSED_MEET_TRAIN",
          stationId: itinerary.meetStationId,
          tripId: sharedLeg.tripId,
          marginSec,
          message: `Missed shared train ${sharedLeg.tripId} at ${itinerary.meetStationId} (margin ${marginSec}s)`,
        });
      }
      meetWaitSec = waitSec;
      allTransfers.push({
        stationId: itinerary.meetStationId,
        fromPlatformStopId: lastApp.destinationPlatformStopId,
        fromPlatformCode: lastApp.destinationPlatformCode,
        toPlatformStopId: sharedLeg.originPlatformStopId,
        toPlatformCode: sharedLeg.originPlatformCode,
        fromRouteId: lastApp.routeId,
        toRouteId: sharedLeg.routeId,
        minTransferSec: minXfer ?? 0,
        waitSec,
        marginSec,
      });
    } else if (
      itinerary.kind === "nexus-board" &&
      approachLegs.length === 0 &&
      sharedLeg &&
      reqRider.lockedTrip &&
      reqRider.lockedTrip.tripId !== sharedLeg.tripId &&
      oldRider.transfers.length > 0
    ) {
      const lockedTrip = index.tripById.get(reqRider.lockedTrip.tripId);
      const resolvedLocked = lockedTrip
        ? resolveTripSchedule(lockedTrip, index, newOverlay, itinerary.serviceDate)
        : undefined;
      const anchorStop = resolvedLocked?.stops[reqRider.lockedTrip.currentStopIndex];
      if (!resolvedLocked || resolvedLocked.canceled) {
        reasons.push({
          riderId: oldRider.riderId,
          kind: "TRIP_CANCELED",
          tripId: reqRider.lockedTrip.tripId,
          message: `Trip ${reqRider.lockedTrip.tripId} was canceled`,
        });
        lockedAnchorArrSec = oldRider.arrivalAtMeetSec;
      } else if (!anchorStop || anchorStop.skipped) {
        reasons.push({
          riderId: oldRider.riderId,
          kind: "STOP_SKIPPED",
          stationId: itinerary.meetStationId,
          tripId: reqRider.lockedTrip.tripId,
          message: `Stop ${itinerary.meetStationId} skipped on trip ${reqRider.lockedTrip.tripId}`,
        });
        lockedAnchorArrSec = oldRider.arrivalAtMeetSec;
      } else {
        lockedAnchorArrSec = anchorStop.arrivalSec;
        const minXfer = getTransferTimeSec(
          index,
          anchorStop.platformStopId,
          sharedLeg.originPlatformStopId,
          resolvedLocked.route.routeId,
          sharedLeg.routeId,
          BUS_XFER_OPTS,
        );
        const waitSec = sharedLeg.departureSec - lockedAnchorArrSec;
        const marginSec = minXfer === null ? -1 : waitSec - minXfer;
        if (minXfer === null || marginSec < 0) {
          reasons.push({
            riderId: oldRider.riderId,
            kind: "MISSED_MEET_TRAIN",
            stationId: itinerary.meetStationId,
            tripId: sharedLeg.tripId,
            marginSec,
            message: `Missed shared train ${sharedLeg.tripId} at ${itinerary.meetStationId} (margin ${marginSec}s)`,
          });
        }
        meetWaitSec = waitSec;
        allTransfers.push({
          stationId: itinerary.meetStationId,
          fromPlatformStopId: anchorStop.platformStopId,
          fromPlatformCode: anchorStop.platformCode,
          toPlatformStopId: sharedLeg.originPlatformStopId,
          toPlatformCode: sharedLeg.originPlatformCode,
          fromRouteId: resolvedLocked.route.routeId,
          toRouteId: sharedLeg.routeId,
          minTransferSec: minXfer ?? 0,
          waitSec,
          marginSec,
        });
      }
    }

    // Verify every transfer between shared-tail legs after meeting
    for (let i = 0; i < sharedLegs.length - 1; i++) {
      const prev = sharedLegs[i]!;
      const next = sharedLegs[i + 1]!;
      const minXfer = getTransferTimeSec(
        index,
        prev.destinationPlatformStopId,
        next.originPlatformStopId,
        prev.routeId,
        next.routeId,
        BUS_XFER_OPTS,
      );
      const waitSec = next.departureSec - prev.arrivalSec;
      const marginSec = minXfer === null ? -1 : waitSec - minXfer;
      if (minXfer === null || marginSec < 0) {
        reasons.push({
          riderId: oldRider.riderId,
          kind: "MISSED_TRANSFER",
          stationId: prev.destinationStationId,
          tripId: next.tripId,
          marginSec,
          message: `Missed shared transfer at ${prev.destinationStationId} onto trip ${next.tripId} (margin ${marginSec}s)`,
        });
      }
      allTransfers.push({
        stationId: prev.destinationStationId,
        fromPlatformStopId: prev.destinationPlatformStopId,
        fromPlatformCode: prev.destinationPlatformCode,
        toPlatformStopId: next.originPlatformStopId,
        toPlatformCode: next.originPlatformCode,
        fromRouteId: prev.routeId,
        toRouteId: next.routeId,
        minTransferSec: minXfer ?? 0,
        waitSec,
        marginSec,
      });
    }

    const legs = [...approachLegs, ...sharedLegs];
    const departureSec =
      lockedAnchorArrSec ??
      (legs.length > 0 ? legs[0]!.departureSec : reqRider.earliestDepartureSec);

    let arrivalAtMeetSec: number;
    if (itinerary.kind === "same-train") {
      arrivalAtMeetSec = meetTimeSec;
    } else if (itinerary.kind === "nexus-board") {
      if (approachLegs.length > 0) {
        arrivalAtMeetSec = approachLegs[approachLegs.length - 1]!.arrivalSec;
      } else if (lockedAnchorArrSec !== null) {
        arrivalAtMeetSec = lockedAnchorArrSec;
      } else if (oldRider.origin === itinerary.meetStationId) {
        arrivalAtMeetSec = meetTimeSec;
      } else if (sharedLeg) {
        // Rider rode shared train directly into/through meetStationId: match planSync's meetStop.arrivalSec
        const sharedTrip = index.tripById.get(sharedLeg.tripId);
        const resolvedShared = sharedTrip
          ? resolveTripSchedule(sharedTrip, index, newOverlay, itinerary.serviceDate)
          : undefined;
        let stopAtMeetArr = meetTimeSec;
        if (resolvedShared && !resolvedShared.canceled) {
          for (
            let k = sharedLeg.originStopIndex;
            k <= sharedLeg.destinationStopIndex && k < resolvedShared.stops.length;
            k++
          ) {
            const st = resolvedShared.stops[k]!;
            if (!st.skipped && st.stationId === itinerary.meetStationId) {
              stopAtMeetArr = st.arrivalSec;
              break;
            }
          }
        }
        arrivalAtMeetSec = stopAtMeetArr;
      } else {
        arrivalAtMeetSec = meetTimeSec;
      }
    } else {
      // nexus-meet
      arrivalAtMeetSec =
        approachLegs.length > 0
          ? approachLegs[approachLegs.length - 1]!.arrivalSec
          : reqRider.earliestDepartureSec;
      meetWaitSec = Math.max(0, meetTimeSec - arrivalAtMeetSec);
    }

    const finalArrivalSec =
      itinerary.destination !== null && sharedLegs.length > 0
        ? sharedLegs[sharedLegs.length - 1]!.arrivalSec
        : meetTimeSec;

    return {
      rider: reqRider,
      approachLegs,
      approachTransfers,
      sharedLeg,
      legs,
      transfers: allTransfers,
      departureSec,
      arrivalAtMeetSec,
      finalArrivalSec,
      meetWaitSec,
    };
  });

  const updatedItinerary = scoreAndFinalizeSync(
    index,
    itinerary.kind,
    itinerary.meetStationId,
    itinerary.sharedTripId,
    itinerary.sharedLineId,
    meetTimeSec,
    itinerary.destination,
    itinerary.request,
    drafts,
  );

  const replanRequest: PlanSyncParams =
    options?.nowSec !== undefined
      ? {
          ...itinerary.request,
          timeSec: Math.max(itinerary.request.timeSec, options.nowSec),
          riders: itinerary.request.riders.map((r) => ({
            ...r,
            earliestDepartureSec: Math.max(r.earliestDepartureSec, options.nowSec!),
          })),
        }
      : { ...itinerary.request };

  if (reasons.length > 0) {
    const newItinerary = planSync(data, newOverlay, replanRequest);
    return {
      status: "BROKEN",
      newItinerary,
      brokenItinerary: updatedItinerary,
      reasons,
    };
  }

  const metricScore = (it: SyncItinerary) =>
    it.request.priority === "fastest" || it.destination === null
      ? it.scoreSec
      : computeMeetAsapScore(it);
  const maxTimeShiftSec = computeMaxTimeShift(itinerary, updatedItinerary);
  const shouldCheckRival = options?.checkRival ?? maxTimeShiftSec > 0;
  const rival = shouldCheckRival ? planSync(data, newOverlay, replanRequest) : null;
  const planChanged = rival !== null && !isSameSyncPlan(updatedItinerary, rival);
  const scoreImprovementSec = rival ? metricScore(updatedItinerary) - metricScore(rival) : 0;

  if (planChanged && rival !== null && scoreImprovementSec >= hysteresisSec) {
    return {
      status: "ADJUSTED",
      itinerary: rival,
      previousItinerary: itinerary,
      planChanged: true,
      maxTimeShiftSec,
      scoreImprovementSec,
    };
  }

  if (maxTimeShiftSec >= timeShiftToleranceSec) {
    return {
      status: "ADJUSTED",
      itinerary: updatedItinerary,
      previousItinerary: itinerary,
      planChanged: false,
      maxTimeShiftSec,
      scoreImprovementSec: 0,
    };
  }

  return {
    status: "SYNC_OK",
    itinerary: updatedItinerary,
    maxTimeShiftSec,
  };
}
