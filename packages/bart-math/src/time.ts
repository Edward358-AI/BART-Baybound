import type { ServiceCalendar } from "@tidebound/bart-data";

import type { ServiceClock } from "./types";

/** Default padding window for Train Sync planning (PLAN.md §6). */
export const DEFAULT_SYNC_PADDING = {
  minMinutes: 5,
  maxMinutes: 8,
} as const;

/** BART operates in Pacific Time. */
export const BART_TIMEZONE = "America/Los_Angeles";

/**
 * Local hours before 03:00 AM are treated as post-midnight extensions
 * (`timeSec >= 86400`) of the previous GTFS service day.
 */
export const SERVICE_DAY_CUTOFF_SEC = 3 * 3600;

const pacificFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BART_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Signed fractional minutes from `from` to `to`. */
export function minutesBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / 60_000;
}

/** Parse a GTFS `YYYYMMDD` date string, throwing on malformed or invalid dates. */
export function parseGtfsDate(dateStr: string): { year: number; month: number; day: number } {
  if (!/^\d{8}$/.test(dateStr)) {
    throw new Error(`Invalid GTFS date "${dateStr}": expected YYYYMMDD`);
  }
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(4, 6));
  const day = Number(dateStr.slice(6, 8));
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date "${dateStr}"`);
  }
  return { year, month, day };
}

/** Format calendar parts as a GTFS `YYYYMMDD` string. */
export function formatGtfsDate(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, "0");
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${y}${m}${d}`;
}

/** Add `deltaDays` calendar days to a GTFS `YYYYMMDD` date string. */
export function shiftGtfsDate(dateStr: string, deltaDays: number): string {
  const { year, month, day } = parseGtfsDate(dateStr);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatGtfsDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/**
 * 0-based weekday index (`0` = Monday .. `6` = Sunday), matching
 * `ServiceCalendar.days`.
 */
export function gtfsWeekdayIndex(dateStr: string): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  const { year, month, day } = parseGtfsDate(dateStr);
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return ((utcDay + 6) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
}

/** Whether a GTFS service calendar runs on `serviceDate` (`YYYYMMDD`). */
export function isServiceActiveOnDate(calendar: ServiceCalendar, serviceDate: string): boolean {
  parseGtfsDate(serviceDate);
  if (calendar.removed.includes(serviceDate)) {
    return false;
  }
  if (calendar.added.includes(serviceDate)) {
    return true;
  }
  if (serviceDate < calendar.startDate || serviceDate > calendar.endDate) {
    return false;
  }
  return calendar.days[gtfsWeekdayIndex(serviceDate)] === 1;
}

function getPacificParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = pacificFormatter.formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value);
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
    }
  }
  return { year, month, day, hour, minute, second };
}

/** Convert an instant (`Date`) or passthrough `ServiceClock` to BART's service clock. */
export function toServiceClock(input: Date | ServiceClock): ServiceClock {
  if (!(input instanceof Date)) {
    parseGtfsDate(input.serviceDate);
    return input;
  }
  if (!Number.isFinite(input.getTime())) {
    throw new Error("Invalid Date passed to toServiceClock");
  }
  const { year, month, day, hour, minute, second } = getPacificParts(input);
  const localSec = hour * 3600 + minute * 60 + second;
  const calDate = formatGtfsDate(year, month, day);
  if (localSec < SERVICE_DAY_CUTOFF_SEC) {
    return {
      serviceDate: shiftGtfsDate(calDate, -1),
      timeSec: localSec + 86_400,
    };
  }
  return {
    serviceDate: calDate,
    timeSec: localSec,
  };
}

/**
 * Convert a `ServiceClock` back to Unix epoch seconds using GTFS's
 * "local noon minus 12 hours" rule so DST transitions stay exact.
 */
export function serviceClockToEpochSec(clock: ServiceClock): number {
  const { year, month, day } = parseGtfsDate(clock.serviceDate);
  const guessSec = Math.floor(Date.UTC(year, month - 1, day, 20, 0, 0) / 1000);
  const parts = getPacificParts(new Date(guessSec * 1000));
  const dayDelta = Math.round(
    (Date.UTC(parts.year, parts.month - 1, parts.day) - Date.UTC(year, month - 1, day)) /
      86_400_000,
  );
  const deltaFromNoonSec =
    dayDelta * 86_400 + (parts.hour - 12) * 3600 + parts.minute * 60 + parts.second;
  const pacificNoonSec = guessSec - deltaFromNoonSec;
  const serviceOriginSec = pacificNoonSec - 12 * 3600;
  return serviceOriginSec + clock.timeSec;
}

/** Format service-day seconds as `HH:MM` (allowing hours >= 24, e.g. `"25:05"`). */
export function formatServiceTime(timeSec: number): string {
  const roundedMin = Math.floor(Math.max(0, timeSec) / 60);
  const hours = Math.floor(roundedMin / 60);
  const minutes = roundedMin % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}
