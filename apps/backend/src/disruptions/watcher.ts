import {
  annotateHeldTrains,
  deriveDisruptions,
  deriveHeldTrains,
  deriveTrainPositions,
  DISRUPTION_THRESHOLDS as T,
  toTrainDelaySample,
  type BartStaticData,
  type Disruption,
  type HeldTrainInfo,
  type TrainDelaySample,
} from "@tidebound/bart-math";

import type { RealtimeSnapshot, SnapshotStore } from "../stores/types";

export interface DisruptionWatcherOptions {
  staticData: BartStaticData;
  snapshotStore: SnapshotStore;
  nowMs?: () => number;
  /** The disruption math; replaceable in tests. */
  derive?: typeof deriveDisruptions;
  logError?: (message: string, err: unknown) => void;
}

/** While the feed is down, schedule closures still need refreshing as the day goes on. */
const STALE_RERUN_MS = 60_000;

const isLive = (d: Disruption) => d.cause !== "schedule";

/**
 * Runs `deriveDisruptions` once per trip-updates update and remembers what the pure function
 * can't: delay history, marks to hold through a one-update gap, and the last good result
 * (docs/DISRUPTIONS.md §4.4). Nothing is stored on disk.
 */
export class DisruptionWatcher {
  private readonly staticData: BartStaticData;
  private readonly store: SnapshotStore;
  private readonly nowMs: () => number;
  private readonly derive: typeof deriveDisruptions;
  private readonly logError: (message: string, err: unknown) => void;

  private published: Disruption[] = [];
  private readonly history = new Map<string, TrainDelaySample[]>();
  private heldByTrip = new Map<string, HeldTrainInfo>();
  /** Live disruption id → updates in a row it has been missing from. */
  private readonly missing = new Map<string, number>();
  private lastFeedMs: number | null | undefined;
  private failing = false;
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;

  constructor(options: DisruptionWatcherOptions) {
    this.staticData = options.staticData;
    this.store = options.snapshotStore;
    this.nowMs = options.nowMs ?? Date.now;
    this.derive = options.derive ?? deriveDisruptions;
    this.logError = options.logError ?? ((message, err) => console.error(message, err));
  }

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.store.subscribe((snapshot) => {
      if (snapshot.tripUpdatesUpdatedAtMs !== this.lastFeedMs) this.update();
    });
    this.timer = setInterval(() => {
      if (!this.feedFresh(this.store.get())) this.update();
    }, STALE_RERUN_MS);
    this.timer.unref?.();
    this.update();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearInterval(this.timer);
  }

  /** The disruptions to serve now. Live ones go once the feed has been stale for 2 minutes. */
  current(): Disruption[] {
    return this.liveExpired(this.store.get())
      ? this.published.filter((d) => !isLive(d))
      : this.published;
  }

  /** Currently held trains keyed by `tripId` (cleared once the live feed expires). */
  heldTrains(): ReadonlyMap<string, HeldTrainInfo> {
    return this.liveExpired(this.store.get()) ? new Map() : this.heldByTrip;
  }

  update(): void {
    const snapshot = this.store.get();
    const now = this.nowMs();
    const liveFresh = this.feedFresh(snapshot);
    const newFeed = snapshot.tripUpdatesUpdatedAtMs !== this.lastFeedMs;
    this.lastFeedMs = snapshot.tripUpdatesUpdatedAtMs;

    const trains = liveFresh
      ? deriveTrainPositions(this.staticData, snapshot.overlay, new Date(now), {
          hideUnconfirmedRealtime: true,
        })
      : [];
    if (liveFresh && newFeed) this.record(trains, now);
    if (liveFresh) {
      this.heldByTrip = deriveHeldTrains(trains, this.history, now);
    } else if (this.liveExpired(snapshot)) {
      this.heldByTrip = new Map();
    }
    const annotatedTrains = liveFresh ? annotateHeldTrains(trains, this.heldByTrip) : [];

    let result: Disruption[];
    try {
      result = this.derive(this.staticData, snapshot.overlay, {
        now: new Date(now),
        trains: annotatedTrains,
        liveFresh,
        alerts: snapshot.alerts,
        previous: this.published,
        delayHistory: this.history,
      });
      this.failing = false;
    } catch (err) {
      if (!this.failing) this.logError("[DisruptionWatcher] deriveDisruptions failed:", err);
      this.failing = true;
      return;
    }

    const seen = new Set(result.map((d) => d.id));
    const held: Disruption[] = [];
    for (const d of this.published.filter(isLive)) {
      if (seen.has(d.id)) continue;
      if (!liveFresh) {
        // The feed is stale: keep the last live marks; `current()` drops them after the grace.
        if (!this.liveExpired(snapshot)) held.push(d);
        continue;
      }
      const misses = (this.missing.get(d.id) ?? 0) + 1;
      if (misses < T.missingUpdatesToDrop) {
        this.missing.set(d.id, misses);
        held.push(d);
      }
    }
    for (const id of this.missing.keys()) {
      if (seen.has(id) || !held.some((d) => d.id === id)) this.missing.delete(id);
    }
    this.published = [...result, ...held].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  private feedFresh(snapshot: RealtimeSnapshot): boolean {
    const at = snapshot.tripUpdatesUpdatedAtMs;
    return at !== null && this.nowMs() - at <= T.feedFreshMs;
  }

  private liveExpired(snapshot: RealtimeSnapshot): boolean {
    const at = snapshot.tripUpdatesUpdatedAtMs;
    return at === null || this.nowMs() - at > T.liveGraceMs;
  }

  private record(trains: ReturnType<typeof deriveTrainPositions>, now: number): void {
    for (const t of trains) {
      if (!t.realtime) continue;
      const samples = this.history.get(t.tripId) ?? [];
      samples.push(toTrainDelaySample(t, now));
      this.history.set(t.tripId, samples);
    }
    for (const [tripId, samples] of this.history) {
      const kept = samples.filter((s) => s.atMs >= now - T.historyMs);
      if (kept.length) this.history.set(tripId, kept);
      else this.history.delete(tripId);
    }
  }
}
