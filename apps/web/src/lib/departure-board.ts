import type { EnrichedDeparture } from "./types";

export interface PlatformGroup {
  platformCode: string;
  direction: string;
  rows: EnrichedDeparture[];
}

/**
 * Group station departures by platform + direction, sort each platform chronologically,
 * and order platforms numerically (`"1"`, `"2"`, `"3"`, `"4"`).
 */
export function groupDeparturesByPlatform(rows: readonly EnrichedDeparture[]): PlatformGroup[] {
  const map = new Map<string, PlatformGroup>();
  for (const dep of rows) {
    const key = `${dep.platformCode}::${dep.direction}`;
    let group = map.get(key);
    if (!group) {
      group = {
        platformCode: dep.platformCode,
        direction: dep.direction,
        rows: [],
      };
      map.set(key, group);
    }
    group.rows.push(dep);
  }

  const list = Array.from(map.values()).map((g) => ({
    ...g,
    rows: [...g.rows].sort((a, b) => {
      if (a.departureSec > 0 && b.departureSec > 0) {
        return a.departureSec - b.departureSec;
      }
      return a.minutes - b.minutes;
    }),
  }));

  list.sort((a, b) => a.platformCode.localeCompare(b.platformCode, undefined, { numeric: true }));
  return list;
}

/**
 * Compact dashboard boards show all active platforms (1–4) with 2 rows per platform
 * (3 rows when a station has only 1 platform so the card doesn't feel sparse).
 */
export function compactPlatformLimit(platformCount: number): number {
  return platformCount <= 1 ? 3 : 2;
}
