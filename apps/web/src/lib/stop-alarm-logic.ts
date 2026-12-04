import { toServiceClock } from "@tidebound/bart-math";

import type { StopAlarm } from "./types";

export interface EvaluatedStopAlarms {
  expiredTripIds: string[];
  dueAlarms: StopAlarm[];
}

/**
 * Splits armed alarms into stale alarms from an earlier service day (dropped silently) and alarms
 * due right now on `nowMs`.
 */
export function evaluateStopAlarms(
  alarms: readonly StopAlarm[],
  nowMs: number,
): EvaluatedStopAlarms {
  if (nowMs <= 0) return { expiredTripIds: [], dueAlarms: [] };
  const clock = toServiceClock(new Date(nowMs));
  const expiredTripIds: string[] = [];
  const dueAlarms: StopAlarm[] = [];

  for (const alarm of alarms) {
    if (alarm.state !== "ARMED") continue;
    const alarmServiceDate =
      alarm.serviceDate ?? toServiceClock(new Date(alarm.createdAtMs)).serviceDate;
    if (alarmServiceDate !== clock.serviceDate) {
      expiredTripIds.push(alarm.tripId);
      continue;
    }
    if (clock.timeSec >= alarm.alarmSec) {
      dueAlarms.push(alarm);
    }
  }

  return { expiredTripIds, dueAlarms };
}
