import { meta } from "@tidebound/bart-data";
import {
  getTransitIndex,
  gtfsWeekdayIndex,
  isServiceActiveOnDate,
  shiftGtfsDate,
  type BartStaticData,
} from "@tidebound/bart-math";

export function findActiveWeekday(data: BartStaticData): string {
  const services = Object.values(data.timetable.services);
  let candidate = meta.calendarStartDate;
  while (candidate <= meta.calendarEndDate) {
    if (gtfsWeekdayIndex(candidate) === 2) {
      if (services.some((cal) => isServiceActiveOnDate(cal, candidate))) {
        return candidate;
      }
    }
    candidate = shiftGtfsDate(candidate, 1);
  }
  throw new Error("No active weekday found in dataset");
}

export function findActiveTripOnCorridor(
  data: BartStaticData,
  serviceDate: string,
  originStationId: string,
  destinationStationId: string,
  minDepSec: number,
): {
  tripId: string;
  routeId: string;
  lineId: string;
  originDepSec: number;
  originPlatformCode: string;
  terminusStationId: string;
} {
  const index = getTransitIndex(data);
  const activeServices = new Set(
    Object.entries(data.timetable.services)
      .filter(([, cal]) => isServiceActiveOnDate(cal, serviceDate))
      .map(([id]) => id),
  );

  let best:
    | {
        tripId: string;
        routeId: string;
        lineId: string;
        originDepSec: number;
        originPlatformCode: string;
        terminusStationId: string;
      }
    | undefined;

  for (const trip of data.timetable.trips) {
    if (!activeServices.has(trip.serviceId)) continue;
    const route = index.routeById.get(trip.routeId);
    if (!route || route.kind === "bus") continue;

    let origIdx = -1;
    let origDep = 0;
    let origPlatCode = "1";
    for (let i = 0; i < trip.stopTimes.length - 1; i++) {
      const [pi, , dep] = trip.stopTimes[i]!;
      const plat = index.platformByIndex[pi]!;
      if (plat.stationId === originStationId && dep >= minDepSec) {
        origIdx = i;
        origDep = dep;
        origPlatCode = plat.code;
        break;
      }
    }
    if (origIdx === -1) continue;

    let hasDest = false;
    for (let j = origIdx + 1; j < trip.stopTimes.length; j++) {
      const plat = index.platformByIndex[trip.stopTimes[j]![0]]!;
      if (plat.stationId === destinationStationId) {
        hasDest = true;
        break;
      }
    }
    if (!hasDest) continue;

    const lastPlat = index.platformByIndex[trip.stopTimes[trip.stopTimes.length - 1]![0]]!;
    if (!best || origDep < best.originDepSec) {
      best = {
        tripId: trip.id,
        routeId: route.routeId,
        lineId: route.lineId,
        originDepSec: origDep,
        originPlatformCode: origPlatCode,
        terminusStationId: lastPlat.stationId,
      };
    }
  }

  if (!best) {
    throw new Error(`No trip found ${originStationId}->${destinationStationId} >= ${minDepSec}`);
  }
  return best;
}
