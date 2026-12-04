import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "../config";
import { InMemorySessionStore } from "./session-store";
import type { SyncSession } from "./types";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tidebound-state-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeSession(code: string, nowMs: number, ttlMs: number): SyncSession {
  return {
    code,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
    hostRiderId: "r1",
    isLocked: false,
    revision: 1,
    riders: [
      {
        id: "r1",
        label: "Rider 1",
        origin: "EMBR",
        joinedAtMs: nowMs,
      },
    ],
    padding: { minMinutes: 2, maxMinutes: 10 },
    status: "SYNC_OK",
    itinerary: null,
    lastSnapshotVersion: 42,
    lastBreakReasons: [],
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("file state persistence", () => {
  it("persists active sessions, resets lastSnapshotVersion to 0 on reload, and skips expired ones", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "sessions.json");
    let nowMs = 1_000_000;

    const store1 = new InMemorySessionStore({
      filePath,
      nowMs: () => nowMs,
      persistDebounceMs: 1000,
    });
    store1.create(makeSession("k7p4m2", nowMs, 3600_000));
    store1.create(makeSession("OLD111", nowMs, 10_000));
    store1.create(makeSession("DEL222", nowMs, 3600_000));
    store1.delete("DEL222");
    store1.flush();

    nowMs += 20_000;
    const store2 = new InMemorySessionStore({
      filePath,
      nowMs: () => nowMs,
    });

    const restored = store2.get("K7P4M2", nowMs);
    expect(restored).not.toBeNull();
    expect(restored!.code).toBe("K7P4M2");
    expect(restored!.lastSnapshotVersion).toBe(0);
    expect(restored!.hostRiderId).toBe("r1");
    expect(store2.get("OLD111", nowMs)).toBeNull();
    expect(store2.get("DEL222", nowMs)).toBeNull();
  });

  it("persists riderTokens across store restart and validates constant-time lookup", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "sessions.json");
    const nowMs = 1_000_000;
    const store1 = new InMemorySessionStore({ filePath, nowMs: () => nowMs });
    store1.create(makeSession("TKN123", nowMs, 3600_000));
    store1.setRiderToken("tkn123", "r1", "secret-token-1");
    store1.setRiderToken("tkn123", "r2", "secret-token-2");
    store1.flush();

    const store2 = new InMemorySessionStore({ filePath, nowMs: () => nowMs + 1000 });
    expect(store2.getRiderIdByToken("TKN123", "secret-token-1")).toBe("r1");
    expect(store2.getRiderIdByToken("TKN123", "secret-token-2")).toBe("r2");
    expect(store2.getRiderIdByToken("TKN123", "wrong-token")).toBeNull();
    store2.deleteRiderToken("TKN123", "r2");
    expect(store2.getRiderIdByToken("TKN123", "secret-token-2")).toBeNull();
  });

  it("recovers cleanly when persisted sessions.json is corrupt", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "sessions.json");
    writeFileSync(filePath, "{bad json", "utf8");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = new InMemorySessionStore({ filePath });
      expect(store.listActive()).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("resolves STATE_DIR cleanly in loadConfig", () => {
    expect(loadConfig({ STATE_DIR: "/custom/state" }).stateDir).toBe(path.resolve("/custom/state"));
    expect(loadConfig({ STATE_DIR: "off" }).stateDir).toBeNull();
    expect(loadConfig({ STATE_DIR: "OFF" }).stateDir).toBeNull();
    expect(loadConfig({ VITEST: "true" }).stateDir).toBeNull();
  });

  it("ignores malformed persisted sessions with empty riders array on reload", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "sessions.json");
    const nowMs = 1_000_000;
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        sessions: [
          {
            ...makeSession("EMPTY1", nowMs, 3600_000),
            riders: [],
          },
        ],
      }),
      "utf8",
    );
    const store = new InMemorySessionStore({ filePath, nowMs: () => nowMs });
    expect(store.get("EMPTY1", nowMs)).toBeNull();
  });

  it("persists Slice C live check-in fields, recovery info, and NO_SERVICE_REMAINING across restart", () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, "sessions.json");
    const nowMs = 2_000_000;
    const store1 = new InMemorySessionStore({ filePath, nowMs: () => nowMs });
    store1.create({
      ...makeSession("SLICE3", nowMs, 3600_000),
      status: "NO_SERVICE_REMAINING",
      lastReevalAtMs: nowMs - 10_000,
      riders: [
        {
          id: "r1",
          label: "Alex",
          origin: "ROCK",
          joinedAtMs: nowMs,
          activeLegIndex: 1,
          progress: "ASSUMED_MISSED",
          boardedTripId: null,
          progressUpdatedAtMs: nowMs - 5_000,
          assumedMissedAtMs: nowMs - 5_000,
          assumedMissedTripId: "TRIP-1",
          undoDeadlineMs: nowMs + 240_000,
          lastNudgedAtMs: nowMs - 3_000,
          carPosition: { mode: "car", car: 3, totalCars: 8 },
          missedStopRecovery: {
            overshootStationId: "12TH",
            targetStationId: "19TH",
            returnLineId: "orange",
            returnHeadsign: "Richmond",
            returnPlatformCode: "1",
            departureSec: 36_000,
            arrivalSec: 36_180,
          },
          liveTrainStatus: {
            tripId: "TRIP-1",
            lineId: "yellow",
            headsign: "SFO",
            status: "IN_TRANSIT",
            nextStationId: "19TH",
            etaNextSec: 35_000,
            delaySec: 60,
            stopIndex: 3,
          },
        },
      ],
    });
    store1.flush();

    const store2 = new InMemorySessionStore({ filePath, nowMs: () => nowMs + 1_000 });
    const restored = store2.get("SLICE3", nowMs + 1_000);
    expect(restored?.status).toBe("NO_SERVICE_REMAINING");
    expect(restored?.riders[0]?.progress).toBe("ASSUMED_MISSED");
    expect(restored?.riders[0]?.assumedMissedTripId).toBe("TRIP-1");
    expect(restored?.riders[0]?.missedStopRecovery?.overshootStationId).toBe("12TH");
    expect(restored?.riders[0]?.liveTrainStatus?.tripId).toBe("TRIP-1");
    expect(restored?.riders[0]?.lastNudgedAtMs).toBe(nowMs - 3_000);
    expect(restored?.riders[0]?.carPosition).toEqual({ mode: "car", car: 3, totalCars: 8 });

    // Corrupt persisted carPosition is stripped on reload rather than passed through
    const corruptCarFile = path.join(dir, "corrupt-car.json");
    writeFileSync(
      corruptCarFile,
      JSON.stringify({
        version: 1,
        sessions: [
          {
            ...makeSession("BADCAR", nowMs, 3600_000),
            riders: [
              {
                id: "r1",
                label: "Alex",
                origin: "ROCK",
                joinedAtMs: nowMs,
                carPosition: { mode: "car", car: 99, totalCars: 4 },
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    const badCarStore = new InMemorySessionStore({
      filePath: corruptCarFile,
      nowMs: () => nowMs + 1_000,
    });
    expect(badCarStore.get("BADCAR", nowMs + 1_000)?.riders[0]?.carPosition).toBeUndefined();
  });
});
