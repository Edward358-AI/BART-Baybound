import { serviceClockToEpochSec } from "@tidebound/bart-math";
import { describe, expect, it } from "vitest";

import {
  evaluateStopAlarms,
  isStopAlarmLeadSelectable,
  resolveAvailableLeadMinutes,
} from "./stop-alarm-logic";
import type { StopAlarm } from "./types";

describe("evaluateStopAlarms", () => {
  const yesterday = "20261202";
  const today = "20261203";

  const makeAlarm = (overrides: Partial<StopAlarm>): StopAlarm => ({
    id: "a1",
    tripId: "T1",
    lineId: "yellow",
    headsign: "Antioch",
    stationId: "EMBR",
    leadMinutes: 2,
    arrivalSec: 8 * 3600 + 30 * 60,
    delaySec: 0,
    alarmSec: 8 * 3600 + 28 * 60,
    serviceDate: today,
    createdAtMs: serviceClockToEpochSec({ serviceDate: today, timeSec: 8 * 3600 }) * 1000,
    state: "ARMED",
    ...overrides,
  });

  it("drops yesterday's leftover alarm instead of firing it the next morning", () => {
    const yesterdayAlarm = makeAlarm({
      tripId: "OLD",
      serviceDate: yesterday,
      createdAtMs: serviceClockToEpochSec({ serviceDate: yesterday, timeSec: 8 * 3600 }) * 1000,
    });
    const nowMs = serviceClockToEpochSec({ serviceDate: today, timeSec: 10 * 3600 }) * 1000;

    const result = evaluateStopAlarms([yesterdayAlarm], nowMs);
    expect(result.expiredTripIds).toEqual(["OLD"]);
    expect(result.dueAlarms).toEqual([]);
  });

  it("fires a due alarm armed for the active service date", () => {
    const due = makeAlarm({ tripId: "DUE" });
    const future = makeAlarm({ tripId: "FUTURE", alarmSec: 12 * 3600 });
    const nowMs =
      serviceClockToEpochSec({ serviceDate: today, timeSec: 8 * 3600 + 29 * 60 }) * 1000;

    const result = evaluateStopAlarms([due, future], nowMs);
    expect(result.expiredTripIds).toEqual([]);
    expect(result.dueAlarms.map((a) => a.tripId)).toEqual(["DUE"]);
  });
});

describe("isStopAlarmLeadSelectable & resolveAvailableLeadMinutes", () => {
  const arrival250pm = 14 * 3600 + 50 * 60; // 2:50:00 pm

  it("disables options whose planned alarm time is earlier than current PST service time", () => {
    // Current PST: 2:47:01 pm -> 5m (2:45:00) is past, 2m (2:48:00) and 1m (2:49:00) are valid
    const nowSec = 14 * 3600 + 47 * 60 + 1;
    expect(isStopAlarmLeadSelectable(arrival250pm, 5, nowSec)).toBe(false);
    expect(isStopAlarmLeadSelectable(arrival250pm, 2, nowSec)).toBe(true);
    expect(isStopAlarmLeadSelectable(arrival250pm, 1, nowSec)).toBe(true);
    expect(resolveAvailableLeadMinutes(arrival250pm, 5, nowSec)).toBe(2);
    expect(resolveAvailableLeadMinutes(arrival250pm, 1, nowSec)).toBe(1);
  });

  it("allows an alarm option right on the boundary where alarmSec equals nowSec", () => {
    const nowSec = arrival250pm - 5 * 60; // 2:45:00 pm exact
    expect(isStopAlarmLeadSelectable(arrival250pm, 5, nowSec)).toBe(true);
    expect(resolveAvailableLeadMinutes(arrival250pm, 5, nowSec)).toBe(5);
  });

  it("falls back to 1 min when 5 min and 2 min have passed, and returns null once 1 min passes", () => {
    const oneMinLeftNow = 14 * 3600 + 48 * 60 + 30; // 2:48:30 pm
    expect(isStopAlarmLeadSelectable(arrival250pm, 5, oneMinLeftNow)).toBe(false);
    expect(isStopAlarmLeadSelectable(arrival250pm, 2, oneMinLeftNow)).toBe(false);
    expect(isStopAlarmLeadSelectable(arrival250pm, 1, oneMinLeftNow)).toBe(true);
    expect(resolveAvailableLeadMinutes(arrival250pm, 5, oneMinLeftNow)).toBe(1);
    expect(resolveAvailableLeadMinutes(arrival250pm, 2, oneMinLeftNow)).toBe(1);

    const tooLateNow = 14 * 3600 + 49 * 60 + 18; // 2:49:18 pm -> even 1m (2:49:00) is past
    expect(isStopAlarmLeadSelectable(arrival250pm, 5, tooLateNow)).toBe(false);
    expect(isStopAlarmLeadSelectable(arrival250pm, 2, tooLateNow)).toBe(false);
    expect(isStopAlarmLeadSelectable(arrival250pm, 1, tooLateNow)).toBe(false);
    expect(resolveAvailableLeadMinutes(arrival250pm, 5, tooLateNow)).toBeNull();
  });

  it("keeps all options selectable when nowSec is null (pre-hydration or preview) and handles post-midnight times", () => {
    expect(isStopAlarmLeadSelectable(arrival250pm, 5, null)).toBe(true);
    expect(resolveAvailableLeadMinutes(arrival250pm, 5, null)).toBe(5);

    const postMidnightArrival = 24 * 3600 + 15 * 60; // 12:15 am service-day seconds
    const postMidnightNow = 24 * 3600 + 11 * 60; // 12:11 am -> 4 min away
    expect(isStopAlarmLeadSelectable(postMidnightArrival, 5, postMidnightNow)).toBe(false);
    expect(isStopAlarmLeadSelectable(postMidnightArrival, 2, postMidnightNow)).toBe(true);
    expect(resolveAvailableLeadMinutes(postMidnightArrival, 5, postMidnightNow)).toBe(2);
  });
});
