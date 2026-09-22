import { unzipSync } from "fflate";

import { parseCsv } from "./csv";

export type Row = Record<string, string>;

/** Parsed rows of every GTFS file the transform consumes. */
export interface GtfsFeed {
  feedInfo: Row[];
  routes: Row[];
  directions: Row[];
  realtimeRoutes: Row[];
  calendar: Row[];
  calendarAttributes: Row[];
  calendarDates: Row[];
  riderCategories: Row[];
  fareAttributes: Row[];
  fareRules: Row[];
  fareRiderCategories: Row[];
  transfers: Row[];
  stops: Row[];
  trips: Row[];
  stopTimes: Row[];
  shapes: Row[];
}

const REQUIRED_FILES = {
  feedInfo: "feed_info.txt",
  routes: "routes.txt",
  calendar: "calendar.txt",
  fareAttributes: "fare_attributes.txt",
  fareRules: "fare_rules.txt",
  stops: "stops.txt",
  trips: "trips.txt",
  stopTimes: "stop_times.txt",
  shapes: "shapes.txt",
} as const;

const OPTIONAL_FILES = {
  directions: "directions.txt",
  realtimeRoutes: "realtime_routes.txt",
  calendarAttributes: "calendar_attributes.txt",
  calendarDates: "calendar_dates.txt",
  riderCategories: "rider_categories.txt",
  fareRiderCategories: "fare_rider_categories.txt",
  transfers: "transfers.txt",
} as const;

/** Unzip a GTFS feed and parse every file of interest into rows. */
export function readGtfsZip(zipBytes: Uint8Array): GtfsFeed {
  const entries = unzipSync(zipBytes);
  const decoder = new TextDecoder("utf-8");
  const readFile = (name: string): string | undefined => {
    const bytes = entries[name];
    return bytes ? decoder.decode(bytes) : undefined;
  };

  const feed = {} as Record<keyof GtfsFeed, Row[]>;
  for (const [key, name] of Object.entries(REQUIRED_FILES)) {
    const text = readFile(name);
    if (text === undefined) {
      throw new Error(`GTFS zip is missing required file ${name}`);
    }
    feed[key as keyof GtfsFeed] = parseCsv(text);
  }
  for (const [key, name] of Object.entries(OPTIONAL_FILES)) {
    const text = readFile(name);
    feed[key as keyof GtfsFeed] = text === undefined ? [] : parseCsv(text);
  }
  return feed as GtfsFeed;
}

/** "HH:MM:SS" (hours may exceed 24 for post-midnight service) → seconds. */
export function parseGtfsTime(value: string, context: string): number {
  const m = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(value.trim());
  if (!m) {
    throw new Error(`Invalid GTFS time "${value}" (${context})`);
  }
  return (
    Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
  );
}

export function requireField(row: Row, field: string, context: string): string {
  const value = row[field];
  if (value === undefined || value === "") {
    throw new Error(`Missing ${field} (${context})`);
  }
  return value;
}
