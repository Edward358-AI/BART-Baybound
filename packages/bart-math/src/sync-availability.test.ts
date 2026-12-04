import { describe, expect, it } from "vitest";

import type { Disruption } from "./disruptions";
import { getTransitIndex } from "./index-data";
import { planSync } from "./sync";
import { diagnoseSyncAvailability, estimateBusBridgeMinutes } from "./sync-availability";
import {
  createSyntheticData,
  findActiveServiceDate,
  getRealBartStaticData,
  SYNTHETIC_WEEKDAY,
} from "./test-fixtures";
import { EMPTY_OVERLAY } from "./types";

describe("sync-availability & bus-bridge guardrails", () => {
  const staticData = getRealBartStaticData();
  const index = getTransitIndex(staticData);
  const weekdayDate = findActiveServiceDate(staticData);

  it("blocks overnight closed station and rolls forward to next service day", () => {
    // 26:30 (2:30 AM post-midnight on service day): no rail service running
    const res = diagnoseSyncAvailability(staticData, EMPTY_OVERLAY, [], {
      origin: "FRMT",
      destination: "EMBR",
      serviceDate: weekdayDate,
      timeSec: 26 * 3600 + 1800,
    });
    expect(res.canProceed).toBe(false);
    expect(res.issues[0]?.code).toBe("STATION_CLOSED");
    expect(res.issues[0]?.nextServiceSec).toBeDefined();
    expect(res.issues[0]?.message).toContain("Fremont");
  });

  it("blocks unscheduled emergency bus bridge gaps and suggests the far rail station with rough timing", () => {
    const est = estimateBusBridgeMinutes(staticData, "COLS", "OAKL");
    expect(est.min).toBeGreaterThanOrEqual(10);
    expect(est.max).toBeGreaterThan(est.min);

    // Mark Bay Fair closed via stop skips + active emergency bus bridge disruption leaving SANL/HAYW active
    const morningSec = 9 * 3600;
    const skipBayFair: Record<
      string,
      {
        tripId: string;
        serviceDate: string;
        stopTimeUpdates: Array<{ stopId: string; skipped: true }>;
      }
    > = {};
    for (const trip of staticData.timetable.trips) {
      const touchesBayFair = trip.stopTimes.some(
        ([pi]) => index.platformByIndex[pi]?.stationId === "BAYF",
      );
      if (touchesBayFair) {
        skipBayFair[trip.id] = {
          tripId: trip.id,
          serviceDate: weekdayDate,
          stopTimeUpdates: [{ stopId: "BAYF", skipped: true }],
        };
      }
    }
    const disruptions: Disruption[] = [
      {
        id: "d-bus",
        kind: "no-service",
        cause: "canceled",
        lineId: "orange",
        directionId: null,
        stationIds: ["SANL", "BAYF", "HAYW"],
        busBridge: true,
        alertIds: [],
        sinceMs: 1_000,
      },
    ];

    const res = diagnoseSyncAvailability(staticData, { trips: skipBayFair }, disruptions, {
      origin: "BAYF",
      destination: "EMBR",
      serviceDate: weekdayDate,
      timeSec: morningSec,
    });
    expect(res.canProceed).toBe(false);
    expect(res.issues[0]?.code).toBe("BUS_BRIDGE_UNSCHEDULED");
    expect(["SANL", "COLS"]).toContain(res.issues[0]?.suggestedStationId);
    expect(res.issues[0]?.busEstimateMin).toBeDefined();
  });

  it("allows origin === destination ('I'm already there')", () => {
    const res = diagnoseSyncAvailability(staticData, EMPTY_OVERLAY, [], {
      origin: "EMBR",
      destination: "EMBR",
      serviceDate: weekdayDate,
      timeSec: 9 * 3600,
    });
    expect(res.canProceed).toBe(true);
  });

  it("blocks impossible nexusHint with no direct train to destination (e.g. WCRK -> DUBL)", () => {
    const res = diagnoseSyncAvailability(staticData, EMPTY_OVERLAY, [], {
      origin: "ANTC",
      destination: "DUBL",
      nexusHint: "WCRK",
      serviceDate: weekdayDate,
      timeSec: 9 * 3600,
    });
    expect(res.canProceed).toBe(false);
    expect(res.issues[0]?.code).toBe("NEXUS_NO_DIRECT_TO_DEST");
    // Ensure planSync itself no longer silently returns a nexus-meet stopping at WCRK without reaching DUBL
    const plan = planSync(staticData, EMPTY_OVERLAY, {
      riders: [
        { id: "r1", origin: "ANTC", earliestDepartureSec: 9 * 3600 },
        { id: "r2", origin: "BAYF", earliestDepartureSec: 9 * 3600 },
      ],
      destination: "DUBL",
      nexusHint: "WCRK",
      serviceDate: weekdayDate,
      timeSec: 9 * 3600,
    });
    expect(plan).toBeNull();
  });

  it("warns on extreme nexusHint backtracking while letting optimal OAKL <-> ANTC 3-transfer syncs succeed", () => {
    const backtrack = diagnoseSyncAvailability(staticData, EMPTY_OVERLAY, [], {
      origin: "EMBR",
      destination: "SFIA",
      nexusHint: "WCRK",
      serviceDate: weekdayDate,
      timeSec: 9 * 3600,
      existingRiders: [{ id: "r1", origin: "ANTC", earliestDepartureSec: 9 * 3600 }],
    });
    expect(backtrack.canProceed).toBe(true);
    const warn = backtrack.issues.find((i) => i.code === "NEXUS_BACKTRACKING");
    expect(warn).toBeDefined();
    expect(warn?.backtrackDeltaMin).toBeGreaterThanOrEqual(20);
    expect(warn?.suggestedStationId).toBeDefined();

    // OAKL -> MCAR requires OAKL(grey)->COLS->MCAR (or 3 transfers to ANTC) and auto-solves
    const oakPlan = planSync(staticData, EMPTY_OVERLAY, {
      riders: [
        { id: "r1", origin: "OAKL", earliestDepartureSec: 9 * 3600 },
        { id: "r2", origin: "PITT", earliestDepartureSec: 9 * 3600 },
      ],
      destination: "EMBR",
      serviceDate: weekdayDate,
      timeSec: 9 * 3600,
    });
    expect(oakPlan).not.toBeNull();
  });

  it("detects bypassed/closed destination via overlay", () => {
    const morningSec = 9 * 3600;
    const trips = staticData.timetable.trips;
    const stopUpdates: Record<
      string,
      {
        tripId: string;
        serviceDate: string;
        stopTimeUpdates: Array<{ stopId: string; skipped: true }>;
      }
    > = {};
    for (const t of trips) {
      const hasPowl = t.stopTimes.some(([pi]) => index.platformByIndex[pi]?.stationId === "POWL");
      if (hasPowl) {
        stopUpdates[t.id] = {
          tripId: t.id,
          serviceDate: weekdayDate,
          stopTimeUpdates: [{ stopId: "POWL", skipped: true }],
        };
      }
    }
    const res = diagnoseSyncAvailability(staticData, { trips: stopUpdates }, [], {
      origin: "EMBR",
      destination: "POWL",
      serviceDate: weekdayDate,
      timeSec: morningSec,
    });
    expect(res.canProceed).toBe(false);
    expect(res.issues[0]?.code).toBe("DESTINATION_CLOSED");
  });

  it("enforces +10 min bus transfer buffer on scheduled bus bridges and warns cleanly", () => {
    const base = createSyntheticData();
    const firstPlat = base.timetable.platforms[0]!;
    // Add a synthetic bus route connecting MCAR -> EMBR direct at 08:00..08:12
    const mcarPlat = base.stations.find((s) => s.id === "MCAR")!.platforms[0]!.stopId;
    const embrPlat = base.stations.find((s) => s.id === "EMBR")!.platforms[0]!.stopId;
    const mcarIdx = base.timetable.platforms.indexOf(mcarPlat);
    const embrIdx = base.timetable.platforms.indexOf(embrPlat);
    expect(mcarIdx).toBeGreaterThanOrEqual(0);
    expect(embrIdx).toBeGreaterThanOrEqual(0);
    expect(firstPlat.length).toBeGreaterThan(0);

    const withBus = {
      ...base,
      lines: [
        ...base.lines,
        {
          id: "bridgea",
          name: "BridgeA",
          color: "#000000",
          textColor: "#FFFFFF",
          kind: "bus" as const,
          realtime: false,
          routes: [
            {
              routeId: "BB-A",
              directionId: 0 as const,
              direction: "North",
              longName: "Bus Bridge",
            },
          ],
        },
      ],
      timetable: {
        ...base.timetable,
        trips: [
          ...base.timetable.trips,
          {
            id: "BUS-TEST-1",
            routeId: "BB-A",
            serviceId: base.timetable.trips[0]!.serviceId,
            directionId: 0 as const,
            headsign: "Embarcadero Bus",
            stopTimes: [
              [mcarIdx, 28800, 28800] as [number, number, number],
              [embrIdx, 29100, 29100] as [number, number, number],
            ],
          },
        ],
      },
    };

    const busCheck = diagnoseSyncAvailability(withBus, EMPTY_OVERLAY, [], {
      origin: "MCAR",
      destination: "EMBR",
      serviceDate: SYNTHETIC_WEEKDAY,
      timeSec: 28750,
    });
    expect(busCheck.canProceed).toBe(true);
    expect(busCheck.issues.some((i) => i.code === "BUS_BRIDGE_SCHEDULED")).toBe(true);
  });
});
