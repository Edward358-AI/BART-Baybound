import type {
  FareTable,
  Line,
  LineRoute,
  Meta,
  ServiceCalendar,
  Shapes,
  Station,
  Timetable,
  TransferRule,
  Trip,
  TripStopTime,
} from "../schemas";
import { FORMAT_VERSION } from "../schemas";
import type { GtfsFeed } from "./gtfs";
import { parseGtfsTime, requireField } from "./gtfs";

export interface GeneratedData {
  stations: Station[];
  lines: Line[];
  timetable: Timetable;
  fares: FareTable;
  shapes: Shapes;
  transfers: TransferRule[];
  meta: Meta;
}

export interface TransformOptions {
  fetchedAt: string;
  sourceUrl: string;
  sourceFile: string;
  zipSha256: string;
}

const DEFAULT_GEOFENCE_RADIUS_M = 250;

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const round2 = (n: number) => Math.round(n * 100) / 100;

function parseNum(value: string, context: string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`Expected a number, got "${value}" (${context})`);
  }
  return n;
}

function dollarsToCents(value: string, context: string): number {
  return Math.round(parseNum(value, context) * 100);
}

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Pure GTFS → generated-dataset transform. Throws on any inconsistency. */
export function transformGtfs(feed: GtfsFeed, opts: TransformOptions): GeneratedData {
  // ---- lines ---------------------------------------------------------------
  const directionByRoute = new Map<string, string>();
  for (const row of feed.directions) {
    directionByRoute.set(`${row["route_id"]}:${row["direction_id"]}`, row["direction"] ?? "");
  }
  const realtimeRoutes = new Set(
    feed.realtimeRoutes
      .filter((r) => r["realtime_enabled"] === "1")
      .map((r) => requireField(r, "route_id", "realtime_routes")),
  );

  interface LineDraft {
    name: string;
    color: string;
    textColor: string;
    kind: "rail" | "bus";
    routes: { route: LineRoute; realtime: boolean }[];
  }
  const lineDrafts = new Map<string, LineDraft>();
  const lineIdByRoute = new Map<string, string>();

  for (const row of feed.routes) {
    const routeId = requireField(row, "route_id", "routes");
    const shortName = requireField(row, "route_short_name", `route ${routeId}`);
    // Rail routes come as directional pairs ("Yellow-S"/"Yellow-N") that share
    // a name prefix and color; bus bridges ("BridgeA") stand alone.
    const name = shortName.replace(/-[NS]$/, "");
    const lineId = name.toLowerCase();
    const kind = row["route_type"] === "3" ? "bus" : "rail";
    const draft = lineDrafts.get(lineId) ?? {
      name,
      color: `#${(row["route_color"] || "808080").toUpperCase()}`,
      textColor: `#${(row["route_text_color"] || "000000").toUpperCase()}`,
      kind,
      routes: [],
    };
    if (
      lineDrafts.has(lineId) &&
      draft.color !== `#${(row["route_color"] || "808080").toUpperCase()}`
    ) {
      throw new Error(`Line ${lineId} groups routes with differing colors`);
    }

    const dirRow = feed.directions.find((d) => d["route_id"] === routeId);
    const dirId = dirRow?.["direction_id"] === "1" ? 1 : 0;
    draft.routes.push({
      route: {
        routeId,
        directionId: dirId,
        direction: directionByRoute.get(`${routeId}:${dirId}`) ?? "",
        longName: row["route_long_name"] ?? "",
      },
      realtime: realtimeRoutes.has(routeId),
    });
    lineDrafts.set(lineId, draft);
    lineIdByRoute.set(routeId, lineId);
  }

  const lines: Line[] = [...lineDrafts.entries()]
    .map(([id, d]) => ({
      id,
      name: d.name,
      color: d.color,
      textColor: d.textColor,
      kind: d.kind,
      realtime: d.routes.some((r) => r.realtime),
      routes: d.routes.map((r) => r.route).sort((a, b) => byString(a.routeId, b.routeId)),
    }))
    .sort((a, b) => (a.kind === b.kind ? byString(a.id, b.id) : a.kind === "rail" ? -1 : 1));

  // ---- stations & platforms --------------------------------------------------
  interface StationDraft {
    id: string;
    name: string;
    lat: number;
    lng: number;
    platforms: { stopId: string; code: string; lat: number; lng: number }[];
    entrances: [number, number][];
    lineIds: Set<string>;
  }
  const stationDrafts = new Map<string, StationDraft>();
  const parentByPlatform = new Map<string, string>();

  for (const row of feed.stops) {
    if (row["location_type"] === "1") {
      const id = requireField(row, "stop_id", "parent station");
      stationDrafts.set(id, {
        id,
        name: requireField(row, "stop_name", `station ${id}`),
        lat: round6(parseNum(requireField(row, "stop_lat", id), id)),
        lng: round6(parseNum(requireField(row, "stop_lon", id), id)),
        platforms: [],
        entrances: [],
        lineIds: new Set(),
      });
    }
  }
  for (const row of feed.stops) {
    const locationType = row["location_type"] ?? "0";
    if (locationType === "1") continue;
    const parentId = row["parent_station"];
    if (!parentId) {
      throw new Error(`Stop ${row["stop_id"]} has no parent_station`);
    }
    const parent = stationDrafts.get(parentId);
    if (!parent) {
      throw new Error(`Stop ${row["stop_id"]} references unknown parent ${parentId}`);
    }
    const lat = round6(parseNum(requireField(row, "stop_lat", parentId), parentId));
    const lng = round6(parseNum(requireField(row, "stop_lon", parentId), parentId));
    if (locationType === "2") {
      parent.entrances.push([lat, lng]);
    } else {
      const stopId = requireField(row, "stop_id", "platform stop");
      parent.platforms.push({
        stopId,
        code: row["platform_code"] || stopId,
        lat,
        lng,
      });
      parentByPlatform.set(stopId, parentId);
    }
  }

  // ---- services ---------------------------------------------------------------
  const descriptionByService = new Map<string, string>();
  for (const row of feed.calendarAttributes) {
    descriptionByService.set(
      requireField(row, "service_id", "calendar_attributes"),
      row["service_description"] ?? "",
    );
  }
  const services: Record<string, ServiceCalendar> = {};
  const serviceIds: string[] = [];
  for (const row of feed.calendar) {
    const id = requireField(row, "service_id", "calendar");
    serviceIds.push(id);
    const day = (name: string): 0 | 1 => (row[name] === "1" ? 1 : 0);
    services[id] = {
      days: [
        day("monday"),
        day("tuesday"),
        day("wednesday"),
        day("thursday"),
        day("friday"),
        day("saturday"),
        day("sunday"),
      ],
      startDate: requireField(row, "start_date", id),
      endDate: requireField(row, "end_date", id),
      added: [],
      removed: [],
      description: descriptionByService.get(id) ?? "",
    };
  }
  for (const row of feed.calendarDates) {
    const id = requireField(row, "service_id", "calendar_dates");
    const service = services[id];
    if (!service) {
      throw new Error(`calendar_dates references unknown service ${id}`);
    }
    const date = requireField(row, "date", id);
    const type = row["exception_type"];
    if (type === "1") service.added.push(date);
    else if (type === "2") service.removed.push(date);
    else throw new Error(`Unknown exception_type "${type}" for service ${id}`);
  }
  for (const id of serviceIds) {
    services[id]?.added.sort(byString);
    services[id]?.removed.sort(byString);
  }
  const sortedServices: Record<string, ServiceCalendar> = {};
  for (const id of serviceIds.sort(byString)) {
    sortedServices[id] = services[id] as ServiceCalendar;
  }

  // ---- trips & stop_times -------------------------------------------------------
  const platformIds = [...parentByPlatform.keys()].sort(byString);
  const platformIndex = new Map(platformIds.map((id, i) => [id, i]));

  interface TripDraft {
    id: string;
    routeId: string;
    serviceId: string;
    directionId: 0 | 1;
    headsign: string;
    shapeId?: string;
    stopTimes: { seq: number; entry: TripStopTime }[];
  }
  const tripDrafts = new Map<string, TripDraft>();
  for (const row of feed.trips) {
    const id = requireField(row, "trip_id", "trips");
    const routeId = requireField(row, "route_id", `trip ${id}`);
    if (!lineIdByRoute.has(routeId)) {
      throw new Error(`Trip ${id} references unknown route ${routeId}`);
    }
    const serviceId = requireField(row, "service_id", `trip ${id}`);
    if (!sortedServices[serviceId]) {
      throw new Error(`Trip ${id} references unknown service ${serviceId}`);
    }
    tripDrafts.set(id, {
      id,
      routeId,
      serviceId,
      directionId: row["direction_id"] === "1" ? 1 : 0,
      headsign: row["trip_headsign"] ?? "",
      ...(row["shape_id"] ? { shapeId: row["shape_id"] } : {}),
      stopTimes: [],
    });
  }
  for (const row of feed.stopTimes) {
    const tripId = requireField(row, "trip_id", "stop_times");
    const trip = tripDrafts.get(tripId);
    if (!trip) {
      throw new Error(`stop_times references unknown trip ${tripId}`);
    }
    const stopId = requireField(row, "stop_id", `trip ${tripId}`);
    const platform = platformIndex.get(stopId);
    if (platform === undefined) {
      throw new Error(`Trip ${tripId} stops at unknown platform ${stopId}`);
    }
    const arrival = parseGtfsTime(
      requireField(row, "arrival_time", `trip ${tripId}`),
      `trip ${tripId} arrival`,
    );
    const departure = parseGtfsTime(
      requireField(row, "departure_time", `trip ${tripId}`),
      `trip ${tripId} departure`,
    );
    trip.stopTimes.push({
      seq: parseNum(requireField(row, "stop_sequence", tripId), tripId),
      entry: [platform, arrival, departure],
    });
  }

  const trips: Trip[] = [...tripDrafts.values()]
    .map((draft) => {
      draft.stopTimes.sort((a, b) => a.seq - b.seq);
      const stopTimes = draft.stopTimes.map((s) => s.entry);
      for (let i = 0; i < stopTimes.length; i++) {
        const cur = stopTimes[i] as TripStopTime;
        if (cur[2] < cur[1]) {
          throw new Error(`Trip ${draft.id} departs before it arrives at stop ${i}`);
        }
        if (i > 0 && cur[1] < (stopTimes[i - 1] as TripStopTime)[2]) {
          throw new Error(`Trip ${draft.id} has non-monotonic times at stop ${i}`);
        }
      }
      return {
        id: draft.id,
        routeId: draft.routeId,
        serviceId: draft.serviceId,
        directionId: draft.directionId,
        headsign: draft.headsign,
        ...(draft.shapeId ? { shapeId: draft.shapeId } : {}),
        stopTimes,
      };
    })
    .filter((trip) => trip.stopTimes.length >= 2)
    .sort((a, b) => {
      const aDep = (a.stopTimes[0] as TripStopTime)[2];
      const bDep = (b.stopTimes[0] as TripStopTime)[2];
      return aDep - bDep || byString(a.id, b.id);
    });

  // Station → lines served, derived from actual trip stop patterns.
  for (const trip of trips) {
    const lineId = lineIdByRoute.get(trip.routeId) as string;
    for (const [platform] of trip.stopTimes) {
      const stationId = parentByPlatform.get(platformIds[platform] as string);
      if (stationId) stationDrafts.get(stationId)?.lineIds.add(lineId);
    }
  }

  const railLineIds = new Set(lines.filter((l) => l.kind === "rail").map((l) => l.id));
  const stations: Station[] = [...stationDrafts.values()]
    .map((draft) => {
      if (draft.platforms.length === 0) {
        throw new Error(`Station ${draft.id} has no platforms`);
      }
      const lineIds = [...draft.lineIds].sort(byString);
      const railCount = lineIds.filter((id) => railLineIds.has(id)).length;
      return {
        id: draft.id,
        name: draft.name,
        lat: draft.lat,
        lng: draft.lng,
        platforms: draft.platforms.sort(
          (a, b) => byString(a.code, b.code) || byString(a.stopId, b.stopId),
        ),
        entrances: draft.entrances.sort((a, b) => a[0] - b[0] || a[1] - b[1]),
        lines: lineIds,
        isTransfer: railCount >= 2,
        geofenceRadiusM: DEFAULT_GEOFENCE_RADIUS_M,
      };
    })
    .sort((a, b) => byString(a.id, b.id));

  // ---- fares ------------------------------------------------------------------
  const categoryKeyById = new Map<string, string>();
  const categories: FareTable["categories"] = [
    { key: "clipper", description: "Adult Clipper (base fare)" },
  ];
  for (const row of feed.riderCategories
    .slice()
    .sort((a, b) => byString(a["rider_category_id"] ?? "", b["rider_category_id"] ?? ""))) {
    const id = requireField(row, "rider_category_id", "rider_categories");
    const description = row["rider_category_description"] ?? `Category ${id}`;
    const key = slugForCategory(id, description);
    categoryKeyById.set(id, key);
    categories.push({ key, riderCategoryId: id, description });
  }

  const fares: FareTable["fares"] = {};
  for (const row of feed.fareAttributes) {
    const fareId = requireField(row, "fare_id", "fare_attributes");
    if (row["currency_type"] !== "USD") {
      throw new Error(`Unexpected currency ${row["currency_type"]} on fare ${fareId}`);
    }
    fares[fareId] = {
      clipper: dollarsToCents(requireField(row, "price", fareId), `fare ${fareId}`),
    };
  }
  for (const row of feed.fareRiderCategories) {
    const fareId = requireField(row, "fare_id", "fare_rider_categories");
    const fare = fares[fareId];
    if (!fare) {
      throw new Error(`fare_rider_categories references unknown fare ${fareId}`);
    }
    const categoryId = requireField(row, "rider_category_id", `fare ${fareId}`);
    const key = categoryKeyById.get(categoryId);
    if (!key) {
      throw new Error(`fare_rider_categories references unknown category ${categoryId}`);
    }
    fare[key] = dollarsToCents(requireField(row, "price", fareId), `fare ${fareId}`);
  }

  const od: FareTable["od"] = {};
  for (const row of feed.fareRules) {
    const fareId = requireField(row, "fare_id", "fare_rules");
    if (!fares[fareId]) {
      throw new Error(`fare_rules references unknown fare ${fareId}`);
    }
    const origin = requireField(row, "origin_id", `fare ${fareId}`);
    const destination = requireField(row, "destination_id", `fare ${fareId}`);
    if (!stationDrafts.has(origin) || !stationDrafts.has(destination)) {
      throw new Error(`fare_rules ${fareId} references unknown station ${origin}/${destination}`);
    }
    (od[origin] ??= {})[destination] = fareId;
  }
  const sortedOd: FareTable["od"] = {};
  for (const origin of Object.keys(od).sort(byString)) {
    const dests = od[origin] as Record<string, string>;
    const sortedDests: Record<string, string> = {};
    for (const dest of Object.keys(dests).sort(byString)) {
      sortedDests[dest] = dests[dest] as string;
    }
    sortedOd[origin] = sortedDests;
  }

  // ---- shapes -------------------------------------------------------------------
  const shapeDrafts = new Map<string, { seq: number; pt: [number, number, number] }[]>();
  for (const row of feed.shapes) {
    const id = requireField(row, "shape_id", "shapes");
    const list = shapeDrafts.get(id) ?? [];
    list.push({
      seq: parseNum(requireField(row, "shape_pt_sequence", id), id),
      pt: [
        round6(parseNum(requireField(row, "shape_pt_lat", id), id)),
        round6(parseNum(requireField(row, "shape_pt_lon", id), id)),
        round2(parseNum(row["shape_dist_traveled"] || "0", id)),
      ],
    });
    shapeDrafts.set(id, list);
  }
  const shapes: Shapes = {};
  for (const id of [...shapeDrafts.keys()].sort(byString)) {
    const pts = shapeDrafts.get(id) as { seq: number; pt: [number, number, number] }[];
    pts.sort((a, b) => a.seq - b.seq);
    shapes[id] = pts.map((p) => p.pt);
  }
  for (const trip of trips) {
    if (trip.shapeId && !shapes[trip.shapeId]) {
      throw new Error(`Trip ${trip.id} references unknown shape ${trip.shapeId}`);
    }
  }

  // ---- transfers -------------------------------------------------------------------
  const transfers: TransferRule[] = feed.transfers
    .map((row) => {
      const minTime = row["min_transfer_time"];
      return {
        fromStopId: requireField(row, "from_stop_id", "transfers"),
        toStopId: requireField(row, "to_stop_id", "transfers"),
        transferType: parseNum(row["transfer_type"] || "0", "transfers"),
        ...(minTime !== undefined && minTime !== ""
          ? { minTransferTimeSec: parseNum(minTime, "transfers") }
          : {}),
        ...(row["from_route_id"] ? { fromRouteId: row["from_route_id"] } : {}),
        ...(row["to_route_id"] ? { toRouteId: row["to_route_id"] } : {}),
      };
    })
    .sort(
      (a, b) =>
        byString(a.fromStopId, b.fromStopId) ||
        byString(a.toStopId, b.toStopId) ||
        byString(a.fromRouteId ?? "", b.fromRouteId ?? "") ||
        byString(a.toRouteId ?? "", b.toRouteId ?? ""),
    );

  // ---- meta -------------------------------------------------------------------------
  const feedInfo = feed.feedInfo[0];
  if (!feedInfo) {
    throw new Error("feed_info.txt is empty");
  }
  const calendarStarts = Object.values(sortedServices).map((s) => s.startDate);
  const calendarEnds = Object.values(sortedServices).map((s) => s.endDate);
  const stopTimeCount = trips.reduce((n, t) => n + t.stopTimes.length, 0);
  const shapePointCount = Object.values(shapes).reduce((n, pts) => n + pts.length, 0);
  const odPairCount = Object.values(sortedOd).reduce(
    (n, dests) => n + Object.keys(dests).length,
    0,
  );

  const meta: Meta = {
    formatVersion: FORMAT_VERSION,
    feedVersion: requireField(feedInfo, "feed_version", "feed_info"),
    publisher: requireField(feedInfo, "feed_publisher_name", "feed_info"),
    feedStartDate: requireField(feedInfo, "feed_start_date", "feed_info"),
    feedEndDate: requireField(feedInfo, "feed_end_date", "feed_info"),
    calendarStartDate: calendarStarts.sort(byString)[0] as string,
    calendarEndDate: calendarEnds.sort(byString).at(-1) as string,
    fetchedAt: opts.fetchedAt,
    sourceUrl: opts.sourceUrl,
    sourceFile: opts.sourceFile,
    zipSha256: opts.zipSha256,
    counts: {
      stations: stations.length,
      platforms: platformIds.length,
      entrances: stations.reduce((n, s) => n + s.entrances.length, 0),
      lines: lines.length,
      services: Object.keys(sortedServices).length,
      trips: trips.length,
      stopTimes: stopTimeCount,
      shapePoints: shapePointCount,
      fareOdPairs: odPairCount,
      transfers: transfers.length,
    },
  };

  return {
    stations,
    lines,
    timetable: { platforms: platformIds, services: sortedServices, trips },
    fares: { currency: "USD", categories, fares, od: sortedOd },
    shapes,
    transfers,
    meta,
  };
}

function slugForCategory(id: string, description: string): string {
  const d = description.toLowerCase();
  if (d.includes("youth")) return "youth";
  if (d.includes("senior")) return "senior";
  if (d.includes("start")) return "start";
  return `category${id}`;
}
