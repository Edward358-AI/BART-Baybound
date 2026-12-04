import { describe, expect, it, vi } from "vitest";

import { computeAppBadgeCount, syncAppBadge } from "./app-badge";
import type { ServiceAlert, StopAlarm } from "./types";

function makeAlert(id: string, source: "gtfs-rt" | "elevator" = "gtfs-rt"): ServiceAlert {
  return {
    id,
    source,
    header: `Alert ${id}`,
    description: "",
    activePeriods: [],
    affectedLineIds: ["RED"],
    affectedStationIds: [],
  };
}

function makeAlarm(id: string, state: StopAlarm["state"]): StopAlarm {
  return {
    id,
    tripId: "trip-1",
    lineId: "RED",
    headsign: "Richmond",
    stationId: "POWL",
    leadMinutes: 2,
    arrivalSec: 36000,
    delaySec: 0,
    alarmSec: 35880,
    createdAtMs: 1000,
    state,
  };
}

describe("computeAppBadgeCount", () => {
  it("counts unread GTFS-RT advisories and fired stop alarms, ignoring elevators and dismissed items", () => {
    const count = computeAppBadgeCount({
      alerts: [makeAlert("a1", "gtfs-rt"), makeAlert("a2", "gtfs-rt"), makeAlert("e1", "elevator")],
      dismissedAlerts: ["a1"],
      stopAlarms: [makeAlarm("s1", "ARMED"), makeAlarm("s2", "FIRED"), makeAlarm("s3", "CANCELED")],
    });
    expect(count).toBe(2);
  });

  it("returns 0 when all advisories are dismissed and no stop alarm has fired", () => {
    const count = computeAppBadgeCount({
      alerts: [makeAlert("a1", "gtfs-rt")],
      dismissedAlerts: ["a1"],
      stopAlarms: [makeAlarm("s1", "ARMED")],
    });
    expect(count).toBe(0);
  });
});

describe("syncAppBadge", () => {
  it("calls setAppBadge for positive counts and clearAppBadge for zero", async () => {
    const setAppBadge = vi.fn().mockResolvedValue(undefined);
    const clearAppBadge = vi.fn().mockResolvedValue(undefined);

    await syncAppBadge({ setAppBadge, clearAppBadge }, 3);
    expect(setAppBadge).toHaveBeenCalledWith(3);
    expect(clearAppBadge).not.toHaveBeenCalled();

    await syncAppBadge({ setAppBadge, clearAppBadge }, 0);
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
  });

  it("swallows rejections and ignores navigators without the Badging API", async () => {
    await expect(syncAppBadge(undefined, 2)).resolves.toBeUndefined();
    await expect(
      syncAppBadge(
        {
          setAppBadge: vi.fn().mockRejectedValue(new Error("NotAllowedError")),
          clearAppBadge: vi.fn().mockRejectedValue(new Error("NotAllowedError")),
        },
        1,
      ),
    ).resolves.toBeUndefined();
  });
});
