// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { LiveDataProvider } from "@/lib/live-data";
import { PreferencesProvider } from "@/lib/preferences";
import { resetServerClockForTest } from "@/lib/server-clock";
import { readSyncProgressQueue } from "@/lib/sync-progress-queue";
import { writeStoredRiderCredentials } from "@/lib/sync-storage";
import type { SnapshotMeta, SyncSession } from "@/lib/types";
import { useSyncRoom } from "@/lib/use-sync-room";

const mockPush = vi.fn();
const mockGetSyncSession = vi.fn();
const mockSubmitSyncRiderProgress = vi.fn();
const mockCheckSyncAvailability = vi.fn();

type SocketListener = (...args: unknown[]) => void;

function createFakeSocket() {
  const listeners = new Map<string, Set<SocketListener>>();
  return {
    connected: false,
    on(event: string, cb: SocketListener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
      return this;
    },
    off(event: string, cb: SocketListener) {
      listeners.get(event)?.delete(cb);
      return this;
    },
    trigger(event: string, ...args: unknown[]) {
      if (event === "connect") this.connected = true;
      if (event === "disconnect") this.connected = false;
      for (const cb of listeners.get(event) ?? []) {
        cb(...args);
      }
    },
    clear() {
      listeners.clear();
      this.connected = false;
    },
  };
}

const fakeSocket = createFakeSocket();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => "/sync/K7P4M2",
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    fetchAlerts: vi.fn(async () => ({
      alerts: [],
      planned: [],
      snapshot: { version: 1, updatedAtMs: Date.now(), ageMs: 0, stale: false },
    })),
    fetchOverlay: vi.fn(async () => ({
      overlay: { updatedAtMs: Date.now(), trips: {} },
      snapshot: { version: 1, updatedAtMs: Date.now(), ageMs: 0, stale: false },
    })),
    getSyncSession: (...args: unknown[]) => mockGetSyncSession(...args),
    submitSyncRiderProgress: (...args: unknown[]) => mockSubmitSyncRiderProgress(...args),
    checkSyncAvailability: (...args: unknown[]) => mockCheckSyncAvailability(...args),
  };
});

vi.mock("@/lib/realtime", () => ({
  getRealtimeSocket: () => fakeSocket,
  subscribeSyncSession: () => () => {},
  subscribeTrain: () => () => {},
  normalizeSocketTrain: (raw: unknown) => raw,
}));

vi.mock("@/lib/push", () => ({
  detectPushEnvironment: () => "unsupported",
  getExistingPushEndpoint: async () => null,
  registerSyncPush: vi.fn(async () => false),
  unregisterSyncPush: vi.fn(async () => undefined),
}));

function installMatchMediaStub(): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function makeSnapshot(version = 1): SnapshotMeta {
  return {
    version,
    updatedAtMs: Date.now(),
    ageMs: 0,
    stale: false,
  };
}

function makeSession(overrides?: Partial<SyncSession>): SyncSession {
  const now = Date.now();
  return {
    code: "K7P4M2",
    createdAtMs: now - 60_000,
    updatedAtMs: now,
    expiresAtMs: now + 4 * 3600_000,
    hostRiderId: "rider-1",
    isLocked: false,
    revision: 1,
    riders: [
      {
        id: "rider-1",
        label: "Alex",
        origin: "ROCK",
        joinedAtMs: now - 60_000,
        progress: "BOARDING_PROMPT",
      },
    ],
    destination: "EMBR",
    padding: { minMinutes: 5, maxMinutes: 8 },
    status: "SYNC_OK",
    itinerary: null,
    lastSnapshotVersion: 1,
    lastBreakReasons: [],
    ...overrides,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  return (
    <PreferencesProvider>
      <LiveDataProvider>{children}</LiveDataProvider>
    </PreferencesProvider>
  );
}

describe("useSyncRoom offline progress queue", () => {
  const baseNowMs = 1_764_864_000_000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNowMs);
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetServerClockForTest();
    installMatchMediaStub();
    fakeSocket.clear();
    mockPush.mockReset();
    mockGetSyncSession.mockReset();
    mockSubmitSyncRiderProgress.mockReset();
    mockCheckSyncAvailability.mockReset();

    writeStoredRiderCredentials("K7P4M2", "rider-1", "token-1", baseNowMs + 4 * 3600_000, baseNowMs);
    mockGetSyncSession.mockResolvedValue({
      session: makeSession(),
      snapshot: makeSnapshot(1),
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetServerClockForTest();
    fakeSocket.clear();
  });

  it("queues offline BOARDED/ARRIVED actions and deduplicates concurrent online + socket connect replays", async () => {
    const { result } = renderHook(() => useSyncRoom("K7P4M2"), { wrapper });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.myRider?.id).toBe("rider-1");

    // BOARDED fails with an offline error -> queued in localStorage.
    mockSubmitSyncRiderProgress.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      await result.current.handleProgressAction("BOARDED", "T1");
    });

    expect(readSyncProgressQueue(Date.now())).toEqual([
      expect.objectContaining({
        code: "K7P4M2",
        riderId: "rider-1",
        action: "BOARDED",
        tripId: "T1",
      }),
    ]);

    // While replay is in-flight, both window "online" and socket "connect" fire concurrently.
    let resolveFlush!: (value: unknown) => void;
    mockSubmitSyncRiderProgress.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFlush = resolve;
        }),
    );

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      fakeSocket.trigger("connect");
      await flushMicrotasks();
    });

    expect(mockSubmitSyncRiderProgress).toHaveBeenCalledTimes(1);
    expect(mockSubmitSyncRiderProgress).toHaveBeenCalledWith("K7P4M2", "rider-1", "token-1", {
      action: "BOARDED",
      tripId: "T1",
    });

    const boardedSession = makeSession({
      revision: 2,
      riders: [
        {
          id: "rider-1",
          label: "Alex",
          origin: "ROCK",
          joinedAtMs: baseNowMs - 60_000,
          progress: "BOARDED",
        },
      ],
    });
    await act(async () => {
      resolveFlush({ session: boardedSession, snapshot: makeSnapshot(2) });
      await flushMicrotasks();
    });

    expect(readSyncProgressQueue(Date.now())).toEqual([]);
    expect(result.current.myRider?.progress).toBe("BOARDED");

    // ARRIVED fails with an offline error -> queued and flushed once on socket "connect".
    mockSubmitSyncRiderProgress.mockReset().mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      await result.current.handleProgressAction("ARRIVED");
    });
    expect(readSyncProgressQueue(Date.now())).toHaveLength(1);

    const arrivedSession = makeSession({
      revision: 3,
      riders: [
        {
          id: "rider-1",
          label: "Alex",
          origin: "ROCK",
          joinedAtMs: baseNowMs - 60_000,
          progress: "ARRIVED",
        },
      ],
    });
    mockSubmitSyncRiderProgress.mockReset().mockResolvedValueOnce({
      session: arrivedSession,
      snapshot: makeSnapshot(3),
    });

    await act(async () => {
      fakeSocket.trigger("connect");
      await flushMicrotasks();
    });

    expect(mockSubmitSyncRiderProgress).toHaveBeenCalledTimes(1);
    expect(mockSubmitSyncRiderProgress).toHaveBeenCalledWith("K7P4M2", "rider-1", "token-1", {
      action: "ARRIVED",
      tripId: undefined,
    });
    expect(readSyncProgressQueue(Date.now())).toEqual([]);
    expect(result.current.myRider?.progress).toBe("ARRIVED");
  });

  it("retries queued actions on 5xx/network failure and drops them cleanly on 4xx", async () => {
    const { result } = renderHook(() => useSyncRoom("K7P4M2"), { wrapper });

    await act(async () => {
      await flushMicrotasks();
    });

    // Queue BOARDED offline.
    mockSubmitSyncRiderProgress.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      await result.current.handleProgressAction("BOARDED", "T1");
    });
    expect(readSyncProgressQueue(Date.now())).toHaveLength(1);

    // First replay hits 503 ("retry") -> entry stays queued.
    mockSubmitSyncRiderProgress.mockReset().mockRejectedValueOnce(new ApiError(503, "Unavailable"));
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await flushMicrotasks();
    });
    expect(mockSubmitSyncRiderProgress).toHaveBeenCalledTimes(1);
    expect(readSyncProgressQueue(Date.now())).toHaveLength(1);

    // Next reconnect succeeds -> entry is flushed and cleared.
    mockSubmitSyncRiderProgress.mockReset().mockResolvedValueOnce({
      session: makeSession({ revision: 2 }),
      snapshot: makeSnapshot(2),
    });
    await act(async () => {
      fakeSocket.trigger("connect");
      await flushMicrotasks();
    });
    expect(mockSubmitSyncRiderProgress).toHaveBeenCalledTimes(1);
    expect(readSyncProgressQueue(Date.now())).toEqual([]);

    // Queue ARRIVED offline, then replay fails with 409 ("drop") -> removed cleanly.
    mockSubmitSyncRiderProgress.mockReset().mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      await result.current.handleProgressAction("ARRIVED");
    });
    expect(readSyncProgressQueue(Date.now())).toHaveLength(1);

    mockSubmitSyncRiderProgress.mockReset().mockRejectedValueOnce(new ApiError(409, "Conflict"));
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await flushMicrotasks();
    });
    expect(mockSubmitSyncRiderProgress).toHaveBeenCalledTimes(1);
    expect(readSyncProgressQueue(Date.now())).toEqual([]);

    // Subsequent reconnect does not re-send the dropped entry.
    await act(async () => {
      fakeSocket.trigger("connect");
      await flushMicrotasks();
    });
    expect(mockSubmitSyncRiderProgress).toHaveBeenCalledTimes(1);
  });
});
