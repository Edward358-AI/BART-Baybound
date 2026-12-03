import type { StationId, Trip } from "@tidebound/bart-data";

import { getTransitIndex } from "./index-data";
import type { BartStaticData } from "./types";

const orderCache = new WeakMap<BartStaticData, Map<string, StationId[]>>();

/**
 * A line's stations in travel order for one direction: the stops of its longest trip that way.
 * Shorter patterns (short turns) are subsets of it.
 */
export function getLineStationOrder(
  data: BartStaticData,
  lineId: string,
  directionId: 0 | 1,
): StationId[] {
  let byKey = orderCache.get(data);
  if (!byKey) {
    byKey = new Map();
    orderCache.set(data, byKey);
  }
  const key = `${lineId}:${directionId}`;
  const cached = byKey.get(key);
  if (cached) return cached;

  const index = getTransitIndex(data);
  let longest: Trip | null = null;
  for (const trip of data.timetable.trips) {
    if (trip.directionId !== directionId) continue;
    if (index.routeById.get(trip.routeId)?.lineId !== lineId) continue;
    if (!longest || trip.stopTimes.length > longest.stopTimes.length) longest = trip;
  }

  const order: StationId[] = [];
  for (const [platformIndex] of longest?.stopTimes ?? []) {
    const stationId = index.platformByIndex[platformIndex]?.stationId;
    if (stationId && !order.includes(stationId)) order.push(stationId);
  }
  byKey.set(key, order);
  return order;
}
