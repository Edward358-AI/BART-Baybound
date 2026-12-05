import type { SyncBreakReason, SyncItinerary, TrainPosition } from "@tidebound/bart-math";
import { io, type Socket } from "socket.io-client";

import { getApiBaseUrl } from "./api";
import { SAMPLE_DATA_ONLY } from "./sample-mode";
import type { SnapshotMeta, SyncSession, TrackedTrain, UpcomingStop } from "./types";

export interface TrainPositionEvent {
  tripId: string;
  train: (TrainPosition & { upcomingStops?: UpcomingStop[] }) | null;
  snapshot: SnapshotMeta;
}

export interface SyncStateEvent {
  session: SyncSession;
  snapshot: SnapshotMeta;
}

export interface SyncUpdateEvent {
  event:
    | "PLANNED"
    | "ADJUSTED"
    | "BROKEN"
    | "RIDER_JOINED"
    | "RIDER_LEFT"
    | "RIDER_KICKED"
    | "HOST_CHANGED"
    | "ROOM_LOCKED"
    | "SETTINGS_UPDATED"
    | "CHANGE_REQUESTED"
    | "CHANGE_REQUEST_RESOLVED"
    | "RIDER_PROGRESS"
    | "NO_SERVICE_REMAINING"
    | "COMPLETED"
    | "ROOM_ENDED";
  code: string;
  session: SyncSession;
  itinerary: SyncItinerary | null;
  planChanged?: boolean;
  maxTimeShiftSec?: number;
  brokenItinerary?: SyncItinerary | null;
  reasons?: SyncBreakReason[];
  kickedRiderId?: string;
  kickedByLabel?: string;
  nudgedRiderId?: string;
  nudgedByLabel?: string;
  targetRiderId?: string;
  actorLabel?: string;
  changeSummary?: string;
  snapshot: SnapshotMeta;
}

export interface SyncErrorEvent {
  code: string;
  error: string;
}

let sharedSocket: Socket | null = null;

type TrainListener = (payload: TrainPositionEvent) => void;
const trainListeners = new Map<string, Set<TrainListener>>();

type SyncHandlers = {
  onState?: (payload: SyncStateEvent) => void;
  onUpdate?: (payload: SyncUpdateEvent) => void;
  onError?: (payload: SyncErrorEvent) => void;
};
const syncSubscriptions = new Map<string, Set<SyncHandlers>>();

export function getRealtimeSocket(): Socket | null {
  if (SAMPLE_DATA_ONLY || typeof window === "undefined") {
    return null;
  }
  if (sharedSocket) return sharedSocket;

  const socket = io(getApiBaseUrl(), {
    transports: ["websocket", "polling"],
    autoConnect: true,
    reconnection: true,
  });

  socket.on("connect", () => {
    for (const tripId of trainListeners.keys()) {
      socket.emit("train:subscribe", { tripId });
    }
    for (const code of syncSubscriptions.keys()) {
      socket.emit("sync:subscribe", { code });
    }
  });

  socket.on("train:position", (payload: TrainPositionEvent) => {
    const listeners = trainListeners.get(payload.tripId);
    if (!listeners) return;
    for (const cb of listeners) {
      cb(payload);
    }
  });

  socket.on("sync:state", (payload: SyncStateEvent) => {
    const code = payload.session.code.trim().toUpperCase();
    const handlers = syncSubscriptions.get(code);
    if (!handlers) return;
    for (const h of handlers) h.onState?.(payload);
  });

  socket.on("sync:update", (payload: SyncUpdateEvent) => {
    const code = payload.code.trim().toUpperCase();
    const handlers = syncSubscriptions.get(code);
    if (!handlers) return;
    for (const h of handlers) h.onUpdate?.(payload);
  });

  socket.on("sync:error", (payload: SyncErrorEvent) => {
    const code = payload.code.trim().toUpperCase();
    const handlers = syncSubscriptions.get(code);
    if (!handlers) return;
    for (const h of handlers) h.onError?.(payload);
  });

  sharedSocket = socket;
  return sharedSocket;
}

export function normalizeSocketTrain(
  raw: (TrainPosition & { upcomingStops?: UpcomingStop[] }) | null,
): TrackedTrain | null {
  if (!raw) return null;
  return {
    ...raw,
    upcomingStops: raw.upcomingStops ?? [],
  };
}

/**
 * Reference-counted `train:subscribe` for a single tripId. Re-subscribes on reconnect.
 */
export function subscribeTrain(tripId: string, listener: TrainListener): () => void {
  const socket = getRealtimeSocket();
  if (!socket || !tripId) {
    return () => {};
  }

  let listeners = trainListeners.get(tripId);
  const firstForTrip = !listeners;
  if (!listeners) {
    listeners = new Set();
    trainListeners.set(tripId, listeners);
  }
  listeners.add(listener);

  if (firstForTrip && socket.connected) {
    socket.emit("train:subscribe", { tripId });
  } else if (socket.connected) {
    // Request a fresh push immediately for newly mounted listeners too.
    socket.emit("train:subscribe", { tripId });
  }

  return () => {
    const current = trainListeners.get(tripId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      trainListeners.delete(tripId);
      if (socket.connected) {
        socket.emit("train:unsubscribe", { tripId });
      }
    }
  };
}

/**
 * Reference-counted `sync:subscribe` for a Train Sync room.
 */
export function subscribeSyncSession(code: string, handlers: SyncHandlers): () => void {
  const normalized = code.trim().toUpperCase();
  const socket = getRealtimeSocket();
  if (!socket || !normalized) {
    return () => {};
  }

  let set = syncSubscriptions.get(normalized);
  if (!set) {
    set = new Set();
    syncSubscriptions.set(normalized, set);
  }
  set.add(handlers);

  if (socket.connected) {
    socket.emit("sync:subscribe", { code: normalized });
  }

  return () => {
    const current = syncSubscriptions.get(normalized);
    if (!current) return;
    current.delete(handlers);
    if (current.size === 0) {
      syncSubscriptions.delete(normalized);
      if (socket.connected) {
        socket.emit("sync:unsubscribe", { code: normalized });
      }
    }
  };
}
