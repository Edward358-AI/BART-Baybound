import { serviceClockToEpochSec } from "@tidebound/bart-math";
import { describe, expect, it } from "vitest";

import { evaluateStopAlarms } from "./stop-alarm-logic";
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
    const nowMs = serviceClockToEpochSec({ serviceDate: today, timeSec: 8 * 3600 + 29 * 60 }) * 1000;

    const result = evaluateStopAlarms([due, future], nowMs);
    expect(result.expiredTripIds).toEqual([]);
    expect(result.dueAlarms.map((a) => a.tripId)).toEqual(["DUE"]);
  });
});
