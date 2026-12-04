import { EMPTY_OVERLAY } from "@tidebound/bart-math";

import type { RealtimeSnapshot, SnapshotMeta, SnapshotStore } from "./types";

/** Snapshots older than 30s (3 missed 10s polls) are marked stale. */
export const STALE_SNAPSHOT_MS = 30_000;

export function buildSnapshotMeta(
  snapshot: RealtimeSnapshot,
  nowMs: number = Date.now(),
  feedUpdatedAtMs: number | null = snapshot.updatedAtMs,
): SnapshotMeta {
  const ageMs = feedUpdatedAtMs === null ? null : Math.max(0, nowMs - feedUpdatedAtMs);
  return {
    version: snapshot.version,
    updatedAtMs: feedUpdatedAtMs,
    ageMs,
    stale: ageMs === null || ageMs > STALE_SNAPSHOT_MS,
  };
}

export function createInitialSnapshot(): RealtimeSnapshot {
  return {
    version: 0,
    updatedAtMs: null,
    tripUpdatesUpdatedAtMs: null,
    etdUpdatedAtMs: null,
    alertsUpdatedAtMs: null,
    overlay: EMPTY_OVERLAY,
    etdByStation: {},
    alerts: [],
    plannedAdvisories: [],
    lastErrors: {},
  };
}

export class InMemorySnapshotStore implements SnapshotStore {
  private current: RealtimeSnapshot;
  private readonly listeners = new Set<(snapshot: RealtimeSnapshot) => void>();

  constructor(initial: RealtimeSnapshot = createInitialSnapshot()) {
    this.current = initial;
  }

  get(): RealtimeSnapshot {
    return this.current;
  }

  update(fn: (current: RealtimeSnapshot) => RealtimeSnapshot): RealtimeSnapshot {
    const prev = this.current;
    const next = fn(prev);
    this.current = next;
    if (next.version !== prev.version) {
      for (const listener of this.listeners) {
        try {
          listener(next);
        } catch (err) {
          console.error("[SnapshotStore] subscriber error:", err);
        }
      }
    }
    return next;
  }

  subscribe(listener: (snapshot: RealtimeSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
