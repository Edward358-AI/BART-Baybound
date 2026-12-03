import { describe, expect, it } from "vitest";

import type { GtfsFeed, Row } from "./gtfs";
import { parseGtfsTime } from "./gtfs";
import { transformGtfs } from "./transform";

/**
 * Synthetic two-line, three-station mini-BART: Yellow (rail, N/S pair)
 * serving AAAA→BBBB, Green (rail) serving BBBB→CCCC, so BBBB is a transfer.
 */
function syntheticFeed(): GtfsFeed {
  const stops: Row[] = [
    station("AAAA", "Alpha", 37.1, -122.1),
    station("BBBB", "Beta", 37.2, -122.2),
    station("CCCC", "Gamma", 37.3, -122.3),
    platform("P-A1", "AAAA", "1", 37.1001, -122.1001),
    platform("P-B1", "BBBB", "1", 37.2001, -122.2001),
    platform("P-B2", "BBBB", "2", 37.2002, -122.2002),
    platform("P-C1", "CCCC", "1", 37.3001, -122.3001),
    entrance("ENT-A", "AAAA", 37.1005, -122.1005),
  ];
  return {
    feedInfo: [
      {
        feed_publisher_name: "Test Transit",
        feed_version: "42",
        feed_start_date: "20260101",
        feed_end_date: "20261231",
      },
    ],
    routes: [
      route("1", "Yellow-S", "Alpha to Beta", "FFFF33", "000000", "1"),
      route("2", "Yellow-N", "Beta to Alpha", "FFFF33", "000000", "1"),
      route("5", "Green-S", "Beta to Gamma", "339933", "FFFFFF", "1"),
      route("BB-A", "BridgeA", "Bus Bridge", "000000", "FFFFFF", "3"),
    ],
    directions: [
      { route_id: "1", direction_id: "1", direction: "South" },
      { route_id: "2", direction_id: "0", direction: "North" },
      { route_id: "5", direction_id: "1", direction: "South" },
      { route_id: "BB-A", direction_id: "0", direction: "North" },
    ],
    realtimeRoutes: [
      { route_id: "1", realtime_enabled: "1" },
      { route_id: "2", realtime_enabled: "1" },
      { route_id: "BB-A", realtime_enabled: "0" },
    ],
    calendar: [
      {
        service_id: "WKDY",
        monday: "1",
        tuesday: "1",
        wednesday: "1",
        thursday: "1",
        friday: "1",
        saturday: "0",
        sunday: "0",
        start_date: "20260101",
        end_date: "20261231",
      },
    ],
    calendarAttributes: [{ service_id: "WKDY", service_description: "Weekday" }],
    calendarDates: [{ service_id: "WKDY", date: "20261126", exception_type: "2" }],
    riderCategories: [{ rider_category_id: "5", rider_category_description: "Youth Clipper" }],
    fareAttributes: [
      { fare_id: "F1", price: "3.50", currency_type: "USD", payment_method: "1" },
      { fare_id: "F2", price: "2.05", currency_type: "USD", payment_method: "1" },
    ],
    fareRules: [
      { fare_id: "F1", origin_id: "AAAA", destination_id: "BBBB" },
      { fare_id: "F1", origin_id: "BBBB", destination_id: "AAAA" },
      { fare_id: "F2", origin_id: "AAAA", destination_id: "AAAA" },
    ],
    fareRiderCategories: [
      { fare_id: "F1", rider_category_id: "5", price: "1.75" },
      { fare_id: "F2", rider_category_id: "5", price: "1.00" },
    ],
    transfers: [
      {
        from_stop_id: "P-B1",
        to_stop_id: "P-B2",
        transfer_type: "2",
        min_transfer_time: "0",
        from_route_id: "1",
        to_route_id: "5",
      },
    ],
    stops,
    trips: [
      trip("T1", "1", "1", "Beta", "SHP1"),
      trip("T2", "2", "0", "Alpha", "SHP1"),
      trip("T3", "5", "1", "Gamma", "SHP1"),
    ],
    stopTimes: [
      stopTime("T1", "08:00:00", "08:00:30", "P-A1", "0"),
      stopTime("T1", "08:10:00", "08:10:30", "P-B1", "1"),
      // Post-midnight trip: 25:00 is 1:00 AM the next service day.
      stopTime("T2", "24:50:00", "24:50:00", "P-B2", "0"),
      stopTime("T2", "25:00:00", "25:00:00", "P-A1", "1"),
      stopTime("T3", "09:00:00", "09:00:00", "P-B2", "0"),
      stopTime("T3", "09:12:00", "09:12:00", "P-C1", "1"),
    ],
    shapes: [
      {
        shape_id: "SHP1",
        shape_pt_lat: "37.1",
        shape_pt_lon: "-122.1",
        shape_pt_sequence: "1",
        shape_dist_traveled: "0",
      },
      {
        shape_id: "SHP1",
        shape_pt_lat: "37.2",
        shape_pt_lon: "-122.2",
        shape_pt_sequence: "2",
        shape_dist_traveled: "1000",
      },
    ],
  };
}

const OPTS = {
  fetchedAt: "2026-09-22T00:00:00.000Z",
  sourceUrl: "https://example.test/gtfs.zip",
  sourceFile: "google_transit_20260810-20270108_v04.zip",
  zipSha256: "0".repeat(64),
};

describe("parseGtfsTime", () => {
  it("parses ordinary and post-midnight times", () => {
    expect(parseGtfsTime("08:10:30", "t")).toBe(8 * 3600 + 10 * 60 + 30);
    expect(parseGtfsTime("25:00:00", "t")).toBe(25 * 3600);
  });
  it("rejects garbage", () => {
    expect(() => parseGtfsTime("8:5:0", "t")).toThrow(/Invalid GTFS time/);
  });
});

describe("transformGtfs", () => {
  const data = transformGtfs(syntheticFeed(), OPTS);

  it("groups platform and entrance stops under parent stations", () => {
    expect(data.stations.map((s) => s.id)).toEqual(["AAAA", "BBBB", "CCCC"]);
    const beta = data.stations[1];
    expect(beta?.platforms.map((p) => p.code)).toEqual(["1", "2"]);
    expect(data.stations[0]?.entrances).toEqual([[37.1005, -122.1005]]);
  });

  it("derives lines served and transfer stations from trip patterns", () => {
    const [alpha, beta, gamma] = data.stations;
    expect(alpha?.lines).toEqual(["yellow"]);
    expect(beta?.lines).toEqual(["green", "yellow"]);
    expect(gamma?.lines).toEqual(["green"]);
    expect(alpha?.isTransfer).toBe(false);
    expect(beta?.isTransfer).toBe(true);
  });

  it("groups directional route pairs into lines with palette colors", () => {
    const yellow = data.lines.find((l) => l.id === "yellow");
    expect(yellow).toMatchObject({
      name: "Yellow",
      color: "#FFFF33",
      textColor: "#000000",
      kind: "rail",
      realtime: true,
    });
    expect(yellow?.routes.map((r) => r.routeId).sort()).toEqual(["1", "2"]);
    const bridge = data.lines.find((l) => l.id === "bridgea");
    expect(bridge).toMatchObject({ kind: "bus", realtime: false });
    // Rail lines sort ahead of bus bridges.
    expect(data.lines.at(-1)?.kind).toBe("bus");
  });

  it("compacts stop times into indexed tuples with second precision", () => {
    const t1 = data.timetable.trips.find((t) => t.id === "T1");
    const platformOf = (i: number) => data.timetable.platforms[i];
    expect(t1?.stopTimes.map(([p, arr, dep]) => [platformOf(p), arr, dep])).toEqual([
      ["P-A1", 28800, 28830],
      ["P-B1", 29400, 29430],
    ]);
    const t2 = data.timetable.trips.find((t) => t.id === "T2");
    expect(t2?.stopTimes[1]?.[1]).toBe(25 * 3600);
  });

  it("records service calendars with exceptions", () => {
    expect(data.timetable.services["WKDY"]).toEqual({
      days: [1, 1, 1, 1, 1, 0, 0],
      startDate: "20260101",
      endDate: "20261231",
      added: [],
      removed: ["20261126"],
      description: "Weekday",
    });
  });

  it("builds the fare table in integer cents with per-category prices", () => {
    expect(data.fares.od["AAAA"]?.["BBBB"]).toBe("F1");
    expect(data.fares.fares["F1"]).toEqual({ clipper: 350, youth: 175 });
    expect(data.fares.fares["F2"]).toEqual({ clipper: 205, youth: 100 });
    expect(data.fares.categories.map((c) => c.key)).toEqual(["clipper", "youth"]);
  });

  it("emits ordered shapes and transfer rules", () => {
    expect(data.shapes["SHP1"]).toEqual([
      [37.1, -122.1, 0],
      [37.2, -122.2, 1000],
    ]);
    expect(data.transfers[0]).toMatchObject({
      fromStopId: "P-B1",
      toStopId: "P-B2",
      minTransferTimeSec: 0,
    });
  });

  it("fills meta with counts and the calendar-derived service window", () => {
    expect(data.meta.counts).toMatchObject({
      stations: 3,
      platforms: 4,
      entrances: 1,
      lines: 3,
      trips: 3,
      stopTimes: 6,
      fareOdPairs: 3,
    });
    expect(data.meta.calendarStartDate).toBe("20260101");
    expect(data.meta.feedVersion).toBe("42");
  });

  it("rejects stop_times that reference unknown platforms", () => {
    const feed = syntheticFeed();
    feed.stopTimes.push(stopTime("T1", "08:20:00", "08:20:00", "NOPE", "2"));
    expect(() => transformGtfs(feed, OPTS)).toThrow(/unknown platform NOPE/);
  });

  it("rejects non-monotonic stop times", () => {
    const feed = syntheticFeed();
    feed.stopTimes.push(stopTime("T1", "07:00:00", "07:00:00", "P-C1", "2"));
    expect(() => transformGtfs(feed, OPTS)).toThrow(/non-monotonic/);
  });
});

function station(id: string, name: string, lat: number, lon: number): Row {
  return {
    stop_id: id,
    stop_name: name,
    stop_lat: String(lat),
    stop_lon: String(lon),
    location_type: "1",
    parent_station: "",
    platform_code: "",
    zone_id: id,
  };
}

function platform(id: string, parent: string, code: string, lat: number, lon: number): Row {
  return {
    stop_id: id,
    stop_name: `${parent} platform ${code}`,
    stop_lat: String(lat),
    stop_lon: String(lon),
    location_type: "0",
    parent_station: parent,
    platform_code: code,
    zone_id: parent,
  };
}

function entrance(id: string, parent: string, lat: number, lon: number): Row {
  return {
    stop_id: id,
    stop_name: `${parent} entrance`,
    stop_lat: String(lat),
    stop_lon: String(lon),
    location_type: "2",
    parent_station: parent,
    platform_code: "",
    zone_id: "",
  };
}

function route(
  id: string,
  shortName: string,
  longName: string,
  color: string,
  textColor: string,
  type: string,
): Row {
  return {
    route_id: id,
    route_short_name: shortName,
    route_long_name: longName,
    route_type: type,
    route_color: color,
    route_text_color: textColor,
  };
}

function trip(
  id: string,
  routeId: string,
  directionId: string,
  headsign: string,
  shapeId: string,
): Row {
  return {
    trip_id: id,
    route_id: routeId,
    service_id: "WKDY",
    direction_id: directionId,
    trip_headsign: headsign,
    shape_id: shapeId,
  };
}

function stopTime(
  tripId: string,
  arrival: string,
  departure: string,
  stopId: string,
  seq: string,
): Row {
  return {
    trip_id: tripId,
    arrival_time: arrival,
    departure_time: departure,
    stop_id: stopId,
    stop_sequence: seq,
  };
}
