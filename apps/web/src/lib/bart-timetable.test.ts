import { describe, expect, it } from "vitest";

import { getStationTimetable } from "./bart-timetable";

describe("getStationTimetable", () => {
  it("excludes expired and one-day special schedules and bus bridges on weekends", () => {
    const groups = getStationTimetable("EMBR");
    const saturday = groups.find((g) => g.dayType === "saturday")!;
    const sunday = groups.find((g) => g.dayType === "sunday")!;

    // Primary Saturday calendar runs ~336 trains through Embarcadero (never merged 691) and no bus routes.
    const satCount = saturday.destinations.reduce((sum, d) => sum + d.timesSec.length, 0);
    expect(satCount).toBeGreaterThan(250);
    expect(satCount).toBeLessThan(450);
    expect(saturday.destinations.every((d) => !d.lineId.startsWith("bridge"))).toBe(true);

    const sunCount = sunday.destinations.reduce((sum, d) => sum + d.timesSec.length, 0);
    expect(sunCount).toBeGreaterThan(200);
    expect(sunCount).toBeLessThan(450);

    // Keys shared headsigns (e.g. multiple lines to Daly City) separately by lineId
    const dalyLines = saturday.destinations
      .filter((d) => d.headsign === "Daly City")
      .map((d) => d.lineId);
    expect(dalyLines.length).toBeGreaterThan(1);
    expect(new Set(dalyLines).size).toBe(dalyLines.length);
  });

  it("still includes OAK connector (grey) schedules at Coliseum", () => {
    const groups = getStationTimetable("COLS");
    const saturday = groups.find((g) => g.dayType === "saturday")!;
    expect(saturday.destinations.some((d) => d.lineId === "grey")).toBe(true);
  });
});
