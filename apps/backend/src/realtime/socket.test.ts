import { deriveTrainPositions, EMPTY_OVERLAY, serviceClockToEpochSec } from "@tidebound/bart-math";
import { io as createClient, type Socket } from "socket.io-client";
import { describe, expect, it } from "vitest";

import { loadConfig } from "../config";
import { createBackendServer } from "../server";
import { getStaticData } from "../static-data";
import { findActiveWeekday } from "../test-helpers";

function waitForEvent<T>(socket: Socket, event: string, timeoutMs = 4_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    const handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

function waitForConnect(socket: Socket, timeoutMs = 4_000): Promise<void> {
  if (socket.connected) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Socket connect timeout")), timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("connect_error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("socket.io realtime sync & train tracking", () => {
  const staticData = getStaticData();
  const serviceDate = findActiveWeekday(staticData);
  const nowSec = 8 * 3600 + 30 * 60;
  const baseEpochMs = serviceClockToEpochSec({ serviceDate, timeSec: nowSec }) * 1000;

  it("delivers PLANNED, ADJUSTED, and BROKEN sync updates to two clients plus train:position pushes", async () => {
    let currentMs = baseEpochMs;
    const server = createBackendServer({
      config: loadConfig({ PORT: "0", RAW_LOG_DIR: "off" }),
      staticData,
      nowMs: () => currentMs,
      enablePoller: false,
    });

    const boundPort = await server.start(0);
    const baseUrl = `http://127.0.0.1:${boundPort}`;
    let c1: Socket | undefined;
    let c2: Socket | undefined;

    try {
      // 1. Create & join sync session via REST (ROCK + 19TH -> EMBR)
      const createRes = await fetch(`${baseUrl}/v1/sync`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: "ROCK", destination: "EMBR" }),
      });
      const { session, riderToken } = (await createRes.json()) as {
        session: { code: string };
        riderToken: string;
      };
      const code = session.code;

      await fetch(`${baseUrl}/v1/sync/${code}/join`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: "19TH" }),
      });

      // 2. Connect two socket.io clients and subscribe both to the sync room
      c1 = createClient(baseUrl, { transports: ["websocket"] });
      c2 = createClient(baseUrl, { transports: ["websocket"] });
      await Promise.all([waitForConnect(c1), waitForConnect(c2)]);

      const state1P = waitForEvent<{ session: { code: string } }>(c1, "sync:state");
      const state2P = waitForEvent<{ session: { code: string } }>(c2, "sync:state");
      c1.emit("sync:subscribe", { code });
      c2.emit("sync:subscribe", { code });
      const [state1, state2] = await Promise.all([state1P, state2P]);
      expect(state1.session.code).toBe(code);
      expect(state2.session.code).toBe(code);

      // 3. Plan sync via REST -> both clients receive PLANNED broadcast
      const planned1P = waitForEvent<{
        event: string;
        itinerary: { sharedTripId: string; kind: string };
      }>(c1, "sync:update");
      const planned2P = waitForEvent<{
        event: string;
        itinerary: { sharedTripId: string; kind: string };
      }>(c2, "sync:update");

      const planRes = await fetch(`${baseUrl}/v1/sync/${code}/plan`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-rider-token": riderToken },
        body: JSON.stringify({}),
      });
      expect(planRes.status).toBe(200);

      const [planned1, planned2] = await Promise.all([planned1P, planned2P]);
      expect(planned1.event).toBe("PLANNED");
      expect(planned2.event).toBe("PLANNED");
      const sharedTripId = planned1.itinerary.sharedTripId;
      expect(sharedTripId).toBeTruthy();
      expect(planned2.itinerary.sharedTripId).toBe(sharedTripId);

      // 4. Simulate an unrelated ETD poll (same overlay reference) -> must NOT emit or reset state
      server.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        etdUpdatedAtMs: currentMs,
      }));

      // Simulate a 2-minute delay in SnapshotStore -> both clients receive ADJUSTED
      const adj1P = waitForEvent<{
        event: string;
        planChanged: boolean;
        maxTimeShiftSec: number;
      }>(c1, "sync:update");
      const adj2P = waitForEvent<{
        event: string;
        planChanged: boolean;
        maxTimeShiftSec: number;
      }>(c2, "sync:update");

      currentMs += 10_000;
      server.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        updatedAtMs: currentMs,
        overlay: {
          updatedAtMs: currentMs,
          trips: {
            [sharedTripId]: { tripId: sharedTripId, serviceDate, delaySec: 120 },
          },
        },
      }));

      const [adj1, adj2] = await Promise.all([adj1P, adj2P]);
      expect(adj1.event).toBe("ADJUSTED");
      expect(adj2.event).toBe("ADJUSTED");
      expect(adj1.maxTimeShiftSec).toBe(120);

      // 5. Simulate trip cancellation -> both clients receive BROKEN with replacement itinerary
      const brk1P = waitForEvent<{
        event: string;
        reasons: Array<{ kind: string }>;
        itinerary: { sharedTripId: string } | null;
      }>(c1, "sync:update");
      const brk2P = waitForEvent<{
        event: string;
        reasons: Array<{ kind: string }>;
        itinerary: { sharedTripId: string } | null;
      }>(c2, "sync:update");

      currentMs += 10_000;
      server.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        updatedAtMs: currentMs,
        overlay: {
          updatedAtMs: currentMs,
          trips: {
            [sharedTripId]: { tripId: sharedTripId, serviceDate, canceled: true },
          },
        },
      }));

      const [brk1, brk2] = await Promise.all([brk1P, brk2P]);
      expect(brk1.event).toBe("BROKEN");
      expect(brk2.event).toBe("BROKEN");
      expect(brk1.reasons[0]?.kind).toBe("TRIP_CANCELED");
      expect(brk1.itinerary?.sharedTripId).toBeTruthy();
      expect(brk1.itinerary?.sharedTripId).not.toBe(sharedTripId);

      // Once BROKEN, subsequent snapshot updates must not re-broadcast BROKEN every poll
      let extraSyncUpdates = 0;
      c1.on("sync:update", () => {
        extraSyncUpdates++;
      });

      // 6. Subscribe c1 to follow an active train and verify live position push on snapshot update
      const activeTrains = deriveTrainPositions(staticData, EMPTY_OVERLAY, new Date(currentMs));
      const followedTripId = activeTrains[0]!.tripId;

      const initPosP = waitForEvent<{
        tripId: string;
        train: {
          delaySec: number;
          upcomingStops: Array<{ stationId: string; delaySec: number }>;
        } | null;
      }>(c1, "train:position");
      c1.emit("train:subscribe", { tripId: followedTripId });
      const initPos = await initPosP;
      expect(initPos.tripId).toBe(followedTripId);
      expect(initPos.train?.delaySec).toBe(0);
      expect(initPos.train?.upcomingStops.length).toBeGreaterThan(0);

      const nextPosP = waitForEvent<{
        tripId: string;
        train: {
          delaySec: number;
          upcomingStops: Array<{ stationId: string; delaySec: number }>;
        } | null;
      }>(c1, "train:position");
      currentMs += 10_000;
      server.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        updatedAtMs: currentMs,
        overlay: {
          updatedAtMs: currentMs,
          trips: {
            ...cur.overlay.trips,
            [followedTripId]: { tripId: followedTripId, serviceDate, delaySec: 180 },
          },
        },
      }));
      const nextPos = await nextPosP;
      expect(nextPos.tripId).toBe(followedTripId);
      expect(nextPos.train?.delaySec).toBe(180);
      expect(nextPos.train?.upcomingStops[0]?.delaySec).toBe(180);
      expect(extraSyncUpdates).toBe(0);

      // Verify REST GET /v1/sync/:code preserves brokenReplacementItinerary across page refreshes
      const brokenRes = await fetch(`${baseUrl}/v1/sync/${code}`);
      expect(brokenRes.status).toBe(200);
      const brokenBody = (await brokenRes.json()) as {
        session: { status: string; brokenReplacementItinerary: { sharedTripId: string } | null };
      };
      expect(brokenBody.session.status).toBe("BROKEN");
      expect(brokenBody.session.brokenReplacementItinerary?.sharedTripId).toBe(
        brk1.itinerary?.sharedTripId,
      );
    } finally {
      c1?.disconnect();
      c2?.disconnect();
      await server.close();
    }
  });

  it("emits heldSec and heldSinceMs on train:position when a subscribed train stalls", async () => {
    let currentMs = baseEpochMs;
    const server = createBackendServer({
      config: loadConfig({ PORT: "0", RAW_LOG_DIR: "off" }),
      staticData,
      nowMs: () => currentMs,
      enablePoller: false,
    });

    let client: Socket | undefined;
    try {
      const port = await server.start(0);
      const candidate = deriveTrainPositions(staticData, EMPTY_OVERLAY, new Date(currentMs)).find(
        (t) => t.status === "IN_TRANSIT" && t.etaNextSec >= 180 && t.lineId !== "grey",
      )!;
      expect(candidate).toBeDefined();

      const t0 = currentMs;
      server.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        updatedAtMs: currentMs,
        tripUpdatesUpdatedAtMs: currentMs,
        overlay: {
          updatedAtMs: currentMs,
          trips: { [candidate.tripId]: { tripId: candidate.tripId, serviceDate, delaySec: 0 } },
        },
      }));

      client = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
      await waitForConnect(client);

      const initPosP = waitForEvent<{
        tripId: string;
        train: { heldSec?: number; heldSinceMs?: number } | null;
      }>(client, "train:position");
      client.emit("train:subscribe", { tripId: candidate.tripId });
      const initPos = await initPosP;
      expect(initPos.train?.heldSec).toBeUndefined();

      const heldPosP = waitForEvent<{
        tripId: string;
        train: { heldSec?: number; heldSinceMs?: number } | null;
      }>(client, "train:position");
      currentMs += 300_000;
      server.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        updatedAtMs: currentMs,
        tripUpdatesUpdatedAtMs: currentMs,
        overlay: {
          updatedAtMs: currentMs,
          trips: { [candidate.tripId]: { tripId: candidate.tripId, serviceDate, delaySec: 300 } },
        },
      }));

      const heldPos = await heldPosP;
      expect(heldPos.tripId).toBe(candidate.tripId);
      expect(heldPos.train?.heldSec).toBe(300);
      expect(heldPos.train?.heldSinceMs).toBe(t0);
    } finally {
      client?.disconnect();
      await server.close();
    }
  });

  it("broadcasts RIDER_JOINED, RIDER_KICKED, and ROOM_ENDED updates to connected clients", async () => {
    const server = createBackendServer({
      config: loadConfig({ PORT: "0", RAW_LOG_DIR: "off" }),
      staticData,
      nowMs: () => baseEpochMs,
      enablePoller: false,
    });
    const boundPort = await server.start(0);
    const baseUrl = `http://127.0.0.1:${boundPort}`;
    let c1: Socket | undefined;
    try {
      const created = (await (
        await fetch(`${baseUrl}/v1/sync`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ origin: "ROCK", destination: "EMBR", label: "Host" }),
        })
      ).json()) as { session: { code: string }; riderToken: string };
      const code = created.session.code;

      c1 = createClient(baseUrl, { transports: ["websocket"] });
      await waitForConnect(c1);
      const initState = waitForEvent<{ session: { code: string } }>(c1, "sync:state");
      c1.emit("sync:subscribe", { code });
      await initState;

      const joinedP = waitForEvent<{ event: string; session: { riders: unknown[] } }>(
        c1,
        "sync:update",
      );
      await fetch(`${baseUrl}/v1/sync/${code}/join`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: "19TH", label: "Guest" }),
      });
      const joinedEvt = await joinedP;
      expect(joinedEvt.event).toBe("RIDER_JOINED");
      expect(joinedEvt.session.riders).toHaveLength(2);

      const kickedP = waitForEvent<{ event: string; kickedRiderId?: string }>(c1, "sync:update");
      await fetch(`${baseUrl}/v1/sync/${code}/riders/rider-2`, {
        method: "DELETE",
        headers: { "x-rider-token": created.riderToken },
      });
      const kickedEvt = await kickedP;
      expect(kickedEvt.event).toBe("RIDER_KICKED");
      expect(kickedEvt.kickedRiderId).toBe("rider-2");

      const endedP = waitForEvent<{ event: string }>(c1, "sync:update");
      await fetch(`${baseUrl}/v1/sync/${code}`, {
        method: "DELETE",
        headers: { "x-rider-token": created.riderToken },
      });
      const endedEvt = await endedP;
      expect(endedEvt.event).toBe("ROOM_ENDED");
    } finally {
      c1?.disconnect();
      await server.close();
    }
  });
});
