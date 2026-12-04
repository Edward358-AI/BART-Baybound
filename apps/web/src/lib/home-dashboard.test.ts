import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { describe, expect, it } from "vitest";

import {
  clampCarouselIndex,
  formatActiveSyncSummary,
  getManageStationsHref,
  pickRandomStationId,
  readShowHomeFeatures,
  resolveSwipeDelta,
  shouldOpenManageStationsSheet,
  stepCarouselIndex,
  writeShowHomeFeatures,
} from "./home-dashboard";
import { EXAMPLE_SYNC_ITINERARY } from "./home-examples";
import type { SyncSession } from "./types";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.get(key) ?? null;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key) {
      store.delete(key);
    },
    setItem(key, value) {
      store.set(key, value);
    },
  };
}

describe("home dashboard helpers", () => {
  it("picks a random station ID cleanly across edge rng values", () => {
    expect(pickRandomStationId([])).toBeNull();
    expect(pickRandomStationId(["EMBR", "MONT", "POWL"], () => 0)).toBe("EMBR");
    expect(pickRandomStationId(["EMBR", "MONT", "POWL"], () => 0.5)).toBe("MONT");
    expect(pickRandomStationId(["EMBR", "MONT", "POWL"], () => 1)).toBe("POWL");
    expect(pickRandomStationId(["EMBR", "MONT", "POWL"], () => Number.NaN)).toBe("EMBR");
  });

  it("clamps and wraps carousel indices safely", () => {
    expect(clampCarouselIndex(-2, 3)).toBe(0);
    expect(clampCarouselIndex(5, 3)).toBe(2);
    expect(clampCarouselIndex(1, 0)).toBe(0);

    expect(stepCarouselIndex(0, -1, 3)).toBe(2);
    expect(stepCarouselIndex(2, 1, 3)).toBe(0);
    expect(stepCarouselIndex(1, 1, 3)).toBe(2);
    expect(stepCarouselIndex(0, 1, 1)).toBe(0);
    expect(stepCarouselIndex(0, -1, 0)).toBe(0);
  });

  it("resolves horizontal swipe gestures while ignoring vertical scroll drags", () => {
    expect(resolveSwipeDelta(-64, 12)).toBe(1);
    expect(resolveSwipeDelta(64, -10)).toBe(-1);
    expect(resolveSwipeDelta(-30, 0)).toBe(0);
    expect(resolveSwipeDelta(-55, 60)).toBe(0);
    expect(resolveSwipeDelta(Number.NaN, 0)).toBe(0);
  });

  it("persists the home feature visibility preference with true default", () => {
    const storage = createMemoryStorage();
    expect(readShowHomeFeatures(storage)).toBe(true);

    writeShowHomeFeatures(false, storage);
    expect(storage.getItem(STORAGE_KEYS.showHomeFeatures)).toBe("0");
    expect(readShowHomeFeatures(storage)).toBe(false);

    writeShowHomeFeatures(true, storage);
    expect(storage.getItem(STORAGE_KEYS.showHomeFeatures)).toBe("1");
    expect(readShowHomeFeatures(storage)).toBe(true);

    expect(readShowHomeFeatures(null)).toBe(true);
  });

  it("formats a single-line summary for active Train Sync sessions", () => {
    const baseSession: SyncSession = {
      code: "K7P4M2",
      createdAtMs: 1_000,
      updatedAtMs: 1_000,
      expiresAtMs: 100_000,
      hostRiderId: "rider-you",
      isLocked: false,
      revision: 1,
      riders: [
        { id: "rider-you", label: "You", origin: "FRMT", joinedAtMs: 1_000 },
        { id: "rider-maya", label: "Maya", origin: "HAYW", joinedAtMs: 2_000 },
      ],
      destination: "EMBR",
      padding: { minMinutes: 5, maxMinutes: 8 },
      status: "SYNC_OK",
      itinerary: EXAMPLE_SYNC_ITINERARY,
      lastSnapshotVersion: 1,
      lastBreakReasons: [],
    };
    const getStationName = (id: string) => ({ BAYF: "Bay Fair", FRMT: "Fremont" })[id] ?? id;

    expect(
      formatActiveSyncSummary(
        { ...baseSession, status: "WAITING", itinerary: null },
        { myRiderId: "rider-you", nowSec: 63_000, getStationName },
      ),
    ).toEqual({ tone: "muted", line: "Waiting for another rider" });

    const depYou = EXAMPLE_SYNC_ITINERARY.riders[0]!.departureSec;
    expect(
      formatActiveSyncSummary(baseSession, {
        myRiderId: "rider-you",
        nowSec: depYou - 6 * 60,
        getStationName,
      }),
    ).toEqual({ tone: "fine", line: "Board in 6 min, Platform 2" });

    expect(
      formatActiveSyncSummary(baseSession, {
        myRiderId: "rider-you",
        nowSec: depYou - 20,
        getStationName,
      }),
    ).toEqual({ tone: "fine", line: "Board now, Platform 2" });

    expect(
      formatActiveSyncSummary(baseSession, {
        myRiderId: "rider-you",
        nowSec: depYou + 5 * 60,
        getStationName,
      }),
    ).toEqual({ tone: "fine", line: "Meeting at Bay Fair in 23 min" });

    const meetSec = EXAMPLE_SYNC_ITINERARY.meetTimeSec;
    expect(
      formatActiveSyncSummary(baseSession, {
        myRiderId: "rider-you",
        nowSec: meetSec + 10 * 60,
        getStationName,
      }),
    ).toEqual({ tone: "fine", line: "On board, 17 min left" });

    expect(
      formatActiveSyncSummary(baseSession, {
        myRiderId: "rider-you",
        nowSec: EXAMPLE_SYNC_ITINERARY.riders[0]!.finalArrivalSec + 60,
        getStationName,
      }),
    ).toEqual({ tone: "fine", line: "Trip complete" });

    // Rider 2 perspective uses Maya's departure time
    const depMaya = EXAMPLE_SYNC_ITINERARY.riders[1]!.departureSec;
    expect(
      formatActiveSyncSummary(baseSession, {
        myRiderId: "rider-maya",
        nowSec: depMaya - 4 * 60,
        getStationName,
      }),
    ).toEqual({ tone: "fine", line: "Board in 4 min, Platform 2" });

    expect(
      formatActiveSyncSummary(
        { ...baseSession, status: "ADJUSTED", planChanged: false },
        { myRiderId: "rider-you", nowSec: depYou - 4 * 60, getStationName },
      ),
    ).toEqual({ tone: "attention", line: "Plan updated, board in 4 min" });

    expect(
      formatActiveSyncSummary(
        { ...baseSession, status: "ADJUSTED", planChanged: true },
        { myRiderId: "rider-you", nowSec: depYou - 4 * 60, getStationName },
      ),
    ).toEqual({ tone: "attention", line: "New train, board in 4 min" });

    expect(
      formatActiveSyncSummary(
        { ...baseSession, status: "NO_SERVICE", itinerary: null },
        { myRiderId: "rider-you", nowSec: depYou, getStationName },
      ),
    ).toEqual({ tone: "critical", line: "No service right now" });

    expect(
      formatActiveSyncSummary(
        { ...baseSession, status: "BROKEN" },
        { myRiderId: "rider-you", nowSec: depYou, getStationName },
      ),
    ).toEqual({ tone: "critical", line: "Plan broken, needs replan" });

    expect(
      formatActiveSyncSummary(
        { ...baseSession, status: "BROKEN", brokenReplacementItinerary: EXAMPLE_SYNC_ITINERARY },
        { myRiderId: "rider-you", nowSec: depYou, getStationName },
      ),
    ).toEqual({ tone: "critical", line: "Plan broken, new train ready" });

    expect(
      formatActiveSyncSummary(baseSession, {
        myRiderId: "rider-you",
        nowSec: null,
        getStationName,
      }),
    ).toEqual({ tone: "fine", line: "Board at 5:42 pm" });
  });

  it("links Manage stations to /departures?manage=1 and detects the query flag", () => {
    expect(getManageStationsHref(true)).toBe("/departures?manage=1");
    expect(getManageStationsHref(false)).toBe("/departures");

    expect(shouldOpenManageStationsSheet("?manage=1")).toBe(true);
    expect(shouldOpenManageStationsSheet("?foo=bar&manage=1")).toBe(true);
    expect(shouldOpenManageStationsSheet("?manage=0")).toBe(false);
    expect(shouldOpenManageStationsSheet("")).toBe(false);
  });
});
