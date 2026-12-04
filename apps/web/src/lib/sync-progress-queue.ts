import { STORAGE_KEYS } from "@tidebound/bart-ui";

import type { SyncRiderProgressAction } from "./api";
import { getDefaultStorage } from "./sync-storage";

export const SYNC_PROGRESS_QUEUE_MAX_AGE_MS = 30 * 60_000;

export interface QueuedSyncProgress {
  code: string;
  riderId: string;
  action: SyncRiderProgressAction;
  tripId?: string;
  queuedAtMs: number;
}

export function readSyncProgressQueue(
  nowMs: number = Date.now(),
  storage: Storage | null = getDefaultStorage(),
): QueuedSyncProgress[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEYS.syncProgressQueue);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (item): item is QueuedSyncProgress =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof item.code === "string" &&
        typeof item.riderId === "string" &&
        typeof item.action === "string" &&
        typeof item.queuedAtMs === "number" &&
        nowMs - item.queuedAtMs <= SYNC_PROGRESS_QUEUE_MAX_AGE_MS,
    );
    if (valid.length !== parsed.length) {
      writeQueue(valid, storage);
    }
    return valid;
  } catch {
    return [];
  }
}

function writeQueue(items: QueuedSyncProgress[], storage: Storage | null): void {
  if (!storage) return;
  try {
    if (items.length === 0) {
      storage.removeItem(STORAGE_KEYS.syncProgressQueue);
    } else {
      storage.setItem(STORAGE_KEYS.syncProgressQueue, JSON.stringify(items));
    }
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

export function enqueueSyncProgress(
  entry: Omit<QueuedSyncProgress, "queuedAtMs"> & { queuedAtMs?: number },
  storage: Storage | null = getDefaultStorage(),
): QueuedSyncProgress[] {
  const now = entry.queuedAtMs ?? Date.now();
  const code = entry.code.trim().toUpperCase();
  const existing = readSyncProgressQueue(now, storage).filter(
    (item) => !(item.code === code && item.riderId === entry.riderId),
  );
  const next: QueuedSyncProgress[] = [
    ...existing,
    {
      code,
      riderId: entry.riderId,
      action: entry.action,
      ...(entry.tripId ? { tripId: entry.tripId } : {}),
      queuedAtMs: now,
    },
  ];
  writeQueue(next, storage);
  return next;
}

export function removeSyncProgressEntry(
  code: string,
  riderId: string,
  nowMs: number = Date.now(),
  storage: Storage | null = getDefaultStorage(),
  expectedQueuedAtMs?: number,
): QueuedSyncProgress[] {
  const upper = code.trim().toUpperCase();
  const next = readSyncProgressQueue(nowMs, storage).filter((item) => {
    if (item.code !== upper || item.riderId !== riderId) return true;
    if (expectedQueuedAtMs !== undefined && item.queuedAtMs !== expectedQueuedAtMs) return true;
    return false;
  });
  writeQueue(next, storage);
  return next;
}

export async function flushSyncProgressQueue(
  code: string,
  sendFn: (entry: QueuedSyncProgress) => Promise<"sent" | "drop" | "retry">,
  opts?: { nowMs?: number; storage?: Storage | null },
): Promise<number> {
  const now = opts?.nowMs ?? Date.now();
  const storage = opts?.storage === undefined ? getDefaultStorage() : opts.storage;
  const upper = code.trim().toUpperCase();
  const items = readSyncProgressQueue(now, storage).filter((item) => item.code === upper);
  let delivered = 0;

  for (const item of items) {
    const outcome = await sendFn(item);
    if (outcome === "sent" || outcome === "drop") {
      removeSyncProgressEntry(item.code, item.riderId, now, storage, item.queuedAtMs);
      if (outcome === "sent") delivered += 1;
    }
  }
  return delivered;
}
