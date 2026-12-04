import type { StationId } from "@tidebound/bart-data";

import {
  getActiveResolvedTrips,
  getProjectedStopDistances,
  getTransitIndex,
  resolveTripSchedule,
  resolveTripShapeId,
  type ResolvedStop,
  type ResolvedTrip,
  type TransitIndex,
} from "./index-data";
import { isServiceActiveOnDate, toServiceClock } from "./time";
import type { BartStaticData, RealtimeOverlay, ServiceClock } from "./types";

export type TrainStatus = "AT_STATION" | "IN_TRANSIT";

export interface TrainPosition {
  tripId: string;
  routeId: string;
  lineId: string;
  headsign: string;
  directionId: 0 | 1;
  lat: number;
  lng: number;
  bearingDeg: number;
  status: TrainStatus;
  previousStationId: StationId;
  nextStationId: StationId;
  nextPlatformStopId: string;
  nextPlatformCode: string;
  /** Normalized progress along the current segment (`[0, 1]`; `0` when `AT_STATION`). */
  progress: number;
  /** Realtime delay (seconds) at the active or upcoming stop. */
  delaySec: number;
  /** Seconds the predicted arrival at `nextStationId` has slipped while held (≥240 s when held). */
  heldSec?: number;
  /** Epoch ms when the current unbroken hold/creep at `nextStationId` started. */
  heldSinceMs?: number;
  /** Seconds until arrival at `nextStationId` (`0` when `AT_STATION`). */
  etaNextSec: number;
  /** True when live TripUpdate data backs this trip on a realtime line. */
  realtime: boolean;
  /** Always true: BART publishes no VehiclePositions feed, so positions are interpolated. */
  approximate: true;
}

export interface DeriveTrainPositionsOptions {
  /** Include bus-bridge trips (default: false). */
  includeBus?: boolean;
  /** Optionally filter to a single line slug (e.g. "yellow"). */
  lineId?: string;
  /**
   * When true and `overlay.trips` is non-empty (live GTFS-RT data is flowing), omit trips on
   * realtime lines that have no TripUpdate of their own — unless the train is currently at or
   * next to a platform in `overlay.unmatchedStopIds` (e.g. BART's Antioch extension).
   * Non-realtime lines (e.g. Grey / OAK) and empty overlays still use the timetable.
   */
  hideUnconfirmedRealtime?: boolean;
}

const MAX_SHAPE_SNAP_ERROR_M = 500;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function clamp01(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return x;
}

function bearingDegrees(lat1: number, lng1: number, lat2: number, lng2: number): number {
  if (lat1 === lat2 && lng1 === lng2) {
    return 0;
  }
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLambda = (lng2 - lng1) * DEG_TO_RAD;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const deg = (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
  return Number.isFinite(deg) ? deg : 0;
}

function interpolateAlongShape(
  shape: Array<[number, number, number]>,
  targetDist: number,
  fallbackLatA: number,
  fallbackLngA: number,
  fallbackLatB: number,
  fallbackLngB: number,
): { lat: number; lng: number; bearingDeg: number } {
  if (shape.length < 2) {
    return {
      lat: fallbackLatA,
      lng: fallbackLngA,
      bearingDeg: bearingDegrees(fallbackLatA, fallbackLngA, fallbackLatB, fallbackLngB),
    };
  }
  const first = shape[0]!;
  const last = shape[shape.length - 1]!;
  if (targetDist <= first[2]) {
    const next = shape[1]!;
    return {
      lat: first[0],
      lng: first[1],
      bearingDeg: bearingDegrees(first[0], first[1], next[0], next[1]),
    };
  }
  if (targetDist >= last[2]) {
    const prev = shape[shape.length - 2]!;
    return {
      lat: last[0],
      lng: last[1],
      bearingDeg: bearingDegrees(prev[0], prev[1], last[0], last[1]),
    };
  }

  let lo = 0;
  let hi = shape.length - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const aDist = shape[mid]![2];
    const bDist = shape[mid + 1]![2];
    if (targetDist < aDist) {
      hi = mid - 1;
    } else if (targetDist > bDist) {
      lo = mid + 1;
    } else {
      const span = bDist - aDist;
      const frac = span > 0 ? (targetDist - aDist) / span : 0;
      const a = shape[mid]!;
      const b = shape[mid + 1]!;
      const lat = a[0] + frac * (b[0] - a[0]);
      const lng = a[1] + frac * (b[1] - a[1]);
      const bearingDeg =
        a[0] !== b[0] || a[1] !== b[1]
          ? bearingDegrees(a[0], a[1], b[0], b[1])
          : bearingDegrees(fallbackLatA, fallbackLngA, fallbackLatB, fallbackLngB);
      return { lat, lng, bearingDeg };
    }
  }

  return {
    lat: fallbackLatA,
    lng: fallbackLngA,
    bearingDeg: bearingDegrees(fallbackLatA, fallbackLngA, fallbackLatB, fallbackLngB),
  };
}

function interpolateSegmentPosition(
  resolved: ResolvedTrip,
  fromStop: ResolvedStop,
  toStop: ResolvedStop,
  progress: number,
  index: TransitIndex,
): { lat: number; lng: number; bearingDeg: number } {
  const fromPlat = index.platformByIndex[fromStop.platformIndex]!;
  const toPlat = index.platformByIndex[toStop.platformIndex]!;

  const projection = getProjectedStopDistances(resolved.trip, index);
  const shapeId = resolveTripShapeId(resolved.trip, index);
  const shape = shapeId ? index.data.shapes[shapeId] : undefined;
  if (projection && shape) {
    const errA = projection.errorsM[fromStop.stopIndex] ?? Infinity;
    const errB = projection.errorsM[toStop.stopIndex] ?? Infinity;
    const distA = projection.dists[fromStop.stopIndex] ?? 0;
    const distB = projection.dists[toStop.stopIndex] ?? 0;

    if (errA <= MAX_SHAPE_SNAP_ERROR_M && errB <= MAX_SHAPE_SNAP_ERROR_M && distA < distB) {
      const targetDist = distA + progress * (distB - distA);
      return interpolateAlongShape(
        shape,
        targetDist,
        fromPlat.lat,
        fromPlat.lng,
        toPlat.lat,
        toPlat.lng,
      );
    }
  }

  return {
    lat: fromPlat.lat + progress * (toPlat.lat - fromPlat.lat),
    lng: fromPlat.lng + progress * (toPlat.lng - fromPlat.lng),
    bearingDeg: bearingDegrees(fromPlat.lat, fromPlat.lng, toPlat.lat, toPlat.lng),
  };
}

function deriveSingleTripPosition(
  resolved: ResolvedTrip,
  timeSec: number,
  index: TransitIndex,
  unmatchedStopIds: ReadonlySet<string>,
  hideUnconfirmedRealtime = false,
): TrainPosition | null {
  if (resolved.canceled) return null;
  const stops = resolved.stops.filter((s) => !s.skipped);
  if (stops.length < 2) return null;

  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  if (timeSec < first.arrivalSec || timeSec > last.arrivalSec) {
    return null;
  }

  const isRealtime = resolved.realtime && resolved.route.realtime;

  // Check station dwells (including consecutive same-station dwell/reversal like SFIA)
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i]!;
    const next = stops[i + 1];
    const inSingleStopDwell = timeSec >= stop.arrivalSec && timeSec <= stop.departureSec;
    const inConsecutiveSameStationDwell =
      next !== undefined &&
      next.stationId === stop.stationId &&
      timeSec >= stop.arrivalSec &&
      timeSec <= next.departureSec;

    if (inSingleStopDwell || inConsecutiveSameStationDwell) {
      const touchesUnmatched = unmatchedStopIds.has(stop.platformStopId);
      if (
        hideUnconfirmedRealtime &&
        resolved.route.realtime &&
        !resolved.realtime &&
        !touchesUnmatched
      ) {
        return null;
      }
      const plat = index.platformByIndex[stop.platformIndex]!;
      let prevStation = stop.stationId;
      let refFrom = plat;
      let refTo = plat;

      // Orient bearing toward the next distinct station (or from previous distinct at terminal)
      let lookAhead: ResolvedStop | undefined;
      for (let k = i + 1; k < stops.length; k++) {
        if (stops[k]!.stationId !== stop.stationId) {
          lookAhead = stops[k];
          break;
        }
      }
      if (lookAhead) {
        refTo = index.platformByIndex[lookAhead.platformIndex]!;
      } else {
        for (let k = i - 1; k >= 0; k--) {
          if (stops[k]!.stationId !== stop.stationId) {
            prevStation = stops[k]!.stationId;
            refFrom = index.platformByIndex[stops[k]!.platformIndex]!;
            break;
          }
        }
      }

      const bearingDeg = bearingDegrees(refFrom.lat, refFrom.lng, refTo.lat, refTo.lng);
      const leavingStop = inConsecutiveSameStationDwell ? next! : stop;
      return {
        tripId: resolved.trip.id,
        routeId: resolved.route.routeId,
        lineId: resolved.route.lineId,
        headsign: resolved.destinationName,
        directionId: resolved.trip.directionId,
        lat: plat.lat,
        lng: plat.lng,
        bearingDeg,
        status: "AT_STATION",
        previousStationId: i === stops.length - 1 ? prevStation : stop.stationId,
        nextStationId: stop.stationId,
        nextPlatformStopId: stop.platformStopId,
        nextPlatformCode: stop.platformCode,
        progress: 0,
        delaySec: Math.max(stop.arrivalDelaySec, leavingStop.departureDelaySec),
        etaNextSec: 0,
        realtime: isRealtime && !touchesUnmatched,
        approximate: true,
      };
    }
  }

  // Otherwise train is between stops i and i+1
  for (let i = 0; i < stops.length - 1; i++) {
    const fromStop = stops[i]!;
    const toStop = stops[i + 1]!;
    if (timeSec > fromStop.departureSec && timeSec < toStop.arrivalSec) {
      const touchesUnmatched =
        unmatchedStopIds.has(fromStop.platformStopId) ||
        unmatchedStopIds.has(toStop.platformStopId);
      if (
        hideUnconfirmedRealtime &&
        resolved.route.realtime &&
        !resolved.realtime &&
        !touchesUnmatched
      ) {
        return null;
      }
      const span = toStop.arrivalSec - fromStop.departureSec;
      const progress = span > 0 ? clamp01((timeSec - fromStop.departureSec) / span) : 0;
      const { lat, lng, bearingDeg } = interpolateSegmentPosition(
        resolved,
        fromStop,
        toStop,
        progress,
        index,
      );
      return {
        tripId: resolved.trip.id,
        routeId: resolved.route.routeId,
        lineId: resolved.route.lineId,
        headsign: resolved.destinationName,
        directionId: resolved.trip.directionId,
        lat,
        lng,
        bearingDeg,
        status: "IN_TRANSIT",
        previousStationId: fromStop.stationId,
        nextStationId: toStop.stationId,
        nextPlatformStopId: toStop.platformStopId,
        nextPlatformCode: toStop.platformCode,
        progress,
        delaySec: toStop.arrivalDelaySec,
        etaNextSec: Math.max(0, toStop.arrivalSec - timeSec),
        realtime: isRealtime && !touchesUnmatched,
        approximate: true,
      };
    }
  }

  return null;
}

/**
 * Derive approximate positions for all trains active at `now` from
 * `(staticData, overlay, now)`.
 */
export function deriveTrainPositions(
  data: BartStaticData,
  overlay: RealtimeOverlay,
  now: Date | ServiceClock,
  options?: DeriveTrainPositionsOptions,
): TrainPosition[] {
  const clock = toServiceClock(now);
  const index = getTransitIndex(data);
  const includeBus = options?.includeBus ?? false;
  const lineFilter = options?.lineId?.toLowerCase();
  const shouldHideUnconfirmed =
    Boolean(options?.hideUnconfirmedRealtime) && Object.keys(overlay.trips).length > 0;

  const activeTrips = getActiveResolvedTrips(index, overlay, clock.serviceDate, {
    includeBus,
  });

  const unmatched = new Set(overlay.unmatchedStopIds);
  const positions: TrainPosition[] = [];
  for (const resolved of activeTrips) {
    if (lineFilter && resolved.route.lineId !== lineFilter) {
      continue;
    }
    const pos = deriveSingleTripPosition(
      resolved,
      clock.timeSec,
      index,
      unmatched,
      shouldHideUnconfirmed,
    );
    if (pos) {
      positions.push(pos);
    }
  }

  positions.sort((a, b) => (a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0));
  return positions;
}

export interface UpcomingStop {
  stopIndex: number;
  stationId: string;
  platformStopId: string;
  platformCode: string;
  scheduledArrivalSec: number;
  arrivalSec: number;
  delaySec: number;
  skipped: boolean;
}

function resolveTripForClock(
  data: BartStaticData,
  overlay: RealtimeOverlay,
  tripId: string,
  now: Date | ServiceClock,
) {
  const clock = toServiceClock(now);
  const index = getTransitIndex(data);
  const trip = index.tripById.get(tripId);
  if (!trip) return null;

  const calendar = data.timetable.services[trip.serviceId];
  if (!calendar || !isServiceActiveOnDate(calendar, clock.serviceDate)) {
    return null;
  }

  return {
    clock,
    index,
    resolved: resolveTripSchedule(trip, index, overlay, clock.serviceDate),
  };
}

/** Derive the approximate position of a single train `tripId` at `now`, or `null` if inactive. */
export function deriveTrainPosition(
  data: BartStaticData,
  overlay: RealtimeOverlay,
  tripId: string,
  now: Date | ServiceClock,
): TrainPosition | null {
  const ctx = resolveTripForClock(data, overlay, tripId, now);
  if (!ctx) return null;
  return deriveSingleTripPosition(
    ctx.resolved,
    ctx.clock.timeSec,
    ctx.index,
    new Set(overlay.unmatchedStopIds),
  );
}

/** Derive remaining scheduled/live stops for an active train `tripId` at `now`, or `null` if inactive/canceled. */
export function deriveUpcomingStops(
  data: BartStaticData,
  overlay: RealtimeOverlay,
  tripId: string,
  now: Date | ServiceClock,
): UpcomingStop[] | null {
  const ctx = resolveTripForClock(data, overlay, tripId, now);
  if (!ctx || ctx.resolved.canceled) return null;

  const nonSkipped = ctx.resolved.stops.filter((s) => !s.skipped);
  if (nonSkipped.length === 0) return null;

  const firstStop = nonSkipped[0]!;
  const lastStop = nonSkipped[nonSkipped.length - 1]!;
  const { timeSec } = ctx.clock;
  if (timeSec < firstStop.arrivalSec || timeSec > lastStop.arrivalSec) {
    return null;
  }

  const upcoming: UpcomingStop[] = [];
  for (const stop of ctx.resolved.stops) {
    const compareSec = stop.skipped ? stop.scheduledArrivalSec : stop.arrivalSec;
    if (compareSec < timeSec) continue;
    upcoming.push({
      stopIndex: stop.stopIndex,
      stationId: stop.stationId,
      platformStopId: stop.platformStopId,
      platformCode: stop.platformCode,
      scheduledArrivalSec: stop.scheduledArrivalSec,
      arrivalSec: stop.arrivalSec,
      delaySec: stop.arrivalDelaySec,
      skipped: stop.skipped,
    });
  }
  return upcoming;
}
