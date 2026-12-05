import { randomUUID } from "node:crypto";

import { meta } from "@tidebound/bart-data";
import {
  annotateHeldTrain,
  annotateHeldTrains,
  BOARDING_LEAD_SEC,
  buildLockedTripsForRiders,
  calculateAllFares,
  calculateFare,
  DEFAULT_SYNC_PADDING,
  deriveMissedStopRecovery,
  deriveRiderLiveTrainStatus,
  deriveScheduledDepartures,
  deriveTrainPosition,
  deriveTrainPositions,
  deriveUpcomingStops,
  diagnoseSyncAvailability,
  formatCarPosition,
  formatServiceTime,
  getTransitIndex,
  hasLegStartedDeparting,
  planSync,
  planTrip,
  QUIET_ARRIVAL_AFTER_SEC,
  READY_TOGGLE_COOLDOWN_MS,
  resolveDepartures,
  toServiceClock,
  UNDO_WINDOW_MS,
  type BartStaticData,
  type Disruption,
  type EtdEstimate,
  type HeldTrainInfo,
  type ServiceClock,
  type SyncAvailabilityIssue,
  type SyncItinerary,
  type SyncPadding,
  type TripLeg,
} from "@tidebound/bart-math";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { getClientIp, SlidingWindowLimiter } from "../rate-limit";

import { findAlertsForItinerary, findAlertsForStation } from "../alerts";
import {
  PushCapacityError,
  PushRateLimitError,
  pushSubscriptionSchema,
  type WebPushService,
} from "../push/push-service";
import type { SyncBroadcastMeta } from "../realtime/socket";
import { ALERTS_STALE_SNAPSHOT_MS, buildSnapshotMeta } from "../stores/snapshot-store";
import type {
  RealtimeSnapshot,
  SessionStore,
  SnapshotStore,
  SyncDestinationRequest,
  SyncSession,
} from "../stores/types";
import { generateShareCode } from "../stores/session-store";
import { reconcileRidersWithPlan, withLockOrigins } from "../sync-reconcile";

export const MAX_ACTIVE_SYNC_SESSIONS = 1_000;
export const MAX_RIDERS_PER_SYNC_SESSION = 4;
export const NEXUS_CHANGE_COOLDOWN_MS = 30_000;

export interface V1RouterDeps {
  staticData: BartStaticData;
  snapshotStore: SnapshotStore;
  sessionStore: SessionStore;
  sessionTtlMs: number;
  nowMs?: () => number;
  onSessionPlanned?: (
    session: SyncSession,
    snapshot: RealtimeSnapshot,
    meta?: SyncBroadcastMeta,
  ) => void;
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

const syncPrioritySchema = z.enum(["meet-asap", "fastest"]);

const createSyncSchema = z.object({
  origin: z.string().min(1),
  label: z.string().trim().min(1).max(60).optional(),
  earliestDepartureSec: z.number().int().nonnegative().optional(),
  destination: z.string().min(1).optional(),
  nexusHint: z.string().min(1).optional(),
  priority: syncPrioritySchema.optional(),
  padding: paddingSchema.optional(),
});

const joinSyncSchema = z.object({
  origin: z.string().min(1),
  label: z.string().trim().min(1).max(60).optional(),
  earliestDepartureSec: z.number().int().nonnegative().optional(),
});

const patchSyncSchema = z
  .object({
    destination: z.union([z.string().min(1), z.null()]).optional(),
    nexusHint: z.union([z.string().min(1), z.null()]).optional(),
    priority: syncPrioritySchema.optional(),
    padding: paddingSchema.optional(),
    isLocked: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.destination !== undefined ||
      d.nexusHint !== undefined ||
      d.priority !== undefined ||
      d.padding !== undefined ||
      d.isLocked !== undefined,
    { message: "At least one room setting field is required" },
  );

const transferHostSchema = z.object({
  nextHostRiderId: z.string().trim().min(1),
});

const carPositionSchema = z.union([
  z.object({
    mode: z.literal("zone"),
    value: z.enum(["front", "middle", "back"]),
  }),
  z
    .object({
      mode: z.literal("car"),
      car: z.number().int().min(1).max(12),
      totalCars: z.number().int().min(1).max(12),
    })
    .refine((d) => d.car <= d.totalCars, {
      message: "car must not exceed totalCars",
    }),
]);

const patchRiderSchema = z
  .object({
    origin: z.string().min(1).optional(),
    label: z.string().trim().min(1).max(60).optional(),
    earliestDepartureSec: z
      .union([z.number().int().nonnegative().max(172800), z.null()])
      .optional(),
    readyMode: z.enum(["ON_TIME", "CATCH_NEXT"]).optional(),
    carPosition: z.union([carPositionSchema, z.null()]).optional(),
  })
  .refine(
    (d) =>
      d.origin !== undefined ||
      d.label !== undefined ||
      d.earliestDepartureSec !== undefined ||
      d.readyMode !== undefined ||
      d.carPosition !== undefined,
    { message: "At least one rider field is required" },
  );

const createRequestSchema = z.object({
  destination: z.union([z.string().min(1), z.null()]),
});

const resolveRequestSchema = z.object({
  decision: z.enum(["APPROVE", "DECLINE"]),
});

const planSyncBodySchema = z
  .object({
    destination: z.string().min(1).optional(),
    nexusHint: z.string().min(1).optional(),
    priority: syncPrioritySchema.optional(),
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
  syncCategories: z
    .object({
      critical: z.boolean(),
      updates: z.boolean(),
      boarding: z.boolean().optional(),
      transfer: z.boolean().optional(),
    })
    .optional(),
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

  const syncCheckIpLimiter = new SlidingWindowLimiter({ maxRequests: 60, windowMs: 60_000 });
  const syncLookupIpLimiter = new SlidingWindowLimiter({ maxRequests: 60, windowMs: 60_000 });
  const syncCreateIpLimiter = new SlidingWindowLimiter({ maxRequests: 10, windowMs: 10 * 60_000 });
  const syncJoinIpLimiter = new SlidingWindowLimiter({ maxRequests: 20, windowMs: 60_000 });
  const syncRequestRiderLimiter = new SlidingWindowLimiter({ maxRequests: 3, windowMs: 60_000 });
  const syncMutationRiderLimiter = new SlidingWindowLimiter({ maxRequests: 20, windowMs: 60_000 });
  const pushIpLimiter = new SlidingWindowLimiter({ maxRequests: 30, windowMs: 60_000 });

  const enforceRateLimit = (
    res: Response,
    limiter: SlidingWindowLimiter,
    key: string,
    now: number,
    message: string,
  ): boolean => {
    const result = limiter.consume(key, now);
    if (!result.allowed) {
      res.set("Retry-After", String(result.retryAfterSec));
      res.status(429).json({ error: message, retryAfterSec: result.retryAfterSec });
      return false;
    }
    return true;
  };

  const stationLabel = (id: string): string => index.stationById.get(id)?.name ?? id;

  const readRiderToken = (req: Request): string | null => {
    const raw = req.header("x-rider-token")?.trim();
    return raw && raw.length > 0 ? raw : null;
  };

  const authenticateRider = (res: Response, code: string, req: Request): string | null => {
    const token = readRiderToken(req);
    if (!token) {
      res.status(401).json({ error: "Missing x-rider-token header" });
      return null;
    }
    const riderId = sessionStore.getRiderIdByToken(code, token);
    if (!riderId) {
      res.status(403).json({ error: "Invalid rider token for this sync room" });
      return null;
    }
    return riderId;
  };

  const requireHost = (res: Response, session: SyncSession, req: Request): string | null => {
    const actorId = authenticateRider(res, session.code, req);
    if (!actorId) return null;
    if (actorId !== session.hostRiderId) {
      res.status(403).json({ error: "Only the host can perform this action" });
      return null;
    }
    return actorId;
  };

  const requireSelf = (
    res: Response,
    session: SyncSession,
    targetRiderId: string,
    req: Request,
  ): string | null => {
    const actorId = authenticateRider(res, session.code, req);
    if (!actorId) return null;
    if (actorId !== targetRiderId) {
      res.status(403).json({ error: "You can only update your own rider details" });
      return null;
    }
    return actorId;
  };

  const requireSelfOrHost = (
    res: Response,
    session: SyncSession,
    targetRiderId: string,
    req: Request,
  ): string | null => {
    const actorId = authenticateRider(res, session.code, req);
    if (!actorId) return null;
    if (actorId !== targetRiderId && actorId !== session.hostRiderId) {
      res.status(403).json({ error: "Only the host or that rider can perform this action" });
      return null;
    }
    return actorId;
  };

  const resolveLiveTrainStatusWithLength = (
    snapshot: RealtimeSnapshot,
    riderOrigin: string,
    tripId: string,
    evalDate: Date,
    fallbackLength?: number,
    platformCode?: string,
  ) => {
    const status = deriveRiderLiveTrainStatus(staticData, snapshot.overlay, tripId, evalDate);
    if (!status) return null;
    const rawTrip = index.tripById.get(tripId);
    const lastStopPi = rawTrip?.stopTimes[rawTrip.stopTimes.length - 1]?.[0];
    const terminusId =
      lastStopPi !== undefined ? index.platformByIndex[lastStopPi]?.stationId : undefined;
    const candidateEtds = [
      ...(snapshot.etdByStation[riderOrigin] ?? []),
      ...(snapshot.etdByStation[status.nextStationId] ?? []),
    ];
    const match = candidateEtds.find(
      (e) =>
        e.lineId === status.lineId &&
        typeof e.length === "number" &&
        e.length >= 2 &&
        e.length <= 10 &&
        (!terminusId || !e.destinationStationId || e.destinationStationId === terminusId) &&
        (!platformCode || e.platformCode === platformCode),
    );
    const trainLength = match?.length ?? fallbackLength;
    return trainLength !== undefined ? { ...status, trainLength } : status;
  };

  const buildAvailabilityRiders = (
    session: SyncSession,
    snapshot: RealtimeSnapshot,
    evalDate: Date,
  ) =>
    buildLockedTripsForRiders(
      staticData,
      snapshot.overlay,
      withLockOrigins(session.riders, session.itinerary, session.destination),
      evalDate,
    );

  const recomputeSyncFields = (
    session: SyncSession,
    snapshot: RealtimeSnapshot,
    clock: ServiceClock,
    opts?: {
      maxTransfersPerRider?: number;
      searchWindowSec?: number;
      fareCategory?: string;
      includeBus?: boolean;
      clockMs?: number;
      keepUndoRiderId?: string;
    },
  ): Pick<
    SyncSession,
    | "riders"
    | "itinerary"
    | "brokenReplacementItinerary"
    | "standbyItinerary"
    | "status"
    | "lastSnapshotVersion"
    | "lastBreakReasons"
    | "unplannableReason"
  > => {
    const evalMs = opts?.clockMs ?? nowMs();
    const evalDate = new Date(evalMs);
    const keepUndoIds = opts?.keepUndoRiderId ? new Set([opts.keepUndoRiderId]) : undefined;

    if (session.riders.length < 2) {
      return {
        riders: session.riders.map((r) => ({
          ...r,
          activeLegIndex: 0,
          progress: "WAITING",
          boardedTripId: null,
          departedLegTripId: null,
          previousBoardedTripId: null,
          carPosition: null,
          assumedMissedAtMs: null,
          assumedMissedTripId: keepUndoIds?.has(r.id) ? (r.assumedMissedTripId ?? null) : null,
          undoDeadlineMs: keepUndoIds?.has(r.id) ? (r.undoDeadlineMs ?? null) : null,
          quietArrivalSuppressedUntilMs: null,
          missedStopRecovery: null,
          liveTrainStatus: null,
        })),
        itinerary: null,
        brokenReplacementItinerary: null,
        standbyItinerary: null,
        status: "WAITING",
        lastSnapshotVersion: snapshot.version,
        lastBreakReasons: [],
        unplannableReason: null,
      };
    }

    const lockedInputs = buildAvailabilityRiders(session, snapshot, evalDate);

    const itinerary = planSync(staticData, snapshot.overlay, {
      riders: lockedInputs,
      destination: session.destination,
      nexusHint: session.nexusHint,
      priority: session.priority,
      serviceDate: clock.serviceDate,
      timeSec: clock.timeSec,
      padding: session.padding,
      maxTransfersPerRider: opts?.maxTransfersPerRider,
      searchWindowSec: opts?.searchWindowSec,
      fareCategory: opts?.fareCategory,
      includeBus: opts?.includeBus,
    });

    const nextRiders = reconcileRidersWithPlan(session.riders, itinerary, clock, evalMs, {
      keepUndoRiderIds: keepUndoIds,
      prevItinerary: session.itinerary,
      refreshLiveStatus: (r, prevLegOrigin) =>
        resolveLiveTrainStatusWithLength(
          snapshot,
          prevLegOrigin,
          r.boardedTripId!,
          evalDate,
          r.liveTrainStatus?.trainLength,
        ),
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
          destination: session.destination,
          nexusHint: session.nexusHint,
          serviceDate: clock.serviceDate,
          timeSec: clock.timeSec,
          earliestDepartureSec: firstRider.earliestDepartureSec,
          padding: session.padding,
          searchWindowSec: opts?.searchWindowSec,
          includeBus: opts?.includeBus,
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

    return {
      riders: nextRiders,
      itinerary,
      brokenReplacementItinerary: null,
      standbyItinerary: null,
      status: itinerary ? "SYNC_OK" : "NO_SERVICE",
      lastSnapshotVersion: snapshot.version,
      lastBreakReasons: [],
      unplannableReason,
    };
  };

  const describeImpactPreview = (
    baseline: SyncItinerary | null,
    candidate: SyncItinerary | null,
  ): { compatible: boolean; impactSummary: string } => {
    if (!candidate) {
      return {
        compatible: false,
        impactSummary: "No compatible train connection right now for that destination.",
      };
    }
    const meetName = stationLabel(candidate.meetStationId);
    const meetTime = formatServiceTime(candidate.meetTimeSec);
    if (!baseline) {
      return { compatible: true, impactSummary: `Meet at ${meetName} at ${meetTime}` };
    }
    const deltaMin = Math.round((candidate.meetTimeSec - baseline.meetTimeSec) / 60);
    const deltaLabel =
      deltaMin === 0 ? "same time" : deltaMin > 0 ? `+${deltaMin} min` : `${deltaMin} min`;
    if (baseline.sharedTripId && candidate.sharedTripId === baseline.sharedTripId) {
      return { compatible: true, impactSummary: `Same meet train (${deltaLabel})` };
    }
    return {
      compatible: true,
      impactSummary: `Meet at ${meetName} at ${meetTime} (${deltaLabel})`,
    };
  };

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
    const now = nowMs();
    if (
      !enforceRateLimit(
        res,
        syncCheckIpLimiter,
        getClientIp(req),
        now,
        "Too many sync checks. Wait a moment and try again.",
      )
    ) {
      return;
    }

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
    if (destination && destination === origin) {
      res.status(400).json({ error: "Pick two different stations.", code: "SAME_STATIONS" });
      return;
    }

    const snapshot = snapshotStore.get();
    let padding: SyncPadding | undefined;
    let existingRiders: ReturnType<typeof buildAvailabilityRiders> | undefined;

    if (q.code) {
      const existing = sessionStore.get(q.code.trim().toUpperCase(), now);
      if (existing) {
        destination ??= existing.destination;
        nexusHint ??= existing.nexusHint;
        padding = existing.padding;
        existingRiders = buildAvailabilityRiders(existing, snapshot, new Date(now));
      }
    }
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
    const now = nowMs();
    if (
      !enforceRateLimit(
        res,
        syncCreateIpLimiter,
        getClientIp(req),
        now,
        "Too many sync rooms created. Wait a few minutes and try again.",
      )
    ) {
      return;
    }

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
    if (destination && destination === origin) {
      res.status(400).json({ error: "Pick two different stations.", code: "SAME_STATIONS" });
      return;
    }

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
    const riderToken = randomUUID();
    const session: SyncSession = {
      code,
      createdAtMs: now,
      updatedAtMs: now,
      expiresAtMs: now + sessionTtlMs,
      hostRiderId: riderId,
      isLocked: false,
      revision: 1,
      nextRiderSeq: 2,
      lastChangeSummary: null,
      pendingRequests: [],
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
      priority: body.priority ?? "meet-asap",
      padding: body.padding ?? { ...DEFAULT_SYNC_PADDING },
      status: "WAITING",
      itinerary: null,
      lastSnapshotVersion: snapshot.version,
      lastBreakReasons: [],
    };

    const created = sessionStore.create(session);
    sessionStore.setRiderToken(created.code, riderId, riderToken);
    res.status(201).json({
      session: created,
      riderId,
      riderToken,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // POST /v1/sync/:code/join
  router.post("/sync/:code/join", (req, res) => {
    const now = nowMs();
    if (
      !enforceRateLimit(
        res,
        syncJoinIpLimiter,
        getClientIp(req),
        now,
        "Too many join attempts. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const parsed = joinSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    if (session.isLocked) {
      res.status(403).json({ error: "This sync is locked by the host" });
      return;
    }
    if (session.riders.length >= MAX_RIDERS_PER_SYNC_SESSION) {
      res.status(400).json({
        error: `Sync room is full (${MAX_RIDERS_PER_SYNC_SESSION}/${MAX_RIDERS_PER_SYNC_SESSION} riders)`,
      });
      return;
    }

    const origin = parsed.data.origin.trim().toUpperCase();
    if (!validateSyncStations(res, { origin })) {
      return;
    }

    const snapshot = snapshotStore.get();
    const clock = resolveClockInput(now);
    const lockedExisting = buildAvailabilityRiders(session, snapshot, new Date(now));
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
          existingRiders: lockedExisting,
        },
        "No service available to join this sync right now.",
      )
    ) {
      return;
    }

    const seq = Math.max(
      session.nextRiderSeq ?? session.riders.length + 1,
      session.riders.length + 1,
    );
    const riderId = `rider-${seq}`;
    const riderToken = randomUUID();
    const label = parsed.data.label ?? `Rider ${seq}`;
    const withNewRider: SyncSession = {
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      nextRiderSeq: seq + 1,
      lastChangeSummary: `${label} joined from ${stationLabel(origin)}`,
      riders: [
        ...session.riders,
        {
          id: riderId,
          label,
          origin,
          earliestDepartureSec: parsed.data.earliestDepartureSec,
          joinedAtMs: now,
        },
      ],
    };

    const recomputed = recomputeSyncFields(withNewRider, snapshot, clock);
    if ((session.status === "SYNC_OK" || session.status === "ADJUSTED") && !recomputed.itinerary) {
      res.status(409).json({
        error: "Joining from that station cannot connect with riders already on board.",
      });
      return;
    }
    const updated: SyncSession = {
      ...withNewRider,
      ...recomputed,
    };

    const saved = sessionStore.save(updated);
    sessionStore.setRiderToken(saved.code, riderId, riderToken);
    deps.onSessionPlanned?.(saved, snapshot, {
      event: "RIDER_JOINED",
      actorLabel: label,
      changeSummary: saved.lastChangeSummary ?? undefined,
    });

    res.json({
      session: saved,
      riderId,
      riderToken,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // GET /v1/sync/:code
  router.get("/sync/:code", (req, res) => {
    const now = nowMs();
    if (
      !enforceRateLimit(
        res,
        syncLookupIpLimiter,
        getClientIp(req),
        now,
        "Too many sync lookups. Wait a moment and try again.",
      )
    ) {
      return;
    }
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

  // PATCH /v1/sync/:code (Host-only room settings & lock)
  router.patch("/sync/:code", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = requireHost(res, session, req);
    if (!actorId) return;
    if (
      !enforceRateLimit(
        res,
        syncMutationRiderLimiter,
        `${code}:${actorId}`,
        now,
        "Too many room updates. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const parsed = patchSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const body = parsed.data;
    const nextDest =
      body.destination === undefined
        ? session.destination
        : body.destination === null
          ? undefined
          : body.destination.trim().toUpperCase();
    const nextNexus =
      body.nexusHint === undefined
        ? session.nexusHint
        : body.nexusHint === null
          ? undefined
          : body.nexusHint.trim().toUpperCase();
    const nextPadding = body.padding ?? session.padding;
    const nextPriority = body.priority ?? session.priority ?? "meet-asap";
    const nextLocked = body.isLocked ?? session.isLocked;
    const nexusChanged = nextNexus !== session.nexusHint;

    if (
      nexusChanged &&
      session.lastNexusChangeAtMs != null &&
      now - session.lastNexusChangeAtMs < NEXUS_CHANGE_COOLDOWN_MS
    ) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((session.lastNexusChangeAtMs + NEXUS_CHANGE_COOLDOWN_MS - now) / 1000),
      );
      res.status(429).json({
        error: `Meeting station can be changed again in ${retryAfterSec}s.`,
        retryAfterSec,
      });
      return;
    }

    if (
      !validateSyncStations(res, {
        origin: session.riders[0]!.origin,
        destination: nextDest,
        nexusHint: nextNexus,
      })
    ) {
      return;
    }

    const snapshot = snapshotStore.get();
    const clock = resolveClockInput(now);
    const transitChanged =
      nextDest !== session.destination ||
      nextNexus !== session.nexusHint ||
      nextPriority !== (session.priority ?? "meet-asap") ||
      body.padding !== undefined;

    if (transitChanged) {
      const lockedRiders = buildAvailabilityRiders(session, snapshot, new Date(now));
      const leadLocked = lockedRiders[0]!;
      if (
        !guardSyncAvailability(
          res,
          {
            origin: leadLocked.origin,
            destination: nextDest,
            nexusHint: nextNexus,
            serviceDate: clock.serviceDate,
            timeSec: clock.timeSec,
            earliestDepartureSec: leadLocked.earliestDepartureSec,
            lockedTrip: leadLocked.lockedTrip,
            padding: nextPadding,
            existingRiders: lockedRiders.slice(1),
          },
          "Cannot apply that destination/meeting setting right now.",
        )
      ) {
        return;
      }
    }

    const hostLabel = session.riders.find((r) => r.id === actorId)?.label ?? "Host";
    let changeSummary: string;
    if (body.isLocked !== undefined && !transitChanged) {
      changeSummary = nextLocked
        ? `${hostLabel} locked the sync room`
        : `${hostLabel} unlocked the sync room`;
    } else if (nextDest !== session.destination) {
      changeSummary = nextDest
        ? `${hostLabel} changed destination to ${stationLabel(nextDest)}`
        : `${hostLabel} cleared the shared destination`;
    } else if (nextNexus !== session.nexusHint) {
      changeSummary = nextNexus
        ? `${hostLabel} set meeting station to ${stationLabel(nextNexus)}`
        : `${hostLabel} cleared the fixed meeting station`;
    } else if (nextPriority !== (session.priority ?? "meet-asap")) {
      changeSummary = `${hostLabel} switched route mode to ${nextPriority === "fastest" ? "Fastest arrival" : "Meet ASAP"}`;
    } else if (body.padding !== undefined) {
      changeSummary = `${hostLabel} changed buffer to ${nextPadding.minMinutes}–${nextPadding.maxMinutes} min`;
    } else {
      changeSummary = `${hostLabel} updated room settings`;
    }

    const baseUpdated: SyncSession = {
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      destination: nextDest,
      nexusHint: nextNexus,
      priority: nextPriority,
      lastNexusChangeAtMs: nexusChanged ? now : session.lastNexusChangeAtMs,
      padding: nextPadding,
      isLocked: nextLocked,
      pendingRequests: nextDest !== session.destination ? [] : (session.pendingRequests ?? []),
      lastChangeSummary: changeSummary,
    };

    const recomputed = transitChanged ? recomputeSyncFields(baseUpdated, snapshot, clock) : null;
    if (
      recomputed &&
      (session.status === "SYNC_OK" || session.status === "ADJUSTED") &&
      !recomputed.itinerary
    ) {
      res.status(409).json({
        error: "Cannot apply that setting while keeping boarded riders in sync.",
      });
      return;
    }
    const updated: SyncSession = recomputed ? { ...baseUpdated, ...recomputed } : baseUpdated;

    const saved = sessionStore.save(updated);
    const eventKind =
      body.isLocked !== undefined && !transitChanged ? "ROOM_LOCKED" : "SETTINGS_UPDATED";
    deps.onSessionPlanned?.(saved, snapshot, {
      event: eventKind,
      actorLabel: hostLabel,
      changeSummary,
    });

    res.json({
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // DELETE /v1/sync/:code (Host-only end sync for everyone)
  router.delete("/sync/:code", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = requireHost(res, session, req);
    if (!actorId) return;

    const hostLabel = session.riders.find((r) => r.id === actorId)?.label ?? "Host";
    const summary = `${hostLabel} ended this sync`;
    const snapshot = snapshotStore.get();
    const endedSnapshot: SyncSession = {
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      lastChangeSummary: summary,
    };

    deps.onSessionPlanned?.(endedSnapshot, snapshot, {
      event: "ROOM_ENDED",
      actorLabel: hostLabel,
      changeSummary: summary,
    });
    deps.pushService?.removeSyncWatchersForCode(code);
    sessionStore.delete(code);

    res.json({ ok: true, code });
  });

  // POST /v1/sync/:code/host (Host-only manual host transfer)
  router.post("/sync/:code/host", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = requireHost(res, session, req);
    if (!actorId) return;
    if (
      !enforceRateLimit(
        res,
        syncMutationRiderLimiter,
        `${code}:${actorId}`,
        now,
        "Too many room updates. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const parsed = transferHostSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const nextHost = session.riders.find((r) => r.id === parsed.data.nextHostRiderId);
    if (!nextHost) {
      res.status(404).json({ error: `Rider "${parsed.data.nextHostRiderId}" is not in this sync` });
      return;
    }

    const summary = `${nextHost.label} is now the host`;
    const saved = sessionStore.save({
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      hostRiderId: nextHost.id,
      lastChangeSummary: summary,
    });
    const snapshot = snapshotStore.get();
    deps.onSessionPlanned?.(saved, snapshot, {
      event: "HOST_CHANGED",
      actorLabel: nextHost.label,
      changeSummary: summary,
    });

    res.json({
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // PATCH /v1/sync/:code/riders/:riderId (Self-only rider station/name/time edit)
  router.patch("/sync/:code/riders/:riderId", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const targetRiderId = String(req.params.riderId ?? "").trim();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    if (!requireSelf(res, session, targetRiderId, req)) return;
    if (
      !enforceRateLimit(
        res,
        syncMutationRiderLimiter,
        `${code}:${targetRiderId}`,
        now,
        "Too many room updates. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const existingRider = session.riders.find((r) => r.id === targetRiderId);
    if (!existingRider) {
      res.status(404).json({ error: `Rider "${targetRiderId}" not found in sync` });
      return;
    }

    const parsed = patchRiderSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const snapshot = snapshotStore.get();
    const clock = resolveClockInput(now);
    const activeWaitPlan = session.itinerary?.riders.find((rp) => rp.riderId === targetRiderId);
    const activeWaitLeg = activeWaitPlan?.legs[existingRider.activeLegIndex ?? 0];
    const requestedReadyMode = parsed.data.readyMode;

    const nextLabel = parsed.data.label ?? existingRider.label;
    let nextDepSec =
      parsed.data.earliestDepartureSec === undefined
        ? existingRider.earliestDepartureSec
        : parsed.data.earliestDepartureSec === null
          ? undefined
          : parsed.data.earliestDepartureSec;
    let nextSkippedTripId =
      parsed.data.earliestDepartureSec === null ? null : existingRider.skippedTripId;
    let nextSkippedOriginStationId =
      parsed.data.earliestDepartureSec === null ? null : existingRider.skippedOriginStationId;
    let nextSkippedDepartureSec =
      parsed.data.earliestDepartureSec === null ? null : existingRider.skippedDepartureSec;
    let nextLastReadyToggleAtMs = existingRider.lastReadyToggleAtMs;
    let nextOrigin =
      parsed.data.origin?.trim().toUpperCase() ??
      ((existingRider.activeLegIndex ?? 0) > 0 &&
      nextDepSec !== existingRider.earliestDepartureSec &&
      activeWaitLeg
        ? activeWaitLeg.originStationId
        : existingRider.origin);

    if (requestedReadyMode !== undefined) {
      const p = existingRider.progress ?? "WAITING";
      if (p !== "WAITING" && p !== "BOARDING_PROMPT") {
        res.status(409).json({
          error: "Train readiness can only be switched before boarding.",
        });
        return;
      }

      if (requestedReadyMode === "CATCH_NEXT") {
        if (existingRider.skippedTripId) {
          res.json({
            session,
            snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
          });
          return;
        }
        if (!activeWaitLeg) {
          res.status(409).json({ error: "No active train to skip right now." });
          return;
        }
        if (
          p === "BOARDING_PROMPT" ||
          activeWaitLeg.departureSec - clock.timeSec <= BOARDING_LEAD_SEC
        ) {
          res.status(409).json({
            error: "Train departs within 10 minutes — tap Boarded or Missed.",
          });
          return;
        }
      } else if (!existingRider.skippedTripId && existingRider.earliestDepartureSec === undefined) {
        res.json({
          session,
          snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
        });
        return;
      }

      if (
        existingRider.lastReadyToggleAtMs != null &&
        now - existingRider.lastReadyToggleAtMs < READY_TOGGLE_COOLDOWN_MS
      ) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((READY_TOGGLE_COOLDOWN_MS - (now - existingRider.lastReadyToggleAtMs)) / 1000),
        );
        res.setHeader("Retry-After", String(retryAfterSec));
        res.status(429).json({
          error: `Wait ${retryAfterSec}s before switching again.`,
          retryAfterSec,
        });
        return;
      }

      if (requestedReadyMode === "CATCH_NEXT" && activeWaitLeg) {
        nextDepSec = activeWaitLeg.departureSec + 1;
        nextSkippedTripId = activeWaitLeg.tripId;
        nextSkippedOriginStationId = activeWaitLeg.originStationId;
        nextSkippedDepartureSec = activeWaitLeg.departureSec;
        nextLastReadyToggleAtMs = now;
        if ((existingRider.activeLegIndex ?? 0) > 0 && !parsed.data.origin) {
          nextOrigin = activeWaitLeg.originStationId;
        }
      } else {
        nextDepSec = undefined;
        nextSkippedTripId = null;
        nextSkippedOriginStationId = null;
        nextSkippedDepartureSec = null;
        nextLastReadyToggleAtMs = now;
        if ((existingRider.activeLegIndex ?? 0) > 0 && activeWaitLeg && !parsed.data.origin) {
          nextOrigin = activeWaitLeg.originStationId;
        }
      }
    }

    if (!validateSyncStations(res, { origin: nextOrigin })) {
      return;
    }

    const transitChanged =
      nextOrigin !== existingRider.origin ||
      nextDepSec !== existingRider.earliestDepartureSec ||
      requestedReadyMode !== undefined;

    if (transitChanged) {
      const otherLocked = buildLockedTripsForRiders(
        staticData,
        snapshot.overlay,
        withLockOrigins(
          session.riders.filter((r) => r.id !== targetRiderId),
          session.itinerary,
          session.destination,
        ),
        new Date(now),
      );
      if (
        !guardSyncAvailability(
          res,
          {
            origin: nextOrigin,
            destination: session.destination,
            nexusHint: session.nexusHint,
            serviceDate: clock.serviceDate,
            timeSec: clock.timeSec,
            earliestDepartureSec: nextDepSec,
            padding: session.padding,
            existingRiders: otherLocked,
          },
          "No service available for your updated station or departure time.",
        )
      ) {
        return;
      }
    }

    const explicitOriginChange = Boolean(parsed.data.origin) && nextOrigin !== existingRider.origin;
    const carChanged = parsed.data.carPosition !== undefined;
    if (carChanged && parsed.data.carPosition !== null) {
      const canSetCar =
        !explicitOriginChange &&
        Boolean(existingRider.boardedTripId) &&
        (existingRider.progress === "BOARDED" || existingRider.progress === "ARRIVAL_PROMPT");
      if (!canSetCar) {
        res.status(409).json({ error: "Board your train before picking a train car." });
        return;
      }
    }
    const nextCar = explicitOriginChange
      ? null
      : parsed.data.carPosition !== undefined
        ? parsed.data.carPosition
        : existingRider.carPosition;

    const summary = explicitOriginChange
      ? `${nextLabel} changed starting station to ${stationLabel(nextOrigin)}`
      : requestedReadyMode === "CATCH_NEXT"
        ? `${nextLabel} is catching the next train`
        : requestedReadyMode === "ON_TIME"
          ? `${nextLabel} is back on time`
          : nextDepSec !== existingRider.earliestDepartureSec
            ? `${nextLabel} updated departure readiness`
            : !transitChanged && nextLabel === existingRider.label && carChanged
              ? nextCar
                ? `${nextLabel} is in ${formatCarPosition(nextCar)}`
                : `${nextLabel} cleared train car`
              : nextLabel !== existingRider.label
                ? `${nextLabel} updated their name`
                : `${nextLabel} is ready now`;

    const updatedRiders = session.riders.map((r) =>
      r.id === targetRiderId
        ? {
            ...r,
            origin: nextOrigin,
            label: nextLabel,
            earliestDepartureSec: nextDepSec,
            skippedTripId: explicitOriginChange ? null : nextSkippedTripId,
            skippedOriginStationId: explicitOriginChange ? null : nextSkippedOriginStationId,
            skippedDepartureSec: explicitOriginChange ? null : nextSkippedDepartureSec,
            lastReadyToggleAtMs: nextLastReadyToggleAtMs,
            ...(carChanged || explicitOriginChange ? { carPosition: nextCar } : {}),
            ...(explicitOriginChange
              ? {
                  activeLegIndex: 0,
                  progress: "WAITING" as const,
                  boardedTripId: null,
                  carPosition: null,
                  progressUpdatedAtMs: now,
                  assumedMissedAtMs: null,
                  assumedMissedTripId: null,
                  undoDeadlineMs: null,
                  quietArrivalSuppressedUntilMs: null,
                  missedStopRecovery: null,
                  liveTrainStatus: null,
                  lastNudgedAtMs: null,
                }
              : {}),
          }
        : r,
    );

    const baseUpdated: SyncSession = {
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      riders: updatedRiders,
      lastChangeSummary: summary,
    };

    const recomputed = transitChanged ? recomputeSyncFields(baseUpdated, snapshot, clock) : null;
    if (
      requestedReadyMode === "CATCH_NEXT" &&
      session.riders.length >= 2 &&
      !recomputed?.itinerary
    ) {
      res.status(409).json({ error: "No later train connects with the group right now." });
      return;
    }
    const updated: SyncSession = recomputed ? { ...baseUpdated, ...recomputed } : baseUpdated;

    const saved = sessionStore.save(updated);
    const carOnlyUpdate = !transitChanged && nextLabel === existingRider.label && carChanged;
    deps.onSessionPlanned?.(saved, snapshot, {
      event: carOnlyUpdate ? "RIDER_PROGRESS" : "SETTINGS_UPDATED",
      actorLabel: nextLabel,
      changeSummary: summary,
    });

    res.json({
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // DELETE /v1/sync/:code/riders/:riderId (Self leave or Host kick)
  router.delete("/sync/:code/riders/:riderId", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const targetRiderId = String(req.params.riderId ?? "").trim();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = requireSelfOrHost(res, session, targetRiderId, req);
    if (!actorId) return;

    const targetRider = session.riders.find((r) => r.id === targetRiderId);
    if (!targetRider) {
      res.status(404).json({ error: `Rider "${targetRiderId}" not found in sync` });
      return;
    }

    const isKick = actorId === session.hostRiderId && actorId !== targetRiderId;
    const actorLabel = session.riders.find((r) => r.id === actorId)?.label ?? "Host";
    const remaining = session.riders.filter((r) => r.id !== targetRiderId);
    const snapshot = snapshotStore.get();
    const clock = resolveClockInput(now);

    sessionStore.deleteRiderToken(code, targetRiderId);

    if (remaining.length === 0) {
      const summary = `${targetRider.label} left — sync closed`;
      deps.onSessionPlanned?.(
        {
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          riders: [],
          lastChangeSummary: summary,
        },
        snapshot,
        {
          event: "ROOM_ENDED",
          actorLabel: targetRider.label,
          changeSummary: summary,
        },
      );
      deps.pushService?.removeSyncWatchersForCode(code);
      sessionStore.delete(code);
      res.json({ ok: true, deletedRoom: true, session: null });
      return;
    }

    const hostChanged = targetRiderId === session.hostRiderId;
    const nextHostRiderId = hostChanged ? remaining[0]!.id : session.hostRiderId;
    const nextHostLabel = remaining.find((r) => r.id === nextHostRiderId)?.label ?? "Rider";
    const summary = isKick
      ? `${targetRider.label} was removed by ${actorLabel}`
      : hostChanged
        ? `${targetRider.label} left · ${nextHostLabel} is now the host`
        : `${targetRider.label} left the sync`;

    const baseUpdated: SyncSession = {
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      hostRiderId: nextHostRiderId,
      riders: remaining,
      pendingRequests: (session.pendingRequests ?? []).filter((r) => r.riderId !== targetRiderId),
      lastChangeSummary: summary,
    };

    const updated: SyncSession = {
      ...baseUpdated,
      ...recomputeSyncFields(baseUpdated, snapshot, clock),
    };

    const saved = sessionStore.save(updated);
    deps.onSessionPlanned?.(saved, snapshot, {
      event: isKick ? "RIDER_KICKED" : "RIDER_LEFT",
      ...(isKick ? { kickedRiderId: targetRiderId, kickedByLabel: actorLabel } : {}),
      actorLabel,
      changeSummary: summary,
    });
    deps.pushService?.removeSyncWatchersForRider(code, targetRiderId);

    res.json({
      ok: true,
      deletedRoom: false,
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // POST /v1/sync/:code/requests (Non-host rider suggests destination change)
  router.post("/sync/:code/requests", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = authenticateRider(res, code, req);
    if (!actorId) return;
    if (actorId === session.hostRiderId) {
      res.status(400).json({ error: "Host can update the destination directly" });
      return;
    }
    if (
      !enforceRateLimit(
        res,
        syncRequestRiderLimiter,
        `${code}:${actorId}`,
        now,
        "Too many destination suggestions. Wait a moment before suggesting again.",
      )
    ) {
      return;
    }
    if (
      !enforceRateLimit(
        res,
        syncMutationRiderLimiter,
        `${code}:${actorId}`,
        now,
        "Too many room updates. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const parsed = createRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const rider = session.riders.find((r) => r.id === actorId);
    if (!rider) {
      res.status(404).json({ error: "Rider not found in sync" });
      return;
    }

    const nextDest =
      parsed.data.destination === null ? undefined : parsed.data.destination.trim().toUpperCase();
    if (nextDest && !validateSyncStations(res, { origin: rider.origin, destination: nextDest })) {
      return;
    }

    const snapshot = snapshotStore.get();
    const clock = resolveClockInput(now);
    const lockedRiders = buildAvailabilityRiders(session, snapshot, new Date(now));
    const leadLocked = lockedRiders[0]!;
    if (
      !guardSyncAvailability(
        res,
        {
          origin: leadLocked.origin,
          destination: nextDest,
          nexusHint: session.nexusHint,
          serviceDate: clock.serviceDate,
          timeSec: clock.timeSec,
          earliestDepartureSec: leadLocked.earliestDepartureSec,
          lockedTrip: leadLocked.lockedTrip,
          padding: session.padding,
          existingRiders: lockedRiders.slice(1),
        },
        "Suggested destination has no active route right now.",
      )
    ) {
      return;
    }

    const dryRun =
      session.riders.length >= 2
        ? planSync(staticData, snapshot.overlay, {
            riders: lockedRiders,
            destination: nextDest,
            nexusHint: session.nexusHint,
            priority: session.priority,
            serviceDate: clock.serviceDate,
            timeSec: clock.timeSec,
            padding: session.padding,
          })
        : null;
    const { compatible, impactSummary } = describeImpactPreview(session.itinerary, dryRun);

    const requestObj: SyncDestinationRequest = {
      id: `req-${randomUUID().slice(0, 8)}`,
      riderId: rider.id,
      riderLabel: rider.label,
      destination: nextDest ?? null,
      createdAtMs: now,
      impactSummary,
      compatible,
    };

    const destLabel = nextDest ? stationLabel(nextDest) : "no fixed destination";
    const summary = `${rider.label} suggested changing destination to ${destLabel} · ${impactSummary}`;
    const remainingReqs = (session.pendingRequests ?? []).filter((r) => r.riderId !== rider.id);

    const saved = sessionStore.save({
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      pendingRequests: [...remainingReqs, requestObj],
      lastChangeSummary: summary,
    });

    deps.onSessionPlanned?.(saved, snapshot, {
      event: "CHANGE_REQUESTED",
      actorLabel: rider.label,
      changeSummary: summary,
    });

    res.status(201).json({
      request: requestObj,
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // POST /v1/sync/:code/requests/:requestId/resolve (Host approve/decline)
  router.post("/sync/:code/requests/:requestId/resolve", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const requestId = String(req.params.requestId ?? "").trim();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = requireHost(res, session, req);
    if (!actorId) return;
    if (
      !enforceRateLimit(
        res,
        syncMutationRiderLimiter,
        `${code}:${actorId}`,
        now,
        "Too many room updates. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const parsed = resolveRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const target = (session.pendingRequests ?? []).find((r) => r.id === requestId);
    if (!target) {
      res.status(404).json({ error: `Change request "${requestId}" not found` });
      return;
    }

    const hostLabel = session.riders.find((r) => r.id === actorId)?.label ?? "Host";
    const snapshot = snapshotStore.get();
    const clock = resolveClockInput(now);
    const remainingReqs = (session.pendingRequests ?? []).filter((r) => r.id !== requestId);

    let updated: SyncSession;
    let summary: string;
    if (parsed.data.decision === "APPROVE") {
      const nextDest = target.destination ?? undefined;
      summary = nextDest
        ? `${hostLabel} approved ${target.riderLabel}'s change to ${stationLabel(nextDest)}`
        : `${hostLabel} approved clearing destination`;
      const baseUpdated: SyncSession = {
        ...session,
        updatedAtMs: now,
        revision: (session.revision ?? 1) + 1,
        destination: nextDest,
        pendingRequests: [],
        lastChangeSummary: summary,
      };
      const recomputed = recomputeSyncFields(baseUpdated, snapshot, clock);
      if (
        (session.status === "SYNC_OK" || session.status === "ADJUSTED") &&
        !recomputed.itinerary
      ) {
        res.status(409).json({
          error: "That destination change no longer connects with riders already on board.",
        });
        return;
      }
      updated = {
        ...baseUpdated,
        ...recomputed,
      };
    } else {
      summary = `${hostLabel} declined ${target.riderLabel}'s destination request`;
      updated = {
        ...session,
        updatedAtMs: now,
        revision: (session.revision ?? 1) + 1,
        pendingRequests: remainingReqs,
        lastChangeSummary: summary,
      };
    }

    const saved = sessionStore.save(updated);
    deps.onSessionPlanned?.(saved, snapshot, {
      event: "CHANGE_REQUEST_RESOLVED",
      actorLabel: hostLabel,
      changeSummary: summary,
    });

    res.json({
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // DELETE /v1/sync/:code/requests/:requestId (Self-only cancel own pending request)
  router.delete("/sync/:code/requests/:requestId", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const requestId = String(req.params.requestId ?? "").trim();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = authenticateRider(res, code, req);
    if (!actorId) return;

    const target = (session.pendingRequests ?? []).find((r) => r.id === requestId);
    if (!target) {
      res.status(404).json({ error: `Change request "${requestId}" not found` });
      return;
    }
    if (actorId !== target.riderId) {
      res.status(403).json({ error: "You can only cancel your own destination suggestion" });
      return;
    }
    if (
      !enforceRateLimit(
        res,
        syncMutationRiderLimiter,
        `${code}:${actorId}`,
        now,
        "Too many room updates. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const summary = `${target.riderLabel} canceled their destination suggestion`;
    const saved = sessionStore.save({
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      pendingRequests: (session.pendingRequests ?? []).filter((r) => r.id !== requestId),
      lastChangeSummary: summary,
    });
    const snapshot = snapshotStore.get();
    deps.onSessionPlanned?.(saved, snapshot, {
      event: "CHANGE_REQUEST_RESOLVED",
      actorLabel: target.riderLabel,
      changeSummary: summary,
    });

    res.json({
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // POST /v1/sync/:code/riders/:riderId/progress (Self-only rider check-in / miss / recovery)
  const progressBodySchema = z.object({
    action: z.enum([
      "BOARDED",
      "MISSED",
      "UNDO_BOARDED",
      "MADE_IT",
      "SWITCH_TO_STANDBY",
      "ARRIVED",
      "MISSED_STOP",
      "UNDO_TRANSFER",
    ]),
    tripId: z.string().min(1).optional(),
    carPosition: z.union([carPositionSchema, z.null()]).optional(),
  });

  router.post("/sync/:code/riders/:riderId/progress", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const targetRiderId = String(req.params.riderId ?? "").trim();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = requireSelf(res, session, targetRiderId, req);
    if (!actorId) return;
    if (
      !enforceRateLimit(
        res,
        syncMutationRiderLimiter,
        `${code}:${actorId}`,
        now,
        "Too many room updates. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const parsed = progressBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid progress payload", details: parsed.error.issues });
      return;
    }

    const rider = session.riders.find((r) => r.id === targetRiderId);
    if (!rider) {
      res.status(404).json({ error: `Rider "${targetRiderId}" not found in sync` });
      return;
    }

    const snapshot = snapshotStore.get();
    const clock = resolveClockInput(now);
    const evalDate = new Date(now);
    const feedsFresh = !buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs).stale;
    const hasLiveEtd = Object.keys(snapshot.etdByStation).length > 0;
    const resolveDepartedLegTripId = (
      tripId: string,
      leg: TripLeg | undefined,
      originStationId: typeof rider.origin,
    ): string | null => {
      const tripLineId =
        leg?.lineId ?? index.routeById.get(index.tripById.get(tripId)?.routeId ?? "")?.lineId ?? "";
      const targetLeg =
        leg && leg.tripId === tripId
          ? leg
          : {
              tripId,
              lineId: tripLineId,
              originStationId,
              originPlatformCode: leg?.originPlatformCode ?? "",
              originStopIndex: 0,
              departureSec: leg?.departureSec ?? clock.timeSec,
            };
      return hasLegStartedDeparting(
        staticData,
        snapshot.overlay,
        snapshot.etdByStation[originStationId],
        targetLeg,
        { nowMs: now, clock, hasLiveEtd, feedsFresh },
      )
        ? tripId
        : null;
    };
    const activeItinerary =
      session.status === "BROKEN" && session.brokenReplacementItinerary
        ? session.brokenReplacementItinerary
        : session.itinerary;
    const riderPlan = activeItinerary?.riders.find((rp) => rp.riderId === rider.id);
    const legIdx = rider.activeLegIndex ?? 0;
    const riderLeg = riderPlan?.legs[legIdx];

    const computeMinNextDepSec = (missedTripId: string | null): number => {
      const missedTripObj = missedTripId ? index.tripById.get(missedTripId) : undefined;
      const waitStationId = riderLeg?.originStationId ?? rider.origin;
      const missedOriginDepRaw = missedTripObj?.stopTimes.find(
        ([pi]) => index.platformByIndex[pi]?.stationId === waitStationId,
      )?.[2];
      const missedOriginDepSec =
        missedOriginDepRaw !== undefined && missedTripId
          ? missedOriginDepRaw + (snapshot.overlay.trips[missedTripId]?.delaySec ?? 0)
          : undefined;
      return riderLeg
        ? Math.max(
            rider.earliestDepartureSec ?? 0,
            riderLeg.departureSec + 1,
            (missedOriginDepSec ?? 0) + 1,
          )
        : Math.max(rider.earliestDepartureSec ?? clock.timeSec, clock.timeSec) + 60;
    };

    const buildMissReplan = (missedTripId: string | null, minNextDepSec: number): SyncSession => {
      const nextOrigin = legIdx > 0 && riderLeg ? riderLeg.originStationId : rider.origin;
      const bumpedRiders = session.riders.map((r) =>
        r.id === rider.id
          ? {
              ...r,
              origin: nextOrigin,
              earliestDepartureSec: minNextDepSec,
              skippedTripId: null,
              skippedOriginStationId: null,
              skippedDepartureSec: null,
              activeLegIndex: 0,
              progress: "WAITING" as const,
              boardedTripId: null,
              departedLegTripId: null,
              previousBoardedTripId: null,
              carPosition: null,
              progressUpdatedAtMs: now,
              assumedMissedAtMs: null,
              assumedMissedTripId: missedTripId,
              undoDeadlineMs: now + UNDO_WINDOW_MS,
              missedStopRecovery: null,
              liveTrainStatus: null,
            }
          : r,
      );
      const base: SyncSession = {
        ...session,
        updatedAtMs: now,
        revision: (session.revision ?? 1) + 1,
        riders: bumpedRiders,
      };
      const fields = recomputeSyncFields(base, snapshot, clock, {
        clockMs: now,
        keepUndoRiderId: rider.id,
      });
      if (!fields.itinerary) {
        return {
          ...base,
          ...fields,
          status: "NO_SERVICE_REMAINING",
          lastChangeSummary: `${rider.label} missed the last train for today`,
        };
      }
      return {
        ...base,
        ...fields,
        lastChangeSummary: `${rider.label} missed their train — updated sync plan`,
      };
    };

    let updated: SyncSession;
    let broadcastKind: "RIDER_PROGRESS" | "NO_SERVICE_REMAINING" | "COMPLETED" = "RIDER_PROGRESS";
    let changeSummary = "";

    switch (parsed.data.action) {
      case "BOARDED": {
        if (rider.progress === "ARRIVED" || rider.progress === "LIKELY_ARRIVED") {
          res.status(409).json({ error: "Rider has already arrived." });
          return;
        }
        const tripId = parsed.data.tripId ?? riderLeg?.tripId ?? rider.boardedTripId ?? null;
        if (!tripId) {
          res.status(400).json({ error: "No active train leg to board." });
          return;
        }
        if (!index.tripById.has(tripId)) {
          res.status(400).json({ error: `Unknown trip "${tripId}".` });
          return;
        }
        if (riderLeg && parsed.data.tripId && parsed.data.tripId !== riderLeg.tripId) {
          res.status(409).json({ error: "That train is no longer your active planned leg." });
          return;
        }
        if (
          (rider.progress === "BOARDED" || rider.progress === "ARRIVAL_PROMPT") &&
          rider.boardedTripId === tripId
        ) {
          res.json({
            session,
            snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
          });
          return;
        }
        const departedLegTripId = resolveDepartedLegTripId(
          tripId,
          riderLeg,
          riderLeg?.originStationId ?? rider.origin,
        );
        changeSummary =
          legIdx > 0
            ? `${rider.label} boarded their transfer train`
            : `${rider.label} boarded their train`;
        updated = {
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          riders: session.riders.map((r) =>
            r.id === rider.id
              ? {
                  ...r,
                  progress: "BOARDED",
                  boardedTripId: tripId,
                  departedLegTripId,
                  previousBoardedTripId: null,
                  skippedTripId: null,
                  skippedOriginStationId: null,
                  skippedDepartureSec: null,
                  ...(parsed.data.carPosition !== undefined
                    ? { carPosition: parsed.data.carPosition }
                    : {}),
                  progressUpdatedAtMs: now,
                  assumedMissedAtMs: null,
                  assumedMissedTripId: null,
                  undoDeadlineMs: null,
                  quietArrivalSuppressedUntilMs: null,
                  missedStopRecovery: null,
                  liveTrainStatus: resolveLiveTrainStatusWithLength(
                    snapshot,
                    riderLeg?.originStationId ?? rider.origin,
                    tripId,
                    evalDate,
                    r.liveTrainStatus?.trainLength,
                    riderLeg?.originPlatformCode,
                  ),
                }
              : r,
          ),
          lastChangeSummary: changeSummary,
        };
        break;
      }

      case "UNDO_BOARDED": {
        if (rider.progress !== "BOARDED" && rider.progress !== "ARRIVAL_PROMPT") {
          res.status(409).json({ error: "Rider is not marked as boarded." });
          return;
        }
        changeSummary = `${rider.label} marked not on train yet`;
        updated = {
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          riders: session.riders.map((r) =>
            r.id === rider.id
              ? {
                  ...r,
                  progress: "WAITING",
                  boardedTripId: null,
                  departedLegTripId: null,
                  previousBoardedTripId: null,
                  carPosition: null,
                  progressUpdatedAtMs: now,
                  liveTrainStatus: null,
                }
              : r,
          ),
          lastChangeSummary: changeSummary,
        };
        break;
      }

      case "MISSED": {
        if (rider.progress === "BOARDED" && rider.boardedTripId) {
          res.status(409).json({ error: "Tap 'Not on this train?' first before marking missed." });
          return;
        }
        const missedTripId = riderLeg?.tripId ?? rider.assumedMissedTripId ?? null;
        updated = buildMissReplan(missedTripId, computeMinNextDepSec(missedTripId));
        changeSummary = updated.lastChangeSummary ?? `${rider.label} missed their train`;
        if (updated.status === "NO_SERVICE_REMAINING") {
          broadcastKind = "NO_SERVICE_REMAINING";
        }
        break;
      }

      case "SWITCH_TO_STANDBY": {
        if (rider.progress !== "ASSUMED_MISSED") {
          res.status(409).json({ error: "Rider is not awaiting missed-train confirmation." });
          return;
        }
        const missedTripId = rider.assumedMissedTripId ?? riderLeg?.tripId ?? null;
        updated = buildMissReplan(missedTripId, computeMinNextDepSec(missedTripId));
        changeSummary = updated.lastChangeSummary ?? `${rider.label} switched to the next train`;
        if (updated.status === "NO_SERVICE_REMAINING") {
          broadcastKind = "NO_SERVICE_REMAINING";
        }
        break;
      }

      case "MADE_IT": {
        if (rider.progress === "ASSUMED_MISSED") {
          const tripId = rider.assumedMissedTripId ?? riderLeg?.tripId ?? null;
          if (!tripId) {
            res.status(409).json({ error: "Original train is no longer available." });
            return;
          }
          const departedLegTripId = resolveDepartedLegTripId(
            tripId,
            riderLeg,
            riderLeg?.originStationId ?? rider.origin,
          );
          changeSummary = `${rider.label} made it onto their train`;
          updated = {
            ...session,
            updatedAtMs: now,
            revision: (session.revision ?? 1) + 1,
            standbyItinerary: null,
            riders: session.riders.map((r) =>
              r.id === rider.id
                ? {
                    ...r,
                    progress: "BOARDED",
                    boardedTripId: tripId,
                    departedLegTripId,
                    previousBoardedTripId: null,
                    skippedTripId: null,
                    skippedOriginStationId: null,
                    skippedDepartureSec: null,
                    progressUpdatedAtMs: now,
                    assumedMissedAtMs: null,
                    assumedMissedTripId: null,
                    undoDeadlineMs: null,
                    missedStopRecovery: null,
                    liveTrainStatus: resolveLiveTrainStatusWithLength(
                      snapshot,
                      riderLeg?.originStationId ?? rider.origin,
                      tripId,
                      evalDate,
                      r.liveTrainStatus?.trainLength,
                      riderLeg?.originPlatformCode,
                    ),
                  }
                : r,
            ),
            lastChangeSummary: changeSummary,
          };
          break;
        }

        if (
          !rider.assumedMissedTripId ||
          rider.undoDeadlineMs == null ||
          now > rider.undoDeadlineMs
        ) {
          res
            .status(409)
            .json({ error: "Undo window to switch back to the original train has expired." });
          return;
        }

        const originalTripId = rider.assumedMissedTripId;
        const departedOriginalTripId = resolveDepartedLegTripId(
          originalTripId,
          undefined,
          rider.origin,
        );
        const restoredRiders = session.riders.map((r) =>
          r.id === rider.id
            ? {
                ...r,
                activeLegIndex: 0,
                earliestDepartureSec: undefined,
                skippedTripId: null,
                skippedOriginStationId: null,
                skippedDepartureSec: null,
                progress: "BOARDED" as const,
                boardedTripId: originalTripId,
                departedLegTripId: departedOriginalTripId,
                previousBoardedTripId: null,
                progressUpdatedAtMs: now,
                assumedMissedAtMs: null,
                assumedMissedTripId: null,
                undoDeadlineMs: null,
                missedStopRecovery: null,
                liveTrainStatus: resolveLiveTrainStatusWithLength(
                  snapshot,
                  rider.origin,
                  originalTripId,
                  evalDate,
                  r.liveTrainStatus?.trainLength,
                ),
              }
            : r,
        );
        const baseRestored: SyncSession = {
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          riders: restoredRiders,
        };
        const fields = recomputeSyncFields(baseRestored, snapshot, clock, { clockMs: now });
        if (!fields.itinerary) {
          res.status(409).json({ error: "Original train can no longer connect with the group." });
          return;
        }
        changeSummary = `${rider.label} made the original train — restored group plan`;
        updated = {
          ...baseRestored,
          ...fields,
          lastChangeSummary: changeSummary,
        };
        break;
      }

      case "MISSED_STOP": {
        const isInRide = rider.progress === "BOARDED" || rider.progress === "ARRIVAL_PROMPT";
        const canPostTransferMiss =
          legIdx > 0 &&
          (rider.progress === "WAITING" || rider.progress === "BOARDING_PROMPT") &&
          Boolean(rider.previousBoardedTripId) &&
          rider.undoDeadlineMs != null &&
          now <= rider.undoDeadlineMs;
        if (!isInRide && !canPostTransferMiss) {
          res.status(409).json({ error: "Missed stop is only available while riding a train." });
          return;
        }
        const effectiveLegIdx = canPostTransferMiss ? legIdx - 1 : legIdx;
        const effectiveLeg = riderPlan?.legs[effectiveLegIdx];
        const tripIdForMiss = canPostTransferMiss
          ? (rider.previousBoardedTripId ?? effectiveLeg?.tripId ?? null)
          : (rider.boardedTripId ?? null);
        const totalLegs = riderPlan?.legs.length ?? 1;
        const targetStationId =
          (effectiveLeg && effectiveLegIdx < totalLegs - 1
            ? effectiveLeg.destinationStationId
            : session.destination) ??
          effectiveLeg?.destinationStationId ??
          session.itinerary?.meetStationId ??
          rider.origin;
        const recovery = tripIdForMiss
          ? deriveMissedStopRecovery(
              staticData,
              snapshot.overlay,
              tripIdForMiss,
              targetStationId,
              evalDate,
            )
          : null;
        changeSummary = `${rider.label} missed their stop — guiding back to ${stationLabel(targetStationId)}`;
        updated = {
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          riders: session.riders.map((r) =>
            r.id === rider.id
              ? {
                  ...r,
                  activeLegIndex: effectiveLegIdx,
                  progress: "MISSED_STOP",
                  boardedTripId: tripIdForMiss,
                  departedLegTripId: tripIdForMiss,
                  previousBoardedTripId: null,
                  ...(canPostTransferMiss ? { undoDeadlineMs: null } : {}),
                  progressUpdatedAtMs: now,
                  missedStopRecovery: recovery,
                  liveTrainStatus: tripIdForMiss
                    ? resolveLiveTrainStatusWithLength(
                        snapshot,
                        effectiveLeg?.originStationId ?? rider.origin,
                        tripIdForMiss,
                        evalDate,
                        r.liveTrainStatus?.trainLength,
                        effectiveLeg?.originPlatformCode,
                      )
                    : null,
                }
              : r,
          ),
          lastChangeSummary: changeSummary,
        };
        break;
      }

      case "UNDO_TRANSFER": {
        if (
          rider.progress !== "MISSED_STOP" &&
          rider.progress !== "LIKELY_ARRIVED" &&
          rider.progress !== "ARRIVED"
        ) {
          res.status(409).json({ error: "No completed or missed-stop step to undo." });
          return;
        }
        const restoredProgress = rider.progress === "LIKELY_ARRIVED" ? "ARRIVAL_PROMPT" : "BOARDED";
        changeSummary = `${rider.label} returned to their ride step`;
        updated = {
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          status: session.status === "COMPLETED" && session.itinerary ? "SYNC_OK" : session.status,
          riders: session.riders.map((r) =>
            r.id === rider.id
              ? {
                  ...r,
                  progress: restoredProgress,
                  departedLegTripId: r.departedLegTripId ?? r.boardedTripId ?? null,
                  previousBoardedTripId: null,
                  progressUpdatedAtMs: now,
                  quietArrivalSuppressedUntilMs: now + QUIET_ARRIVAL_AFTER_SEC * 1000,
                  missedStopRecovery: null,
                }
              : r,
          ),
          lastChangeSummary: changeSummary,
        };
        break;
      }

      case "ARRIVED": {
        const isStationaryAtDest = (riderPlan?.legs.length ?? 0) === 0;
        if (
          rider.progress !== "BOARDED" &&
          rider.progress !== "ARRIVAL_PROMPT" &&
          !(isStationaryAtDest && (!rider.progress || rider.progress === "WAITING"))
        ) {
          res.status(409).json({ error: "Board your train before marking arrived." });
          return;
        }
        const totalLegs = riderPlan?.legs.length ?? 1;
        const hasNextLeg = riderPlan && legIdx < totalLegs - 1;
        const updatedRiders = session.riders.map((r) => {
          if (r.id !== rider.id) return r;
          if (hasNextLeg) {
            return {
              ...r,
              activeLegIndex: legIdx + 1,
              progress: "WAITING" as const,
              boardedTripId: null,
              departedLegTripId: null,
              previousBoardedTripId: r.boardedTripId ?? riderLeg?.tripId ?? null,
              undoDeadlineMs: now + UNDO_WINDOW_MS,
              carPosition: null,
              progressUpdatedAtMs: now,
              quietArrivalSuppressedUntilMs: null,
              missedStopRecovery: null,
              liveTrainStatus: null,
            };
          }
          return {
            ...r,
            progress: "ARRIVED" as const,
            previousBoardedTripId: null,
            progressUpdatedAtMs: now,
            quietArrivalSuppressedUntilMs: null,
            missedStopRecovery: null,
            liveTrainStatus: null,
          };
        });
        const allDone =
          !hasNextLeg &&
          updatedRiders.length > 0 &&
          updatedRiders.every((r) => r.progress === "ARRIVED" || r.progress === "LIKELY_ARRIVED");
        const finalDestId =
          session.destination ??
          riderLeg?.destinationStationId ??
          session.itinerary?.meetStationId ??
          rider.origin;
        changeSummary = allDone
          ? `All riders arrived at ${stationLabel(finalDestId)}`
          : hasNextLeg
            ? `${rider.label} reached ${stationLabel(riderLeg?.destinationStationId ?? session.itinerary?.meetStationId ?? finalDestId)}`
            : `${rider.label} arrived at ${stationLabel(finalDestId)}`;
        broadcastKind = allDone ? "COMPLETED" : "RIDER_PROGRESS";
        updated = {
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          status: allDone ? "COMPLETED" : session.status,
          riders: updatedRiders,
          lastChangeSummary: changeSummary,
        };
        break;
      }
    }

    const saved = sessionStore.save(updated);
    const shouldPushStatus =
      broadcastKind === "NO_SERVICE_REMAINING" ||
      broadcastKind === "COMPLETED" ||
      parsed.data.action === "MISSED" ||
      parsed.data.action === "SWITCH_TO_STANDBY" ||
      parsed.data.action === "MISSED_STOP" ||
      (parsed.data.action === "MADE_IT" && rider.progress !== "ASSUMED_MISSED");
    deps.onSessionPlanned?.(saved, snapshot, {
      event: broadcastKind,
      actorLabel: rider.label,
      changeSummary,
      ...(shouldPushStatus ? { pushSubKind: "STATUS" as const } : {}),
    });

    res.json({
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // POST /v1/sync/:code/riders/:targetRiderId/nudge (Host-only nudge for BOARDING_PROMPT / ASSUMED_MISSED)
  router.post("/sync/:code/riders/:targetRiderId/nudge", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const targetRiderId = String(req.params.targetRiderId ?? "").trim();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const hostId = requireHost(res, session, req);
    if (!hostId) return;

    if (targetRiderId === hostId) {
      res.status(400).json({ error: "Host cannot nudge themselves." });
      return;
    }
    const target = session.riders.find((r) => r.id === targetRiderId);
    if (!target) {
      res.status(404).json({ error: `Rider "${targetRiderId}" not found in sync` });
      return;
    }
    if (target.progress !== "BOARDING_PROMPT" && target.progress !== "ASSUMED_MISSED") {
      res.status(409).json({
        error: "You can only nudge a rider when their train is boarding or they missed a check-in.",
      });
      return;
    }
    if (target.lastNudgedAtMs != null && now - target.lastNudgedAtMs < 120_000) {
      const retryAfterSec = Math.ceil((120_000 - (now - target.lastNudgedAtMs)) / 1000);
      res.status(429).json({
        error: "Wait a couple of minutes before nudging this rider again.",
        retryAfterSec,
      });
      return;
    }

    const hostLabel = session.riders.find((r) => r.id === hostId)?.label ?? "Host";
    const summary = `${hostLabel} nudged ${target.label}`;
    const saved = sessionStore.save({
      ...session,
      updatedAtMs: now,
      revision: (session.revision ?? 1) + 1,
      riders: session.riders.map((r) =>
        r.id === targetRiderId ? { ...r, lastNudgedAtMs: now } : r,
      ),
      lastChangeSummary: summary,
    });
    const snapshot = snapshotStore.get();
    deps.onSessionPlanned?.(saved, snapshot, {
      event: "RIDER_PROGRESS",
      actorLabel: hostLabel,
      nudgedRiderId: targetRiderId,
      nudgedByLabel: hostLabel,
      pushSubKind: "NUDGE",
      changeSummary: summary,
    });

    res.json({
      session: saved,
      snapshot: buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs),
    });
  });

  // POST /v1/sync/:code/plan
  router.post("/sync/:code/plan", (req, res) => {
    const now = nowMs();
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }
    const actorId = authenticateRider(res, code, req);
    if (!actorId) return;
    if (
      !enforceRateLimit(
        res,
        syncMutationRiderLimiter,
        `${code}:${actorId}`,
        now,
        "Too many room updates. Wait a moment and try again.",
      )
    ) {
      return;
    }

    const parsed = planSyncBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    if (session.riders.length < 2) {
      res.status(400).json({ error: "At least 2 riders must join before planning sync" });
      return;
    }

    const body = parsed.data ?? {};
    const overridesRoomSettings =
      body.destination !== undefined ||
      body.nexusHint !== undefined ||
      body.priority !== undefined ||
      body.padding !== undefined ||
      body.serviceDate !== undefined ||
      body.timeSec !== undefined ||
      body.maxTransfersPerRider !== undefined ||
      body.searchWindowSec !== undefined ||
      body.includeBus !== undefined;
    if (overridesRoomSettings && actorId !== session.hostRiderId) {
      res.status(403).json({ error: "Only the host can change room plan settings" });
      return;
    }
    const destination =
      body.destination !== undefined ? body.destination.trim().toUpperCase() : session.destination;
    const nexusHint =
      body.nexusHint !== undefined ? body.nexusHint.trim().toUpperCase() : session.nexusHint;
    const priority = body.priority ?? session.priority;
    const padding = body.padding ?? session.padding;

    const clock = resolveClockInput(now, body.serviceDate, body.timeSec);
    const snapshot = snapshotStore.get();

    try {
      const baseUpdated: SyncSession = {
        ...session,
        updatedAtMs: now,
        revision: (session.revision ?? 1) + 1,
        destination,
        nexusHint,
        priority,
        padding,
      };
      const updated: SyncSession = {
        ...baseUpdated,
        ...recomputeSyncFields(baseUpdated, snapshot, clock, {
          maxTransfersPerRider: body.maxTransfersPerRider,
          searchWindowSec: body.searchWindowSec,
          fareCategory: body.fareCategory,
          includeBus: body.includeBus,
        }),
      };
      const saved = sessionStore.save(updated);
      deps.onSessionPlanned?.(saved, snapshot, { event: "PLANNED" });

      res.json({
        session: saved,
        itinerary: saved.itinerary,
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
    if (
      !enforceRateLimit(
        res,
        pushIpLimiter,
        getClientIp(req),
        nowMs(),
        "Too many push requests. Wait a moment and try again.",
      )
    ) {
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
    const now = nowMs();
    if (
      !enforceRateLimit(
        res,
        pushIpLimiter,
        getClientIp(req),
        now,
        "Too many push requests. Wait a moment and try again.",
      )
    ) {
      return;
    }
    const parsed = pushSyncBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const code = String(req.params.code ?? "")
      .trim()
      .toUpperCase();
    const session = sessionStore.get(code, now);
    if (!session) {
      res.status(404).json({ error: `Sync session "${code}" not found or expired` });
      return;
    }

    const token = readRiderToken(req);
    let verifiedRiderId: string | undefined;
    if (token) {
      const authedRiderId = sessionStore.getRiderIdByToken(code, token);
      if (!authedRiderId) {
        res.status(403).json({ error: "Invalid rider token for this sync room" });
        return;
      }
      verifiedRiderId = authedRiderId;
    }

    try {
      pushService.registerSyncWatcher({
        code,
        riderId: verifiedRiderId,
        subscription: parsed.data.subscription,
        syncCategories: parsed.data.syncCategories,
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
    if (
      !enforceRateLimit(
        res,
        pushIpLimiter,
        getClientIp(req),
        nowMs(),
        "Too many push requests. Wait a moment and try again.",
      )
    ) {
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
        error: "Could not deliver test notification.",
      });
    }
  });

  return router;
}
