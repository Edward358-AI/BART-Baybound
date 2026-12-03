import { describe, expect, it } from "vitest";

import { scheduleStatus } from "./schedule-status";

const CURRENT = "google_transit_20260810-20270108_v04.zip";

describe("scheduleStatus", () => {
  it("reports no change when BART's link points to our file", () => {
    const status = scheduleStatus({
      currentFile: CURRENT,
      location: `https://www.bart.gov/sites/default/files/2026-11/${CURRENT}`,
      calendarEndDate: "20270110",
      today: "20261203",
    });
    expect(status).toEqual({ latestFile: CURRENT, changed: false, daysLeft: 38, expiring: false });
  });

  it("detects a new revision from a relative redirect", () => {
    const status = scheduleStatus({
      currentFile: CURRENT,
      location: "/dev/schedules/google_transit_20260810-20270108_v05.zip",
      calendarEndDate: "20270110",
      today: "20261203",
    });
    expect(status.changed).toBe(true);
    expect(status.latestFile).toBe("google_transit_20260810-20270108_v05.zip");
  });

  it("warns when the schedule is about to run out and BART has nothing newer", () => {
    const params = { calendarEndDate: "20270110", today: "20270104" };
    const same = scheduleStatus({ ...params, currentFile: CURRENT, location: CURRENT });
    expect(same.daysLeft).toBe(6);
    expect(same.expiring).toBe(true);
    const newer = scheduleStatus({
      ...params,
      currentFile: CURRENT,
      location: "google_transit_20270111-20270605_v01.zip",
    });
    expect(newer.expiring).toBe(false);
  });

  it("rejects a redirect that isn't a GTFS zip", () => {
    const base = { currentFile: CURRENT, calendarEndDate: "20270110", today: "20261203" };
    expect(() => scheduleStatus({ ...base, location: null })).toThrow();
    expect(() =>
      scheduleStatus({ ...base, location: "https://www.bart.gov/maintenance.html" }),
    ).toThrow();
  });
});
