import type { EnrichedDeparture } from "./types";

export interface PlatformGroup {
  platformCode: string;
  direction: string;
  rows: EnrichedDeparture[];
}

/**
 * Group station departures by physical platform, sort each platform chronologically,
 * and order platforms numerically (`"1"`, `"2"`, `"3"`, `"4"`).
 * Preserves `direction` when every departure on the platform shares one non-empty
 * direction; otherwise sets `direction` to `""` (e.g. mixed `"North"` / `"South"`).
 */
export function groupDeparturesByPlatform(rows: readonly EnrichedDeparture[]): PlatformGroup[] {
  const map = new Map<string, EnrichedDeparture[]>();
  for (const dep of rows) {
    let bucket = map.get(dep.platformCode);
    if (!bucket) {
      bucket = [];
      map.set(dep.platformCode, bucket);
    }
    bucket.push(dep);
  }

  const list: PlatformGroup[] = Array.from(map.entries()).map(([platformCode, groupRows]) => {
    const directions = new Set(groupRows.map((d) => d.direction.trim()).filter(Boolean));
    const direction = directions.size === 1 ? Array.from(directions)[0]! : "";
    return {
      platformCode,
      direction,
      rows: [...groupRows].sort((a, b) => {
        if (a.departureSec > 0 && b.departureSec > 0) {
          return a.departureSec - b.departureSec;
        }
        return a.minutes - b.minutes;
      }),
    };
  });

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
