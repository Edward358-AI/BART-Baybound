import { meta } from "@tidebound/bart-data";
import {
  annotateHeldTrain,
  annotateHeldTrains,
  calculateAllFares,
  calculateFare,
  DEFAULT_SYNC_PADDING,
  deriveScheduledDepartures,
  deriveTrainPosition,
  deriveTrainPositions,
  deriveUpcomingStops,
  diagnoseSyncAvailability,
  getTransitIndex,
  planSync,
  planTrip,
  resolveDepartures,
  toServiceClock,
  type BartStaticData,
  type Disruption,
  type EtdEstimate,
  type HeldTrainInfo,
  type ServiceClock,
  type SyncAvailabilityIssue,
  type SyncPadding,
} from "@tidebound/bart-math";

export const MAX_ACTIVE_SYNC_SESSIONS = 1_000;
export const MAX_RIDERS_PER_SYNC_SESSION = 4;
import { Router, type Response } from "express";
import { z } from "zod";

import { findAlertsForItinerary, findAlertsForStation } from "../alerts";
import {
  PushCapacityError,
  PushRateLimitError,
  pushSubscriptionSchema,
  type WebPushService,
} from "../push/push-service";
import { ALERTS_STALE_SNAPSHOT_MS, buildSnapshotMeta } from "../stores/snapshot-store";
import type { RealtimeSnapshot, SessionStore, SnapshotStore, SyncSession } from "../stores/types";
import { generateShareCode } from "../stores/session-store";

export interface V1RouterDeps {
  staticData: BartStaticData;
  snapshotStore: SnapshotStore;
  sessionStore: SessionStore;
  sessionTtlMs: number;
  nowMs?: () => number;
  onSessionPlanned?: (session: SyncSession, snapshot: RealtimeSnapshot) => void;
  /** The disruption watcher's current list (docs/DISRUPTIONS.md). */
  disruptions?: () => Disruption[];
  /** Currently held trains tracked by the disruption watcher. */
  heldTrains?: () => ReadonlyMap<string, HeldTrainInfo>;
  pushService?: WebPushService;
}

const paddingSchema = z
  .object({
    minMinutes: z.number().nonnegative(),
    maxMinutes: z.number().positive(),
  })
  .refine((p) => p.minMinutes <= p.maxMinutes, {
    message: "minMinutes must be <= maxMinutes",
  });

const stationsQuerySchema = z.object({
  transferOnly: z.enum(["true", "false"]).optional(),
});

const fareQuerySchema = z.object({
  orig: z.string().min(1),
  dest: z.string().min(1),
  category: z.string().min(1).optional(),
});

const tripBodySchema = z.object({
  origin: z.string().min(1),
  destination: z.string().min(1),
  mode: z.enum(["departAt", "arriveBy"]).optional(),
  serviceDate: z
    .string()
    .regex(/^\d{8}$/)
    .optional(),
  timeSec: z.number().int().nonnegative().optional(),
  timestamp: z.union([z.string(), z.number()]).optional(),
  maxTransfers: z.number().int().min(0).max(5).optional(),
  maxResults: z.number().int().min(1).max(10).optional(),
  searchWindowSec: z
    .number()
    .int()
    .positive()
    .max(24 * 3600)
    .optional(),
  fareCategory: z.string().min(1).optional(),
  includeBus: z.boolean().optional(),
});

const trainsQuerySchema = z.object({
  lineId: z.string().min(1).optional(),
  includeBus: z.enum(["true", "false"]).optional(),
});

const alertsQuerySchema = z.object({
  lineId: z.string().min(1).optional(),
  stationId: z.string().min(1).optional(),
  source: z.enum(["gtfs-rt", "elevator"]).optional(),
});

const syncCheckQuerySchema = z.object({
  origin: z.string().min(1),
  destination: z.string().min(1).optional(),
  nexusHint: z.string().min(1).optional(),
  serviceDate: z
    .string()
    .regex(/^\d{8}$/)
    .optional(),
  timeSec: z.coerce.number().int().nonnegative().optional(),
  code: z.string().min(1).optional(),
});

const createSyncSchema = z.object({
  origin: z.string().min(1),
  label: z.string().trim().min(1).max(60).optional(),
  earliestDepartureSec: z.number().int().nonnegative().optional(),
  destination: z.string().min(1).optional(),
  nexusHint: z.string().min(1).optional(),
  padding: paddingSchema.optional(),
});

const joinSyncSchema = z.object({
  origin: z.string().min(1),
  label: z.string().trim().min(1).max(60).optional(),
  earliestDepartureSec: z.number().int().nonnegative().optional(),
});

const planSyncBodySchema = z
  .object({
    destination: z.string().min(1).optional(),
    nexusHint: z.string().min(1).optional(),
    padding: paddingSchema.optional(),
    serviceDate: z
      .string()
      .regex(/^\d{8}$/)
      .optional(),
    timeSec: z.number().int().nonnegative().optional(),
    maxTransfersPerRider: z.number().int().min(0).max(4).optional(),
    searchWindowSec: z
      .number()
      .int()
      .positive()
      .max(12 * 3600)
      .optional(),
    fareCategory: z.string().min(1).optional(),
    includeBus: z.boolean().optional(),
  })
  .optional();

const pushAlarmBodySchema = z.object({
  subscription: pushSubscriptionSchema,
  tripId: z.string().trim().min(1).max(128),
  stationId: z.string().trim().min(1).max(16),
  leadMinutes: z.union([z.literal(1), z.literal(2), z.literal(5)]),
  lineId: z.string().trim().min(1).max(32).optional(),
  headsign: z.string().trim().min(1).max(120).optional(),
  serviceDate: z
    .string()
    .regex(/^\d{8}$/)
    .optional(),
  arrivalSec: z.number().int().nonnegative().optional(),
});

const pushAlarmDeleteBodySchema = z.object({
  endpoint: z.string().trim().min(1).max(2048),
  tripId: z.string().trim().min(1).max(128),
});

const pushSyncBodySchema = z.object({
  subscription: pushSubscriptionSchema,
  riderId: z.string().trim().min(1).max(64).optional(),
});

const pushSyncDeleteBodySchema = z.object({
  endpoint: z.string().trim().min(1).max(2048),
});

const pushTestBodySchema = z.object({
  subscription: pushSubscriptionSchema,
});

function sendValidationError(res: Response, error: z.ZodError): void {
  res.status(400).json({
    error: "Validation error",
    details: error.flatten(),
  });
}

function resolveClockInput(
  nowMs: number,
  serviceDate?: string,
  timeSec?: number,
  timestamp?: string | number,
): ServiceClock {
  if (serviceDate !== undefined && timeSec !== undefined) {
    return { serviceDate, timeSec };
  }
  if (timestamp !== undefined) {
    const dt = new Date(timestamp);
    if (Number.isNaN(dt.getTime())) {
      throw new Error(`Invalid timestamp "${String(timestamp)}"`);
    }
    return toServiceClock(dt);
  }
  const base = toServiceClock(new Date(nowMs));
  return {
    serviceDate: serviceDate ?? base.serviceDate,
    timeSec: timeSec ?? base.timeSec,
  };
}

export function createV1Router(deps: V1RouterDeps): Router {
  const router = Router();
  const { staticData, snapshotStore, sessionStore, sessionTtlMs } = deps;
  const nowMs = deps.nowMs ?? Date.now;
  const index = getTransitIndex(staticData);

  const syncCheckCache = new Map<
    string,
    { cachedAtMs: number; result: ReturnType<typeof diagnoseSyncAvailability> }
  >();

  const validateSyncStations = (
    res: Response,
    stations: { origin: string; destination?: string; nexusHint?: string },
  ): boolean => {
    if (!index.stationById.has(stations.origin)) {
      res.status(400).json({ error: `Unknown origin station "${stations.origin}"` });
      return false;
    }
    if (stations.destination && !index.stationById.has(stations.destination)) {
      res.status(400).json({ error: `Unknown destination station "${stations.destination}"` });
      return false;
    }
    if (stations.nexusHint && !index.stationById.has(stations.nexusHint)) {
      res.status(400).json({ error: `Unknown meeting station "${stations.nexusHint}"` });
      return false;
    }
    return true;
  };

  const guardSyncAvailability = (
    res: Response,
    params: Parameters<typeof diagnoseSyncAvailability>[3],
    fallbackMessage: string,
  ): boolean => {
    const snapshot = snapshotStore.get();
    const availability = diagnoseSyncAvailability(
      staticData,
      snapshot.overlay,
      deps.disruptions?.() ?? [],
      params,
    );
    if (!availability.canProceed) {
      const block = availability.issues.find((i) => i.severity === "block");
      res.status(400).json({
        error: block?.message ?? fallbackMessage,
        code: block?.code ?? "NO_CORRIDOR_SERVICE",
        availability,
      });
      return false;
    }
    return true;
  };

  // GET /v1/stations
  router.get("/stations", (req, res) => {
    const parsed = stationsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const transferOnly = parsed.data.transferOnly === "true";
    const stations = transferOnly
      ? staticData.stations.filter((s) => s.isTransfer)
      : staticData.stations;
    res.json({
      stations,
      lines: staticData.lines,
      meta,
    });
  });

  // GET /v1/fare?orig=EMBR&dest=MCAR&category=clipper
  router.get("/fare", (req, res) => {
    const parsed = fareQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const orig = parsed.data.orig.trim().toUpperCase();
    const dest = parsed.data.dest.trim().toUpperCase();
    const category = parsed.data.category?.trim().toLowerCase() ?? "clipper";

    try {
      const fare = calculateFare(staticData.fares, orig, dest, category);
      const allCategories = calculateAllFares(staticData.fares, orig, dest);
      res.json({ fare, allCategories });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Invalid fare query",
      });
    }
  });

  // GET /v1/departures/:station
  router.get("/departures/:station", (req, res) => {
    const stationId = String(req.params.station ?? "")
      .trim()
      .toUpperCase();
    const station = index.stationById.get(stationId);
    if (!station) {
      res.status(404).json({ error: `Unknown station "${stationId}"` });
      return;
    }

    const now = nowMs();
    const snapshot = snapshotStore.get();
    const rawList = snapshot.etdByStation[stationId] ?? [];
    const estimates: EtdEstimate[] = rawList.map((r) => ({
      minutes: r.minutes,
      platformCode: r.platformCode,
      destinationStationId: r.destinationStationId,
      destinationName: r.destinationName,
      lineId: r.lineId,
      direction: r.direction,
      delaySec: r.delaySec,
    }));

    const resolvedList = resolveDepartures(staticData, snapshot.overlay, {
      stationId,
      estimates,
      now: new Date(now),
    });

    const departures = rawList.map((raw, idx) => ({
      ...raw,
      resolved: resolvedList[idx] ?? null,
    }));

    // BART publishes no countdowns for some lines (the OAK connector), so fill those from the timetable.
    const scheduleOnlyLines = station.lines.filter(
      (id) => index.lineById.get(id)?.realtime === false,
    );
    const scheduled =
      scheduleOnlyLines.length > 0
        ? deriveScheduledDepartures(staticData, snapshot.overlay, {
            stationId,
            now: new Date(now),
            lineIds: scheduleOnlyLines,
          })
        : [];

    const alerts = findAlertsForStation(stationId, station.lines, snapshot.alerts);

    res.json({
      stationId: station.id,
      stationName: station.name,
      departures,
      scheduled,
      alerts,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.etdUpdatedAtMs),
    });
  });

  // POST /v1/trip
  router.post("/trip", (req, res) => {
    const parsed = tripBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const body = parsed.data;
    const origin = body.origin.trim().toUpperCase();
    const destination = body.destination.trim().toUpperCase();
    const now = nowMs();

    let clock: ServiceClock;
    try {
      clock = resolveClockInput(now, body.serviceDate, body.timeSec, body.timestamp);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Invalid clock input",
      });
      return;
    }

    const snapshot = snapshotStore.get();
    try {
      const itineraries = planTrip(staticData, snapshot.overlay, {
        origin,
        destination,
        serviceDate: clock.serviceDate,
        timeSec: clock.timeSec,
        mode: body.mode,
        maxTransfers: body.maxTransfers,
        maxResults: body.maxResults,
        searchWindowSec: body.searchWindowSec,
        fareCategory: body.fareCategory,
        includeBus: body.includeBus,
      });

      res.json({
        itineraries: itineraries.map((itinerary) => ({
          ...itinerary,
          warnings: findAlertsForItinerary(itinerary, snapshot.alerts),
        })),
        snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Invalid trip query",
      });
    }
  });

  // GET /v1/trains
  router.get("/trains", (req, res) => {
    const parsed = trainsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const now = nowMs();
    const snapshot = snapshotStore.get();
    const rawTrains = deriveTrainPositions(staticData, snapshot.overlay, new Date(now), {
      lineId: parsed.data.lineId,
      includeBus: parsed.data.includeBus === "true",
      hideUnconfirmedRealtime: true,
    });
    const trains = annotateHeldTrains(rawTrains, deps.heldTrains?.());
    const lineId = parsed.data.lineId;
    const disruptions = (deps.disruptions?.() ?? []).filter((d) => !lineId || d.lineId === lineId);

    res.json({
      trains,
      count: trains.length,
      disruptions,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // GET /v1/trains/:tripId
  router.get("/trains/:tripId", (req, res) => {
    const tripId = String(req.params.tripId ?? "").trim();
    const now = nowMs();
    const snapshot = snapshotStore.get();
    const rawTrain = deriveTrainPosition(staticData, snapshot.overlay, tripId, new Date(now));
    if (!rawTrain) {
      res.status(404).json({
        error: `Active train "${tripId}" not found`,
        snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
      });
      return;
    }
    const train = annotateHeldTrain(rawTrain, deps.heldTrains?.());
    const upcomingStops =
      deriveUpcomingStops(staticData, snapshot.overlay, tripId, new Date(now)) ?? [];
    res.json({
      train: {
        ...train,
        upcomingStops,
      },
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // GET /v1/alerts
  router.get("/alerts", (req, res) => {
    const parsed = alertsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const now = nowMs();
    const snapshot = snapshotStore.get();
    const lineFilter = parsed.data.lineId?.trim().toLowerCase();
    const stationFilter = parsed.data.stationId?.trim().toUpperCase();
    const sourceFilter = parsed.data.source;

    const alerts = snapshot.alerts.filter((alert) => {
      if (sourceFilter && alert.source !== sourceFilter) return false;
      const isSystemWide =
        alert.affectedLineIds.length === 0 && alert.affectedStationIds.length === 0;
      if (isSystemWide) return true;
      if (lineFilter && !alert.affectedLineIds.includes(lineFilter)) {
        return false;
      }
      if (stationFilter && !alert.affectedStationIds.includes(stationFilter)) {
        return false;
      }
      return true;
    });

    res.json({
      alerts,
      count: alerts.length,
      // Upcoming work from bart.gov's RSS. It carries no line or station data, so it's unfiltered.
      planned: snapshot.plannedAdvisories,
      snapshot: buildSnapshotMeta(
        snapshot,
        now,
        snapshot.alertsUpdatedAtMs,
        ALERTS_STALE_SNAPSHOT_MS,
      ),
    });
  });

  // GET /v1/overlay
  router.get("/overlay", (_req, res) => {
    const now = nowMs();
    const snapshot = snapshotStore.get();
    res.json({
      overlay: snapshot.overlay,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // GET /v1/sync/check
  router.get("/sync/check", (req, res) => {
    const parsed = syncCheckQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const q = parsed.data;
    const origin = q.origin.trim().toUpperCase();
    let destination = q.destination?.trim().toUpperCase();
    let nexusHint = q.nexusHint?.trim().toUpperCase();
    if (!validateSyncStations(res, { origin, destination, nexusHint })) {
      return;
    }

    let padding: SyncPadding | undefined;
    let existingRiders:
      Array<{ id: string; origin: string; earliestDepartureSec?: number }> | undefined;

    const now = nowMs();
    if (q.code) {
      const existing = sessionStore.get(q.code.trim().toUpperCase(), now);
      if (existing) {
        destination ??= existing.destination;
        nexusHint ??= existing.nexusHint;
        padding = existing.padding;
        existingRiders = existing.riders.map((r) => ({
          id: r.id,
          origin: r.origin,
          earliestDepartureSec: r.earliestDepartureSec,
        }));
      }
    }

    const snapshot = snapshotStore.get();
    try {
      const clock = resolveClockInput(now, q.serviceDate, q.timeSec);
      const disruptions = deps.disruptions?.() ?? [];
      const disruptionKey = disruptions.map((d) => d.id).join(",");
      const bucketSec = Math.floor(clock.timeSec / 30);
      const cacheKey = !q.code
        ? `${snapshot.version}|${disruptionKey}|${clock.serviceDate}|${bucketSec}|${origin}|${destination ?? ""}|${nexusHint ?? ""}`
        : null;

      let availability = cacheKey ? syncCheckCache.get(cacheKey)?.result : undefined;
      if (cacheKey && availability) {
        const cached = syncCheckCache.get(cacheKey)!;
        if (now - cached.cachedAtMs > 20_000) {
          syncCheckCache.delete(cacheKey);
          availability = undefined;
        }
      }

      if (!availability) {
        availability = diagnoseSyncAvailability(staticData, snapshot.overlay, disruptions, {
          origin,
          destination,
          nexusHint,
          serviceDate: clock.serviceDate,
          timeSec: clock.timeSec,
          padding,
          existingRiders,
        });
        if (cacheKey) {
          if (syncCheckCache.size >= 64) {
            const oldestKey = syncCheckCache.keys().next().value;
            if (oldestKey !== undefined) syncCheckCache.delete(oldestKey);
          }
          syncCheckCache.set(cacheKey, { cachedAtMs: now, result: availability });
        }
      }

      res.json({
        ...availability,
        snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Invalid sync check query",
      });
    }
  });

  // POST /v1/sync
  router.post("/sync", (req, res) => {
    const parsed = createSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const body = parsed.data;
    const origin = body.origin.trim().toUpperCase();
    const destination = body.destination?.trim().toUpperCase();
    const nexusHint = body.nexusHint?.trim().toUpperCase();
    if (!validateSyncStations(res, { origin, destination, nexusHint })) {
      return;
    }

    const now = nowMs();
    sessionStore.pruneExpired(now);
    if (sessionStore.listActive(now).length >= MAX_ACTIVE_SYNC_SESSIONS) {
      res.status(503).json({ error: "Too many active sync sessions. Try again shortly." });
      return;
    }
    const clock = resolveClockInput(now);
    if (
      !guardSyncAvailability(
        res,
        {
          origin,
          destination,
          nexusHint,
          serviceDate: clock.serviceDate,
          timeSec: clock.timeSec,
          earliestDepartureSec: body.earliestDepartureSec,
          padding: body.padding,
        },
        "No service available for this sync right now.",
      )
    ) {
      return;
    }
    const snapshot = snapshotStore.get();
    const code = generateShareCode((c) => sessionStore.get(c, now) !== null);
    const riderId = "rider-1";
    const session: SyncSession = {
      code,
      createdAtMs: now,
      updatedAtMs: now,
      expiresAtMs: now + sessionTtlMs,
      riders: [
        {
          id: riderId,
          label: body.label ?? "Rider 1",
          origin,
          earliestDepartureSec: body.earliestDepartureSec,
          joinedAtMs: now,
        },
      ],
      destination,
      nexusHint,
      padding: body.padding ?? { ...DEFAULT_SYNC_PADDING },
      status: "WAITING",
      itinerary: null,
      lastSnapshotVersion: snapshot.version,
      lastBreakReasons: [],
    };

    const created = sessionStore.create(session);
    res.status(201).json({
      session: created,
      riderId,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // POST /v1/sync/:code/join
  router.post("/sync/:code/join", (req, res) => {
    const parsed = joinSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    if (session.riders.length >= MAX_RIDERS_PER_SYNC_SESSION) {
      res.status(400).json({ error: "Sync room is full" });
      return;
    }

    const origin = parsed.data.origin.trim().toUpperCase();
    if (!index.stationById.has(origin)) {
      res.status(400).json({ error: `Unknown origin station "${origin}"` });
      return;
    }

    const snapshot = snapshotStore.get();
    const clock = resolveClockInput(now);
    if (
      !guardSyncAvailability(
        res,
        {
          origin,
          destination: session.destination,
          nexusHint: session.nexusHint,
          serviceDate: clock.serviceDate,
          timeSec: clock.timeSec,
          earliestDepartureSec: parsed.data.earliestDepartureSec,
          padding: session.padding,
          existingRiders: session.riders.map((r) => ({
            id: r.id,
            origin: r.origin,
            earliestDepartureSec: r.earliestDepartureSec,
          })),
        },
        "No service available to join this sync right now.",
      )
    ) {
      return;
    }

    const riderNum = session.riders.length + 1;
    const riderId = `rider-${riderNum}`;
    const updated: SyncSession = {
      ...session,
      updatedAtMs: now,
      riders: [
        ...session.riders,
        {
          id: riderId,
          label: parsed.data.label ?? `Rider ${riderNum}`,
          origin,
          earliestDepartureSec: parsed.data.earliestDepartureSec,
          joinedAtMs: now,
        },
      ],
    };

    const saved = sessionStore.save(updated);
    res.json({
      session: saved,
      riderId,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // GET /v1/sync/:code
  router.get("/sync/:code", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const snapshot = snapshotStore.get();
    res.json({
      session,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // POST /v1/sync/:code/plan
  router.post("/sync/:code/plan", (req, res) => {
    const parsed = planSyncBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    if (session.riders.length < 2) {
      res.status(400).json({ error: "At least 2 riders must join before planning sync" });
      return;
    }

    const body = parsed.data ?? {};
    const destination =
      body.destination !== undefined ? body.destination.trim().toUpperCase() : session.destination;
    const nexusHint =
      body.nexusHint !== undefined ? body.nexusHint.trim().toUpperCase() : session.nexusHint;
    const padding = body.padding ?? session.padding;

    const clock = resolveClockInput(now, body.serviceDate, body.timeSec);
    const snapshot = snapshotStore.get();

    try {
      const itinerary = planSync(staticData, snapshot.overlay, {
        riders: session.riders.map((r) => ({
          id: r.id,
          origin: r.origin,
          earliestDepartureSec: r.earliestDepartureSec,
        })),
        destination,
        nexusHint,
        serviceDate: clock.serviceDate,
        timeSec: clock.timeSec,
        padding,
        maxTransfersPerRider: body.maxTransfersPerRider,
        searchWindowSec: body.searchWindowSec,
        fareCategory: body.fareCategory,
        includeBus: body.includeBus,
      });

      let unplannableReason: SyncAvailabilityIssue | null = null;
      if (!itinerary) {
        const firstRider = session.riders[0]!;
        const avail = diagnoseSyncAvailability(
          staticData,
          snapshot.overlay,
          deps.disruptions?.() ?? [],
          {
            origin: firstRider.origin,
            destination,
            nexusHint,
            serviceDate: clock.serviceDate,
            timeSec: clock.timeSec,
            earliestDepartureSec: firstRider.earliestDepartureSec,
            padding,
            searchWindowSec: body.searchWindowSec,
            includeBus: body.includeBus,
            existingRiders: session.riders.slice(1).map((r) => ({
              id: r.id,
              origin: r.origin,
              earliestDepartureSec: r.earliestDepartureSec,
            })),
          },
        );
        unplannableReason = avail.issues.find((i) => i.severity === "block") ?? {
          code: "NO_OVERLAP_WINDOW",
          severity: "block",
          message: "No matching train connection found in the next 2 hours.",
        };
      }

      const updated: SyncSession = {
        ...session,
        updatedAtMs: now,
        destination,
        nexusHint,
        padding,
        itinerary,
        brokenReplacementItinerary: null,
        status: itinerary ? "SYNC_OK" : "NO_SERVICE",
        lastSnapshotVersion: snapshot.version,
        lastBreakReasons: [],
        unplannableReason,
      };
      const saved = sessionStore.save(updated);
      deps.onSessionPlanned?.(saved, snapshot);

      res.json({
        session: saved,
        itinerary,
        snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Invalid sync plan request",
      });
    }
  });

  // GET /v1/push/config
  router.get("/push/config", (_req, res) => {
    res.set("Cache-Control", "no-store");
    const pushService = deps.pushService;
    res.json({
      enabled: pushService?.isEnabled() ?? false,
      publicKey: pushService?.getPublicKey() ?? null,
    });
  });

  // POST /v1/push/alarms
  router.post("/push/alarms", (req, res) => {
    const pushService = deps.pushService;
    if (!pushService || !pushService.isEnabled()) {
      res.status(503).json({ error: "Background push notifications are unavailable." });
      return;
    }
    const parsed = pushAlarmBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const stationId = parsed.data.stationId.toUpperCase();
    if (!index.stationById.has(stationId)) {
      res.status(400).json({ error: `Unknown station "${stationId}"` });
      return;
    }

    try {
      const registered = pushService.registerAlarm({
        subscription: parsed.data.subscription,
        tripId: parsed.data.tripId,
        stationId,
        leadMinutes: parsed.data.leadMinutes,
        lineId: parsed.data.lineId,
        headsign: parsed.data.headsign,
        serviceDate: parsed.data.serviceDate,
        arrivalSec: parsed.data.arrivalSec,
      });
      res.status(201).json(registered);
    } catch (err) {
      if (err instanceof PushCapacityError) {
        res.status(503).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  // DELETE /v1/push/alarms/:id
  router.delete("/push/alarms/:id", (req, res) => {
    const id = String(req.params.id ?? "").trim();
    const removed = deps.pushService?.removeAlarmById(id) ?? false;
    res.json({ removed });
  });

  // DELETE /v1/push/alarms
  router.delete("/push/alarms", (req, res) => {
    const parsed = pushAlarmDeleteBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const removed =
      deps.pushService?.removeAlarmByTrip(parsed.data.endpoint, parsed.data.tripId) ?? false;
    res.json({ removed });
  });

  // POST /v1/push/sync/:code
  router.post("/push/sync/:code", (req, res) => {
    const pushService = deps.pushService;
    if (!pushService || !pushService.isEnabled()) {
      res.status(503).json({ error: "Background push notifications are unavailable." });
      return;
    }
    const parsed = pushSyncBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }

    try {
      pushService.registerSyncWatcher({
        code,
        riderId: parsed.data.riderId,
        subscription: parsed.data.subscription,
        expiresAtMs: session.expiresAtMs,
      });
      res.status(201).json({ code, expiresAtMs: session.expiresAtMs });
    } catch (err) {
      if (err instanceof PushCapacityError) {
        res.status(503).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  // DELETE /v1/push/sync/:code
  router.delete("/push/sync/:code", (req, res) => {
    const parsed = pushSyncDeleteBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const removed = deps.pushService?.removeSyncWatcher(code, parsed.data.endpoint) ?? false;
    res.json({ removed });
  });

  // POST /v1/push/test
  router.post("/push/test", async (req, res) => {
    const pushService = deps.pushService;
    if (!pushService || !pushService.isEnabled()) {
      res.status(503).json({ error: "Background push notifications are unavailable." });
      return;
    }
    const parsed = pushTestBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    try {
      await pushService.sendTestPush(parsed.data.subscription);
      res.json({ sent: true });
    } catch (err) {
      if (err instanceof PushRateLimitError) {
        res.status(429).json({ error: err.message });
        return;
      }
      const status =
        err && typeof err === "object" ? (err as { statusCode?: unknown }).statusCode : undefined;
      if (status === 404 || status === 410) {
        res.status(410).json({ error: "Push subscription expired. Re-enable notifications." });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : "Could not deliver test notification.",
      });
    }
  });

  return router;
}
