import type { FareTable, StationId } from "@tidebound/bart-data";

export type FareCategoryKey = "clipper" | "youth" | "senior" | "start" | (string & {});

export interface FareResult {
  origin: StationId;
  destination: StationId;
  category: string;
  cents: number;
  currency: "USD";
  fareId: string;
}

function lookupFareId(fares: FareTable, origin: StationId, destination: StationId): string {
  const row = fares.od[origin];
  if (!row) {
    throw new Error(`Unknown fare origin station "${origin}"`);
  }
  const fareId = row[destination];
  if (!fareId) {
    throw new Error(`No fare defined for ${origin} -> ${destination}`);
  }
  if (!fares.fares[fareId]) {
    throw new Error(`Missing fare entry "${fareId}" for ${origin} -> ${destination}`);
  }
  return fareId;
}

/** Look up a point-to-point fare in integer cents from `FareTable`. */
export function calculateFare(
  fares: FareTable,
  origin: StationId,
  destination: StationId,
  category: FareCategoryKey = "clipper",
): FareResult {
  const fareId = lookupFareId(fares, origin, destination);
  const priceMap = fares.fares[fareId]!;
  const cents = priceMap[category];
  if (cents === undefined) {
    throw new Error(`Unknown fare category "${category}" for ${origin} -> ${destination}`);
  }
  return {
    origin,
    destination,
    category,
    cents,
    currency: fares.currency,
    fareId,
  };
}

/** Return a map of `{ categoryKey -> cents }` for every rider category on an OD pair. */
export function calculateAllFares(
  fares: FareTable,
  origin: StationId,
  destination: StationId,
): Record<string, number> {
  const fareId = lookupFareId(fares, origin, destination);
  return { ...fares.fares[fareId]! };
}

/** Format integer cents as USD currency string (e.g. `425` -> `"$4.25"`). */
export function formatCents(cents: number): string {
  const rounded = Math.round(cents);
  const sign = rounded < 0 ? "-" : "";
  const abs = Math.abs(rounded);
  const dollars = Math.floor(abs / 100);
  const remainder = String(abs % 100).padStart(2, "0");
  return `${sign}$${dollars}.${remainder}`;
}
