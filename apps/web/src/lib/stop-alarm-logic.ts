import { toServiceClock } from "@tidebound/bart-math";

import type { StopAlarm } from "./types";

export const STOP_ALARM_LEAD_OPTIONS = [1, 2, 5] as const;
export type StopAlarmLeadMinutes = (typeof STOP_ALARM_LEAD_OPTIONS)[number];

/**
 * Returns true if selecting `leadMinutes` yields a planned alarm time at or after `nowSec`.
 * Passing `nowSec = null` skips the clock check (e.g. before hydration or on demo preview cards).
 */
export function isStopAlarmLeadSelectable(
  arrivalSec: number,
  leadMinutes: StopAlarmLeadMinutes,
  nowSec: number | null,
): boolean {
  if (nowSec === null) return true;
  return arrivalSec - leadMinutes * 60 >= nowSec;
}

/**
 * Keeps `preferredLead` if its planned alarm time is not in the past; otherwise falls back to
 * the largest still-valid lead option (at or below `preferredLead` first), or `null` if none fit.
 */
export function resolveAvailableLeadMinutes(
  arrivalSec: number,
  preferredLead: StopAlarmLeadMinutes,
  nowSec: number | null,
): StopAlarmLeadMinutes | null {
  if (isStopAlarmLeadSelectable(arrivalSec, preferredLead, nowSec)) {
    return preferredLead;
  }
  for (let i = STOP_ALARM_LEAD_OPTIONS.length - 1; i >= 0; i--) {
    const candidate = STOP_ALARM_LEAD_OPTIONS[i]!;
    if (candidate <= preferredLead && isStopAlarmLeadSelectable(arrivalSec, candidate, nowSec)) {
      return candidate;
    }
  }
  for (let i = STOP_ALARM_LEAD_OPTIONS.length - 1; i >= 0; i--) {
    const candidate = STOP_ALARM_LEAD_OPTIONS[i]!;
    if (isStopAlarmLeadSelectable(arrivalSec, candidate, nowSec)) {
      return candidate;
    }
  }
  return null;
}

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
