import {
  deriveTrainPositions,
  toServiceClock,
  type Disruption,
  type deriveDisruptions,
} from "@tidebound/bart-math";
import { describe, expect, it, vi } from "vitest";

import { getStaticData } from "../static-data";
import { InMemorySnapshotStore } from "../stores/snapshot-store";
import { findActiveTripOnCorridor } from "../test-helpers";
import { DisruptionWatcher } from "./watcher";

const staticData = getStaticData();

function mark(id: string, cause: Disruption["cause"] = "late-trains"): Disruption {
  return {
    id,
    kind: cause === "schedule" || cause === "canceled" ? "no-service" : "delayed",
    cause,
    lineId: "yellow",
    directionId: 1,
    stationIds: ["WOAK", "EMBR"],
    alertIds: [],
    sinceMs: 0,
  };
}

/** A watcher whose disruption math returns `results` in order, one per run. */
function setup(results: (Disruption[] | Error)[]) {
  let now = Date.UTC(2026, 10, 19, 17, 0, 0);
  const store = new InMemorySnapshotStore();
  const derive = vi.fn<typeof deriveDisruptions>(() => {
    const next = results.shift() ?? [];
    if (next instanceof Error) throw next;
    return next;
  });
  const watcher = new DisruptionWatcher({
    staticData,
    snapshotStore: store,
    nowMs: () => now,
    derive,
    logError: () => {},
  });
  /** A new trip-updates feed arrives now. */
  const feed = () =>
    store.update((cur) => ({
      ...cur,
      version: cur.version + 1,
      updatedAtMs: now,
      tripUpdatesUpdatedAtMs: now,
    }));
  const advance = (ms: number) => {
    now += ms;
  };
  const ids = () => watcher.current().map((d) => d.id);
  return { store, derive, watcher, feed, advance, ids };
}

describe("DisruptionWatcher", () => {
  it("runs once per trip-updates update and serves the result", () => {
    const { store, derive, watcher, feed, ids } = setup([[], [mark("a")]]);
    watcher.start();
    expect(derive).toHaveBeenCalledTimes(1);
    expect(derive.mock.calls[0]![2].liveFresh).toBe(false);

    feed();
    expect(derive).toHaveBeenCalledTimes(2);
    expect(derive.mock.calls[1]![2].liveFresh).toBe(true);
    expect(ids()).toEqual(["a"]);

    // An update to another feed doesn't rerun the math.
    store.update((cur) => ({ ...cur, version: cur.version + 1, etdUpdatedAtMs: 1 }));
    expect(derive).toHaveBeenCalledTimes(2);
    watcher.stop();
  });

  it("keeps the last good result when the math throws", () => {
    const { watcher, feed, advance, ids } = setup([[], [mark("a")], new Error("boom")]);
    watcher.start();
    feed();
    advance(10_000);
    feed();
    expect(ids()).toEqual(["a"]);
    watcher.stop();
  });

  it("keeps a live disruption missing from one update, and drops it after two", () => {
    const { watcher, feed, advance, ids } = setup([[], [mark("a")], [], []]);
    watcher.start();
    feed();
    advance(10_000);
    feed();
    expect(ids()).toEqual(["a"]);
    advance(10_000);
    feed();
    expect(ids()).toEqual([]);
    watcher.stop();
  });

  it("holds live marks for 2 minutes of a stale feed, and keeps schedule closures", () => {
    const { watcher, feed, advance, ids } = setup([
      [],
      [mark("a"), mark("s", "schedule")],
      [mark("s", "schedule")],
    ]);
    watcher.start();
    feed();
    advance(60_000);
    watcher.update(); // the timer's run while the feed is stale
    expect(ids()).toEqual(["a", "s"]);
    advance(90_000);
    expect(ids()).toEqual(["s"]);
    watcher.stop();
  });

  it("records each live train's delay for held-train checks", () => {
    const { store, derive, watcher, feed, advance } = setup([]);
    const { serviceDate, timeSec } = toServiceClock(new Date(Date.UTC(2026, 10, 19, 17, 0, 0)));
    const trip = findActiveTripOnCorridor(staticData, serviceDate, "EMBR", "POWL", timeSec - 120);
    store.update((cur) => ({
      ...cur,
      overlay: { trips: { [trip.tripId]: { tripId: trip.tripId, delaySec: 240 } } },
    }));
    watcher.start();
    feed();
    advance(10_000);
    feed();
    const params = derive.mock.calls[2]![2];
    const train = params.trains.find((t) => t.tripId === trip.tripId);
    expect(train?.realtime).toBe(true);
    const samples = params.delayHistory?.get(trip.tripId) ?? [];
    expect(samples).toHaveLength(2);
    expect(samples.at(-1)?.delaySec).toBe(train!.delaySec);
    watcher.stop();
  });

  it("tracks IN_TRANSIT ETA creep across 15 min, emits held-train disruption before alerts, and clears after grace", () => {
    let now = Date.UTC(2026, 10, 19, 17, 0, 0);
    const store = new InMemorySnapshotStore();
    const watcher = new DisruptionWatcher({
      staticData,
      snapshotStore: store,
      nowMs: () => now,
      logError: () => {},
    });
    const inTransit = deriveTrainPositions(staticData, { trips: {} }, new Date(now)).find(
      (t) => t.status === "IN_TRANSIT" && t.etaNextSec >= 180 && t.lineId !== "grey",
    )!;
    expect(inTransit).toBeDefined();
    const t0 = now;
    const pushDelay = (delaySec: number) =>
      store.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        updatedAtMs: now,
        tripUpdatesUpdatedAtMs: now,
        alerts: [],
        overlay: { trips: { [inTransit.tripId]: { tripId: inTransit.tripId, delaySec } } },
      }));

    watcher.start();
    pushDelay(0);
    expect(watcher.heldTrains().size).toBe(0);

    // 10 min later (inside 15-min sliding window), delay grew +600s so train stayed on same segment
    now += 600_000;
    pushDelay(600);

    const held = watcher.heldTrains().get(inTransit.tripId);
    expect(held).toEqual({
      nextStationId: inTransit.nextStationId,
      heldSec: 600,
      heldSinceMs: t0,
    });
    expect(watcher.current()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "delayed",
          cause: "held-train",
          lineId: inTransit.lineId,
        }),
      ]),
    );

    // Once feed stays stale past liveGraceMs (120s), heldTrains clears
    now += 150_000;
    expect(watcher.heldTrains().size).toBe(0);
    watcher.stop();
  });
});
