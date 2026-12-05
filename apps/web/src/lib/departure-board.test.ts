import { describe, expect, it } from "vitest";

import { compactPlatformLimit, groupDeparturesByPlatform } from "./departure-board";
import type { EnrichedDeparture } from "./types";

function dep(
  overrides: Partial<EnrichedDeparture> & Pick<EnrichedDeparture, "id">,
): EnrichedDeparture {
  return {
    destinationStationId: "ANTC",
    destinationName: "Antioch",
    lineId: "yellow",
    direction: "North",
    platformCode: "2",
    minutes: 5,
    departureSec: 36_300,
    delaySec: 0,
    isLeaving: false,
    length: 9,
    tripId: "trip-1",
    realtime: true,
    ...overrides,
  };
}

describe("departure-board platform grouping & compact limits", () => {
  it("keeps all platforms regardless of count (1, 2, 3, or 4) sorted numerically", () => {
    const rows: EnrichedDeparture[] = [
      dep({ id: "p3-a", platformCode: "3", direction: "North", departureSec: 36_600, minutes: 10 }),
      dep({ id: "p1-b", platformCode: "1", direction: "South", departureSec: 36_400, minutes: 6 }),
      dep({ id: "p4-a", platformCode: "4", direction: "South", departureSec: 36_500, minutes: 8 }),
      dep({ id: "p2-a", platformCode: "2", direction: "North", departureSec: 36_200, minutes: 3 }),
      dep({ id: "p1-a", platformCode: "1", direction: "South", departureSec: 36_100, minutes: 1 }),
    ];

    const groups = groupDeparturesByPlatform(rows);
    expect(groups.map((g) => g.platformCode)).toEqual(["1", "2", "3", "4"]);
    expect(groups[0]!.rows.map((r) => r.id)).toEqual(["p1-a", "p1-b"]);
  });

  it("caps compact rows to 3 for single-platform stations and 2 per platform for 2-4 platforms", () => {
    expect(compactPlatformLimit(1)).toBe(3);
    expect(compactPlatformLimit(2)).toBe(2);
    expect(compactPlatformLimit(3)).toBe(2);
    expect(compactPlatformLimit(4)).toBe(2);
  });

  it("groups mixed-direction departures onto one physical platform sorted chronologically", () => {
    const rows: EnrichedDeparture[] = [
      dep({
        id: "p1-orange-s",
        platformCode: "1",
        direction: "South",
        lineId: "orange",
        destinationName: "Berryessa",
        departureSec: 36_600,
        minutes: 10,
      }),
      dep({
        id: "p1-green-n",
        platformCode: "1",
        direction: "North",
        lineId: "green",
        destinationName: "Berryessa",
        departureSec: 36_200,
        minutes: 3,
      }),
      dep({
        id: "p2-blue-s",
        platformCode: "2",
        direction: "South",
        lineId: "blue",
        destinationName: "Daly City",
        departureSec: 36_500,
        minutes: 8,
      }),
      dep({
        id: "p2-orange-n",
        platformCode: "2",
        direction: "North",
        lineId: "orange",
        destinationName: "Richmond",
        departureSec: 36_300,
        minutes: 5,
      }),
      dep({
        id: "p3-single-n",
        platformCode: "3",
        direction: "North",
        departureSec: 36_400,
        minutes: 7,
      }),
      dep({
        id: "p4-single-s",
        platformCode: "4",
        direction: "South",
        departureSec: 36_450,
        minutes: 7,
      }),
    ];

    const groups = groupDeparturesByPlatform(rows);
    expect(groups.map((g) => g.platformCode)).toEqual(["1", "2", "3", "4"]);
    expect(groups[0]!.direction).toBe("");
    expect(groups[0]!.rows.map((r) => r.id)).toEqual(["p1-green-n", "p1-orange-s"]);
    expect(groups[1]!.direction).toBe("");
    expect(groups[1]!.rows.map((r) => r.id)).toEqual(["p2-orange-n", "p2-blue-s"]);
    expect(groups[2]!.direction).toBe("North");
    expect(groups[3]!.direction).toBe("South");
  });
});
