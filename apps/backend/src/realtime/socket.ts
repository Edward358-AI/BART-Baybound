import type { Server as HttpServer } from "node:http";

import {
  annotateHeldTrain,
  deriveTrainPosition,
  deriveUpcomingStops,
  replanSync,
  toServiceClock,
  type BartStaticData,
  type HeldTrainInfo,
} from "@tidebound/bart-math";
import { Server as SocketIOServer } from "socket.io";

import type { BackendConfig } from "../config";
import type { PushSyncEvent, SyncUpdateKind } from "../push/push-service";
import { buildSnapshotMeta } from "../stores/snapshot-store";
import type { RealtimeSnapshot, SessionStore, SnapshotStore, SyncSession } from "../stores/types";

export interface SyncBroadcastMeta {
  event?: SyncUpdateKind;
  kickedRiderId?: string;
  kickedByLabel?: string;
  actorLabel?: string;
  changeSummary?: string;
}

export interface AttachRealtimeDeps {
  staticData: BartStaticData;
  snapshotStore: SnapshotStore;
  sessionStore: SessionStore;
  corsOrigin?: BackendConfig["corsOrigin"];
  nowMs?: () => number;
  heldTrains?: () => ReadonlyMap<string, HeldTrainInfo>;
  onSyncEvent?: (event: PushSyncEvent) => void;
}

export interface RealtimeHandle {
  io: SocketIOServer;
  broadcastPlanned: (
    session: SyncSession,
    snapshot: RealtimeSnapshot,
    meta?: SyncBroadcastMeta,
  ) => void;
  dispose: () => Promise<void>;
}

const SYNC_ROOM_PREFIX = "sync:";
const TRAIN_ROOM_PREFIX = "train:";

export function syncRoomName(code: string): string {
  return `${SYNC_ROOM_PREFIX}${code.trim().toUpperCase()}`;
}

export function trainRoomName(tripId: string): string {
  return `${TRAIN_ROOM_PREFIX}${tripId.trim()}`;
}

function deriveTrackedTrain(
  staticData: BartStaticData,
  snapshot: RealtimeSnapshot,
  tripId: string,
  nowMs: number,
  heldByTrip?: ReadonlyMap<string, HeldTrainInfo>,
) {
  const rawTrain = deriveTrainPosition(staticData, snapshot.overlay, tripId, new Date(nowMs));
  if (!rawTrain) return null;
  const train = annotateHeldTrain(rawTrain, heldByTrip);
  return {
    ...train,
    upcomingStops: deriveUpcomingStops(staticData, snapshot.overlay, tripId, new Date(nowMs)) ?? [],
  };
}

export function attachRealtime(httpServer: HttpServer, deps: AttachRealtimeDeps): RealtimeHandle {
  const { staticData, snapshotStore, sessionStore } = deps;
  const nowMs = deps.nowMs ?? Date.now;

  const io = new SocketIOServer(httpServer, {
    cors: { origin: deps.corsOrigin ?? true },
  });

  io.on("connection", (socket) => {
    socket.on(
      "sync:subscribe",
      (payload: { code?: unknown } | undefined, ack?: (res: unknown) => void) => {
        const rawCode = typeof payload?.code === "string" ? payload.code.trim().toUpperCase() : "";
        if (!rawCode) {
          socket.emit("sync:error", { code: rawCode, error: "Invalid sync code" });
          ack?.({ ok: false, error: "Invalid sync code" });
          return;
        }

        const now = nowMs();
        const session = sessionStore.get(rawCode, now);
        if (!session) {
          socket.emit("sync:error", {
            code: rawCode,
            error: "Session not found or expired",
          });
          ack?.({ ok: false, error: "Session not found or expired" });
          return;
        }

        void socket.join(syncRoomName(rawCode));
        const snapshot = snapshotStore.get();
        const snapshotMeta = buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs);
        socket.emit("sync:state", { session, snapshot: snapshotMeta });
        ack?.({ ok: true, session, snapshot: snapshotMeta });
      },
    );

    socket.on("sync:unsubscribe", (payload: { code?: unknown } | undefined) => {
      const rawCode = typeof payload?.code === "string" ? payload.code.trim().toUpperCase() : "";
      if (rawCode) {
        void socket.leave(syncRoomName(rawCode));
      }
    });

    socket.on(
      "train:subscribe",
      (payload: { tripId?: unknown } | undefined, ack?: (res: unknown) => void) => {
        const tripId = typeof payload?.tripId === "string" ? payload.tripId.trim() : "";
        if (!tripId) {
          ack?.({ ok: false, error: "Invalid tripId" });
          return;
        }

        void socket.join(trainRoomName(tripId));
        const now = nowMs();
        const snapshot = snapshotStore.get();
        const train = deriveTrackedTrain(staticData, snapshot, tripId, now, deps.heldTrains?.());
        const snapshotMeta = buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs);
        socket.emit("train:position", { tripId, train, snapshot: snapshotMeta });
        ack?.({ ok: true, train, snapshot: snapshotMeta });
      },
    );

    socket.on("train:unsubscribe", (payload: { tripId?: unknown } | undefined) => {
      const tripId = typeof payload?.tripId === "string" ? payload.tripId.trim() : "";
      if (tripId) {
        void socket.leave(trainRoomName(tripId));
      }
    });
  });

  const broadcastPlanned = (
    session: SyncSession,
    snapshot: RealtimeSnapshot,
    meta: SyncBroadcastMeta = {},
  ): void => {
    const now = nowMs();
    const event = meta.event ?? "PLANNED";
    const snapshotMeta = buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs);
    io.to(syncRoomName(session.code)).emit("sync:update", {
      event,
      code: session.code,
      session,
      itinerary: session.itinerary,
      ...(meta.kickedRiderId ? { kickedRiderId: meta.kickedRiderId } : {}),
      ...(meta.kickedByLabel ? { kickedByLabel: meta.kickedByLabel } : {}),
      ...(meta.actorLabel ? { actorLabel: meta.actorLabel } : {}),
      ...(meta.changeSummary ? { changeSummary: meta.changeSummary } : {}),
      snapshot: snapshotMeta,
    });
    if (event !== "BROKEN" && event !== "ADJUSTED") {
      deps.onSyncEvent?.({
        event,
        code: session.code,
        session,
        itinerary: session.itinerary,
        ...(meta.kickedRiderId ? { kickedRiderId: meta.kickedRiderId } : {}),
        ...(meta.kickedByLabel ? { kickedByLabel: meta.kickedByLabel } : {}),
        ...(meta.actorLabel ? { actorLabel: meta.actorLabel } : {}),
        ...(meta.changeSummary ? { changeSummary: meta.changeSummary } : {}),
      } as PushSyncEvent);
    }
  };

  let lastOverlay = snapshotStore.get().overlay;

  const unsubscribe = snapshotStore.subscribe((snapshot) => {
    if (snapshot.overlay === lastOverlay) {
      return;
    }
    lastOverlay = snapshot.overlay;

    const now = nowMs();
    const clock = toServiceClock(new Date(now));
    const snapshotMeta = buildSnapshotMeta(snapshot, now, snapshot.tripUpdatesUpdatedAtMs);

    // 1. Re-evaluate every active sync session with a planned itinerary
    for (const session of sessionStore.listActive(now)) {
      if (
        !session.itinerary ||
        session.status === "BROKEN" ||
        session.lastSnapshotVersion === snapshot.version
      ) {
        continue;
      }
      if (session.itinerary.serviceDate < clock.serviceDate) {
        continue;
      }

      const result = replanSync(staticData, snapshot.overlay, session.itinerary, {
        nowSec: clock.timeSec,
      });
      const room = syncRoomName(session.code);

      if (result.status === "SYNC_OK") {
        const wasNonOk = session.status !== "SYNC_OK";
        const saved = sessionStore.save({
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          status: "SYNC_OK",
          itinerary: result.itinerary,
          brokenReplacementItinerary: null,
          lastSnapshotVersion: snapshot.version,
          lastBreakReasons: [],
        });
        if (wasNonOk) {
          io.to(room).emit("sync:state", { session: saved, snapshot: snapshotMeta });
        }
      } else if (result.status === "ADJUSTED") {
        const saved = sessionStore.save({
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          status: "ADJUSTED",
          itinerary: result.itinerary,
          brokenReplacementItinerary: null,
          lastSnapshotVersion: snapshot.version,
          lastBreakReasons: [],
        });
        io.to(room).emit("sync:update", {
          event: "ADJUSTED",
          code: saved.code,
          session: saved,
          itinerary: result.itinerary,
          planChanged: result.planChanged,
          maxTimeShiftSec: result.maxTimeShiftSec,
          scoreImprovementSec: result.scoreImprovementSec,
          snapshot: snapshotMeta,
        });
        deps.onSyncEvent?.({
          event: "ADJUSTED",
          code: saved.code,
          session: saved,
          itinerary: result.itinerary,
          planChanged: result.planChanged,
          maxTimeShiftSec: result.maxTimeShiftSec,
        });
      } else {
        const saved = sessionStore.save({
          ...session,
          updatedAtMs: now,
          revision: (session.revision ?? 1) + 1,
          status: "BROKEN",
          itinerary: result.brokenItinerary,
          brokenReplacementItinerary: result.newItinerary,
          lastSnapshotVersion: snapshot.version,
          lastBreakReasons: result.reasons,
        });
        io.to(room).emit("sync:update", {
          event: "BROKEN",
          code: saved.code,
          session: saved,
          itinerary: result.newItinerary,
          brokenItinerary: result.brokenItinerary,
          reasons: result.reasons,
          snapshot: snapshotMeta,
        });
        deps.onSyncEvent?.({
          event: "BROKEN",
          code: saved.code,
          session: saved,
          itinerary: result.newItinerary,
          brokenItinerary: result.brokenItinerary,
          reasons: result.reasons,
        });
      }
    }

    // 2. Push updated positions for any subscribed trains
    for (const roomName of io.sockets.adapter.rooms.keys()) {
      if (!roomName.startsWith(TRAIN_ROOM_PREFIX)) continue;
      const tripId = roomName.slice(TRAIN_ROOM_PREFIX.length);
      const train = deriveTrackedTrain(staticData, snapshot, tripId, now, deps.heldTrains?.());
      io.to(roomName).emit("train:position", {
        tripId,
        train,
        snapshot: snapshotMeta,
      });
    }
  });

  const dispose = async (): Promise<void> => {
    unsubscribe();
    await new Promise<void>((resolve) => {
      void io.close(() => {
        resolve();
      });
    });
  };

  return {
    io,
    broadcastPlanned,
    dispose,
  };
}
