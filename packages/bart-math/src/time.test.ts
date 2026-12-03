import type { ServiceCalendar } from "@tidebound/bart-data";
import { describe, expect, it } from "vitest";

import {
  formatServiceTime,
  gtfsWeekdayIndex,
  isServiceActiveOnDate,
  parseGtfsDate,
  serviceClockToEpochSec,
  shiftGtfsDate,
  toServiceClock,
} from "./time";

describe("GTFS date utilities", () => {
  it("parses, shifts, and computes weekday indices accurately", () => {
    expect(parseGtfsDate("20261119")).toEqual({ year: 2026, month: 11, day: 19 });
    expect(() => parseGtfsDate("2026-11-19")).toThrow();
    expect(() => parseGtfsDate("20260230")).toThrow();

    expect(shiftGtfsDate("20260101", -1)).toBe("20251231");
    expect(shiftGtfsDate("20261231", 1)).toBe("20270101");

    // 2026-11-19 is a Thursday (index 3 in Mon=0..Sun=6)
    expect(gtfsWeekdayIndex("20261116")).toBe(0); // Mon
    expect(gtfsWeekdayIndex("20261119")).toBe(3); // Thu
    expect(gtfsWeekdayIndex("20261121")).toBe(5); // Sat
    expect(gtfsWeekdayIndex("20261122")).toBe(6); // Sun
  });

  it("evaluates service calendars with date bounds and holiday exceptions", () => {
    const weekdayCal: ServiceCalendar = {
      days: [1, 1, 1, 1, 1, 0, 0],
      startDate: "20260810",
      endDate: "20270108",
      added: [],
      removed: ["20261126", "20261225"],
      description: "Weekday",
    };
    const sundayCal: ServiceCalendar = {
      days: [0, 0, 0, 0, 0, 0, 1],
      startDate: "20260823",
      endDate: "20270110",
      added: ["20261126", "20261225"],
      removed: ["20260913"],
      description: "Sunday",
    };

    expect(isServiceActiveOnDate(weekdayCal, "20261119")).toBe(true);
    expect(isServiceActiveOnDate(weekdayCal, "20261121")).toBe(false);
    expect(isServiceActiveOnDate(weekdayCal, "20260809")).toBe(false);
    expect(isServiceActiveOnDate(weekdayCal, "20270109")).toBe(false);

    // Thanksgiving Thursday 2026-11-26 runs Sunday schedule instead of Weekday
    expect(isServiceActiveOnDate(weekdayCal, "20261126")).toBe(false);
    expect(isServiceActiveOnDate(sundayCal, "20261126")).toBe(true);
    expect(isServiceActiveOnDate(sundayCal, "20260913")).toBe(false);
  });
});

describe("ServiceClock conversions", () => {
  it("converts daytime PST and PDT instants cleanly", () => {
    // 2026-11-19 08:30:00 PST (UTC-8) -> 16:30:00Z
    const pstDate = new Date("2026-11-19T16:30:00Z");
    const pstClock = toServiceClock(pstDate);
    expect(pstClock).toEqual({ serviceDate: "20261119", timeSec: 8 * 3600 + 30 * 60 });
    expect(serviceClockToEpochSec(pstClock)).toBe(Math.floor(pstDate.getTime() / 1000));

    // 2026-09-22 08:30:00 PDT (UTC-7) -> 15:30:00Z
    const pdtDate = new Date("2026-09-22T15:30:00Z");
    const pdtClock = toServiceClock(pdtDate);
    expect(pdtClock).toEqual({ serviceDate: "20260922", timeSec: 8 * 3600 + 30 * 60 });
    expect(serviceClockToEpochSec(pdtClock)).toBe(Math.floor(pdtDate.getTime() / 1000));
  });

  it("rolls post-midnight trains (00:00–02:59) back to the previous service day", () => {
    // 2026-11-20 00:45:00 PST -> 2026-11-20T08:45:00Z -> serviceDate 20261119 at 24:45 (89100s)
    const lateNight = new Date("2026-11-20T08:45:00Z");
    const clock = toServiceClock(lateNight);
    expect(clock).toEqual({ serviceDate: "20261119", timeSec: 24 * 3600 + 45 * 60 });
    expect(serviceClockToEpochSec(clock)).toBe(Math.floor(lateNight.getTime() / 1000));
    expect(formatServiceTime(clock.timeSec)).toBe("24:45");
  });

  it("handles US DST Spring Forward and Fall Back service days accurately", () => {
    // 2026-03-08 is Spring Forward in America/Los_Angeles (02:00 -> 03:00)
    // 08:00:00 PDT = 15:00:00Z
    const springMorning = new Date("2026-03-08T15:00:00Z");
    const springClock = toServiceClock(springMorning);
    expect(springClock).toEqual({ serviceDate: "20260308", timeSec: 8 * 3600 });
    expect(serviceClockToEpochSec(springClock)).toBe(Math.floor(springMorning.getTime() / 1000));

    // 2026-11-01 is Fall Back (02:00 PDT -> 01:00 PST)
    // 00:30:00 PDT = 07:30:00Z belongs to 20261031 service day
    const fallPostMidnight = new Date("2026-11-01T07:30:00Z");
    const fallPostClock = toServiceClock(fallPostMidnight);
    expect(fallPostClock).toEqual({ serviceDate: "20261031", timeSec: 24 * 3600 + 30 * 60 });
    expect(serviceClockToEpochSec(fallPostClock)).toBe(
      Math.floor(fallPostMidnight.getTime() / 1000),
    );

    // 08:00:00 PST on 2026-11-01 = 16:00:00Z
    const fallMorning = new Date("2026-11-01T16:00:00Z");
    const fallClock = toServiceClock(fallMorning);
    expect(fallClock).toEqual({ serviceDate: "20261101", timeSec: 8 * 3600 });
    expect(serviceClockToEpochSec(fallClock)).toBe(Math.floor(fallMorning.getTime() / 1000));
  });
});
