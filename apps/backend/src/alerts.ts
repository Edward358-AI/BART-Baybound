import type { StationId } from "@tidebound/bart-data";
import type { TripItinerary } from "@tidebound/bart-math";

import type { ServiceAlert } from "./stores/types";

/**
 * Filter active alerts relevant to a planned `TripItinerary` (matching any
 * traversed line, leg endpoint station, or system-wide GTFS-RT alert).
 */
export function findAlertsForItinerary(
  itinerary: TripItinerary,
  alerts: ServiceAlert[],
): ServiceAlert[] {
  const touchedLines = new Set<string>();
  const touchedStations = new Set<StationId>([itinerary.origin, itinerary.destination]);

  for (const leg of itinerary.legs) {
    touchedLines.add(leg.lineId);
    touchedStations.add(leg.originStationId);
    touchedStations.add(leg.destinationStationId);
  }

  return alerts.filter((alert) => {
    if (
      alert.source === "gtfs-rt" &&
      alert.affectedLineIds.length === 0 &&
      alert.affectedStationIds.length === 0
    ) {
      return true;
    }
    return (
      alert.affectedLineIds.some((id) => touchedLines.has(id)) ||
      alert.affectedStationIds.some((id) => touchedStations.has(id))
    );
  });
}

/**
 * Filter active alerts relevant to a specific station (including any line
 * serving it and system-wide GTFS-RT advisories).
 */
export function findAlertsForStation(
  stationId: StationId,
  lineIds: string[],
  alerts: ServiceAlert[],
): ServiceAlert[] {
  const lineSet = new Set(lineIds);
  return alerts.filter((alert) => {
    if (
      alert.source === "gtfs-rt" &&
      alert.affectedLineIds.length === 0 &&
      alert.affectedStationIds.length === 0
    ) {
      return true;
    }
    if (alert.affectedStationIds.includes(stationId)) {
      return true;
    }
    return alert.affectedLineIds.some((id) => lineSet.has(id));
  });
}
