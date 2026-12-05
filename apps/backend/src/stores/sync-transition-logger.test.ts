import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { TripLeg } from "@tidebound/bart-math";

import { loadConfig } from "../config";
import { InMemorySessionStore } from "./session-store";
import { FileSyncTransitionLogger } from "./sync-transition-logger";
import type { SyncSession } from "./types";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tidebound-sync-log-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeLeg(
  tripId: string,
  headsign: string,
  originStationId: string,
  destinationStationId: string,
  originStopIndex: number,
  destinationStopIndex: number,
  departureSec: number,
  arrivalSec: number,
  delaySec: number,
): TripLeg {
  return {
    tripId,
    routeId: "R-YEL",
    lineId: "yellow",
    headsign,
    directionId: 0,
    originStationId,
    originPlatformStopId: `${originStationId}_3`,
    originPlatformCode: "3",
    originStopIndex,
    destinationStationId,
    destinationPlatformStopId: `${destinationStationId}_3`,
    destinationPlatformCode: "3",
    destinationStopIndex,
    departureSec,
    arrivalSec,
    scheduledDepartureSec: departureSec - delaySec,
    scheduledArrivalSec: arrivalSec - delaySec,
    departureDelaySec: delaySec,
    arrivalDelaySec: delaySec,
    stopCount: destinationStopIndex - originStopIndex + 1,
    realtime: true,
  };
}

function makeSession(nowMs: number, overrides: Partial<SyncSession> = {}): SyncSession {
  const sharedFrom19th = makeLeg("TRIP-YEL-2", "Antioch", "19TH", "WCRK", 10, 15, 65820, 66960, 300);
  const edwardApproach = makeLeg(
    "TRIP-YEL-1",
    "Pittsburg / Bay Point",
    "12TH",
    "MCAR",
    9,
    11,
    65100,
    65400,
    120,
  );
  const sharedFromMcar = makeLeg("TRIP-YEL-2", "Antioch", "MCAR", "WCRK", 11, 15, 66000, 66960, 300);

  return {
    code: "S3FQ3L",
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    expiresAtMs: nowMs + 4 * 3600_000,
    hostRiderId: "rider-1",
    isLocked: false,
    revision: 1,
    lastChangeSummary: null,
    riders: [
      {
        id: "rider-1",
        label: "Leon",
        origin: "19TH",
        joinedAtMs: nowMs,
        activeLegIndex: 0,
        progress: "WAITING",
        boardedTripId: null,
        departedLegTripId: null,
        previousBoardedTripId: null,
      },
      {
        id: "rider-2",
        label: "Edward",
        origin: "12TH",
        joinedAtMs: nowMs + 1000,
        activeLegIndex: 0,
        progress: "BOARDED",
        boardedTripId: "TRIP-YEL-1",
        departedLegTripId: null,
        previousBoardedTripId: null,
        earliestDepartureSec: 65100,
        skippedTripId: null,
        assumedMissedTripId: null,
        liveTrainStatus: {
          tripId: "TRIP-YEL-1",
          lineId: "yellow",
          headsign: "Pittsburg / Bay Point",
          status: "IN_TRANSIT",
          nextStationId: "WOAK",
          etaNextSec: 65000,
          delaySec: 120,
          stopIndex: 8,
        },
      },
    ],
    destination: "WCRK",
    padding: { minMinutes: 5, maxMinutes: 8 },
    status: "SYNC_OK",
    itinerary: {
      kind: "nexus-board",
      serviceDate: "20261204",
      meetStationId: "MCAR",
      sharedTripId: "TRIP-YEL-2",
      sharedLineId: "yellow",
      meetTimeSec: 66000,
      destination: "WCRK",
      arrivalSpreadSec: 600,
      totalWaitSec: 600,
      withinPadding: false,
      scoreSec: 1200,
      riders: [
        {
          riderId: "rider-1",
          origin: "19TH",
          approachLegs: [],
          approachTransfers: [],
          sharedLeg: sharedFrom19th,
          legs: [sharedFrom19th],
          transfers: [],
          departureSec: 65820,
          arrivalAtMeetSec: 66000,
          finalArrivalSec: 66960,
          meetWaitSec: 0,
          instructions: [],
        },
        {
          riderId: "rider-2",
          origin: "12TH",
          approachLegs: [edwardApproach],
          approachTransfers: [],
          sharedLeg: sharedFromMcar,
          legs: [edwardApproach, sharedFromMcar],
          transfers: [],
          departureSec: 65100,
          arrivalAtMeetSec: 65400,
          finalArrivalSec: 66960,
          meetWaitSec: 600,
          instructions: [],
        },
      ],
      request: {
        riders: [
          { id: "rider-1", origin: "19TH", earliestDepartureSec: 65000 },
          { id: "rider-2", origin: "12TH", earliestDepartureSec: 65100 },
        ],
        destination: "WCRK",
        serviceDate: "20261204",
        timeSec: 65000,
        padding: { minMinutes: 5, maxMinutes: 8 },
        maxTransfersPerRider: 2,
        searchWindowSec: 3600,
        fareCategory: "clipper",
        allowRelaxedPadding: true,
        includeBus: true,
      },
    },
    lastSnapshotVersion: 12,
    lastBreakReasons: [],
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("sync transition logging config", () => {
  it("resolves syncLogDir only for localhost dev unless explicitly overridden", () => {
    expect(loadConfig({ PORT: "4000" }).syncLogDir).toBe(path.resolve("logs", "sync"));
    expect(loadConfig({ RAW_LOG_DIR: "/tmp/custom" }).syncLogDir).toBe(
      path.resolve("/tmp/custom", "sync"),
    );
    expect(loadConfig({ RAW_LOG_DIR: "off" }).syncLogDir).toBeNull();
    expect(loadConfig({ NODE_ENV: "production" }).syncLogDir).toBeNull();
    expect(loadConfig({ VITEST: "true" }).syncLogDir).toBeNull();
    expect(loadConfig({ SYNC_LOG_DIR: "off" }).syncLogDir).toBeNull();
    expect(loadConfig({ SYNC_LOG_DIR: "OFF" }).syncLogDir).toBeNull();
    expect(
      loadConfig({
        RAW_LOG_DIR: "off",
        VITEST: "true",
        SYNC_LOG_DIR: "/tmp/sync-only",
      }).syncLogDir,
    ).toBe(path.resolve("/tmp/sync-only"));
  });

  it("hard-disables syncLogDir in production, hosted environments, or non-localhost CORS even if SYNC_LOG_DIR is set", () => {
    expect(
      loadConfig({
        NODE_ENV: "production",
        SYNC_LOG_DIR: "/tmp/sync-only",
      }).syncLogDir,
    ).toBeNull();
    expect(
      loadConfig({
        CORS_ORIGIN: "https://tidebound.org",
      }).syncLogDir,
    ).toBeNull();
    expect(
      loadConfig({
        CORS_ORIGIN: "https://tidebound.org",
        SYNC_LOG_DIR: "/tmp/sync-only",
      }).syncLogDir,
    ).toBeNull();
    expect(
      loadConfig({
        CORS_ORIGIN: "http://localhost:3100,http://127.0.0.1:3100",
      }).syncLogDir,
    ).toBe(path.resolve("logs", "sync"));
    expect(
      loadConfig({
        NF_SERVICE_ID: "svc-northflank-123",
        SYNC_LOG_DIR: "/tmp/sync-only",
      }).syncLogDir,
    ).toBeNull();
    expect(
      loadConfig({
        KUBERNETES_SERVICE_HOST: "10.96.0.1",
      }).syncLogDir,
    ).toBeNull();
    expect(
      loadConfig({
        DYNO: "web.1",
      }).syncLogDir,
    ).toBeNull();
  });
});

describe("FileSyncTransitionLogger", () => {
  it("appends redacted NDJSON transitions on create, bumped save, and delete while skipping no-op saves", async () => {
    const dir = makeTempDir();
    let nowMs = Date.UTC(2026, 11, 5, 2, 5, 0);
    const logger = new FileSyncTransitionLogger(dir);

    const store = new InMemorySessionStore({
      nowMs: () => nowMs,
      onTransition: (prev, next, op, ts) => logger.log(prev, next, op, ts),
    });

    const initial = makeSession(nowMs);
    store.create(initial);
    store.setRiderToken("S3FQ3L", "rider-1", "secret-token-leon");
    store.setRiderToken("S3FQ3L", "rider-2", "secret-token-edward");

    // No-op save (same revision and status) must be skipped
    nowMs += 5_000;
    store.save({ ...initial, updatedAtMs: nowMs });

    // Real transition with rider label in lastChangeSummary must redact labels
    nowMs += 10_000;
    store.save({
      ...initial,
      updatedAtMs: nowMs,
      revision: 2,
      status: "ADJUSTED",
      lastSnapshotVersion: 13,
      lastChangeSummary: "Edward boarded their transfer train while Leon waited",
    });

    nowMs += 10_000;
    store.delete("S3FQ3L");

    await logger.flush();

    const filePath = path.join(dir, "2026-12-05-S3FQ3L.ndjson");
    const raw = readFileSync(filePath, "utf8");
    expect(raw).not.toContain("Leon");
    expect(raw).not.toContain("Edward");
    expect(raw).not.toContain("secret-token");

    const lines = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(3);

    const [created, updated, deleted] = lines as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];

    expect(created.op).toBe("create");
    expect(created.code).toBe("S3FQ3L");
    expect(created.revision).toBe(1);
    expect(created.prevStatus).toBeNull();
    expect(created.status).toBe("SYNC_OK");
    expect(created.snapshotVersion).toBe(12);
    expect(created.summary).toBeNull();
    expect(created.summaryChanged).toBe(false);
    expect(created.destination).toBe("WCRK");
    expect(created.plan).toEqual({
      kind: "nexus-board",
      meetStationId: "MCAR",
      sharedTripId: "TRIP-YEL-2",
      meetTimeSec: 66000,
    });
    expect(created.riders).toEqual([
      {
        id: "rider-1",
        origin: "19TH",
        progress: "WAITING",
        activeLegIndex: 0,
        boardedTripId: null,
        departedLegTripId: null,
        previousBoardedTripId: null,
        earliestDepartureSec: undefined,
        skippedTripId: null,
        assumedMissedTripId: null,
        liveTrain: null,
        legs: [
          {
            tripId: "TRIP-YEL-2",
            originStationId: "19TH",
            destinationStationId: "WCRK",
            departureSec: 65820,
            arrivalSec: 66960,
          },
        ],
      },
      {
        id: "rider-2",
        origin: "12TH",
        progress: "BOARDED",
        activeLegIndex: 0,
        boardedTripId: "TRIP-YEL-1",
        departedLegTripId: null,
        previousBoardedTripId: null,
        earliestDepartureSec: 65100,
        skippedTripId: null,
        assumedMissedTripId: null,
        liveTrain: {
          tripId: "TRIP-YEL-1",
          status: "IN_TRANSIT",
          nextStationId: "WOAK",
          delaySec: 120,
          stopIndex: 8,
        },
        legs: [
          {
            tripId: "TRIP-YEL-1",
            originStationId: "12TH",
            destinationStationId: "MCAR",
            departureSec: 65100,
            arrivalSec: 65400,
          },
          {
            tripId: "TRIP-YEL-2",
            originStationId: "MCAR",
            destinationStationId: "WCRK",
            departureSec: 66000,
            arrivalSec: 66960,
          },
        ],
      },
    ]);

    expect(updated.op).toBe("save");
    expect(updated.revision).toBe(2);
    expect(updated.prevStatus).toBe("SYNC_OK");
    expect(updated.status).toBe("ADJUSTED");
    expect(updated.snapshotVersion).toBe(13);
    expect(updated.summary).toBe("rider-2 boarded their transfer train while rider-1 waited");
    expect(updated.summaryChanged).toBe(true);

    expect(deleted.op).toBe("delete");
    expect(deleted.prevStatus).toBe("ADJUSTED");
    expect(deleted.status).toBeNull();
  });

  it("redacts labels of previously kicked riders on subsequent saves and room deletion", async () => {
    const dir = makeTempDir();
    let nowMs = Date.UTC(2026, 11, 5, 3, 0, 0);
    const logger = new FileSyncTransitionLogger(dir);

    const store = new InMemorySessionStore({
      nowMs: () => nowMs,
      onTransition: (prev, next, op, ts) => logger.log(prev, next, op, ts),
    });

    const initial = makeSession(nowMs, { code: "KICK01" });
    store.create(initial);

    // Kick rider-2 ("Edward"): Edward leaves riders[], summary retains "Edward"
    nowMs += 5_000;
    const afterKick: SyncSession = {
      ...initial,
      updatedAtMs: nowMs,
      revision: 2,
      riders: [initial.riders[0]!],
      lastChangeSummary: "Removed Edward from this sync",
    };
    store.save(afterKick);

    // Next unrelated save where neither prev nor next has rider-2 in riders[]
    nowMs += 5_000;
    store.save({
      ...afterKick,
      updatedAtMs: nowMs,
      revision: 3,
      status: "ADJUSTED",
      lastChangeSummary: "Removed Edward from this sync",
    });

    nowMs += 5_000;
    store.delete("KICK01");

    await logger.flush();
    const raw = readFileSync(path.join(dir, "2026-12-05-KICK01.ndjson"), "utf8");
    expect(raw).not.toContain("Edward");
    expect(raw).not.toContain("Leon");
  });
});
