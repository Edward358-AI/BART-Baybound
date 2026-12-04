import { afterEach, describe, expect, it } from "vitest";

import {
  enqueueSyncProgress,
  flushSyncProgressQueue,
  readSyncProgressQueue,
  SYNC_PROGRESS_QUEUE_MAX_AGE_MS,
} from "./sync-progress-queue";

function makeMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe("sync-progress-queue", () => {
  afterEach(() => {
    // nothing global mutated
  });

  it("deduplicates repeated same-rider taps, expires stale items, and flushes on reconnect", async () => {
    const storage = makeMemoryStorage();
    enqueueSyncProgress(
      { code: "abc123", riderId: "r1", action: "BOARDED", queuedAtMs: 1_000 },
      storage,
    );
    enqueueSyncProgress(
      { code: "ABC123", riderId: "r1", action: "ARRIVED", queuedAtMs: 2_000 },
      storage,
    );
    enqueueSyncProgress(
      { code: "OTHER1", riderId: "r2", action: "MISSED", queuedAtMs: 2_000 },
      storage,
    );

    const queued = readSyncProgressQueue(3_000, storage);
    expect(queued).toHaveLength(2);
    expect(queued.find((i) => i.code === "ABC123")?.action).toBe("ARRIVED");

    const delivered: string[] = [];
    const sentCount = await flushSyncProgressQueue(
      "ABC123",
      async (entry) => {
        delivered.push(`${entry.code}:${entry.action}`);
        return "sent";
      },
      { nowMs: 4_000, storage },
    );
    expect(sentCount).toBe(1);
    expect(delivered).toEqual(["ABC123:ARRIVED"]);
    expect(readSyncProgressQueue(4_000, storage)).toHaveLength(1);

    // Retry keeps entry intact
    const retryCount = await flushSyncProgressQueue("OTHER1", async () => "retry", {
      nowMs: 5_000,
      storage,
    });
    expect(retryCount).toBe(0);
    expect(readSyncProgressQueue(5_000, storage)).toHaveLength(1);

    // Entries older than 30 min are dropped automatically
    expect(readSyncProgressQueue(5_000 + SYNC_PROGRESS_QUEUE_MAX_AGE_MS + 1, storage)).toHaveLength(
      0,
    );
  });
});
