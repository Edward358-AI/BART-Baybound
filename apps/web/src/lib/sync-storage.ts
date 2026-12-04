import { STORAGE_KEYS } from "@tidebound/bart-ui";

export interface ActiveSyncRecord {
  code: string;
  expiresAtMs: number;
}

export function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readActiveSync(
  nowMs: number = Date.now(),
  storage: Storage | null = getDefaultStorage(),
): ActiveSyncRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEYS.activeSync);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const rec = parsed as { code?: unknown; expiresAtMs?: unknown };
    const code = typeof rec.code === "string" ? rec.code.trim().toUpperCase() : "";
    const expiresAtMs = rec.expiresAtMs;
    if (!code || typeof expiresAtMs !== "number" || !Number.isFinite(expiresAtMs)) {
      return null;
    }
    if (expiresAtMs <= nowMs) {
      storage.removeItem(STORAGE_KEYS.activeSync);
      return null;
    }
    return { code, expiresAtMs };
  } catch {
    return null;
  }
}

export function writeActiveSync(
  code: string,
  expiresAtMs: number,
  storage: Storage | null = getDefaultStorage(),
): ActiveSyncRecord {
  const record: ActiveSyncRecord = {
    code: code.trim().toUpperCase(),
    expiresAtMs,
  };
  if (storage) {
    try {
      storage.setItem(STORAGE_KEYS.activeSync, JSON.stringify(record));
    } catch {
      // Ignore storage failures
    }
  }
  return record;
}

export function clearActiveSyncStorage(
  code?: string,
  storage: Storage | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    if (code !== undefined) {
      const normalized = code.trim().toUpperCase();
      const raw = storage.getItem(STORAGE_KEYS.activeSync);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { code?: unknown } | null;
      const storedCode = typeof parsed?.code === "string" ? parsed.code.trim().toUpperCase() : "";
      if (storedCode !== normalized) return;
    }
    storage.removeItem(STORAGE_KEYS.activeSync);
  } catch {
    // Ignore storage failures
  }
}

function readMap(): Record<string, string> {
  try {
    return JSON.parse(window.localStorage.getItem(STORAGE_KEYS.syncRiders) ?? "{}") as Record<
      string,
      string
    >;
  } catch {
    return {};
  }
}

export function readStoredRiderId(code: string): string | null {
  return readMap()[code.trim().toUpperCase()] ?? null;
}

export function writeStoredRiderId(code: string, riderId: string): void {
  try {
    const stored = readMap();
    stored[code.trim().toUpperCase()] = riderId;
    window.localStorage.setItem(STORAGE_KEYS.syncRiders, JSON.stringify(stored));
  } catch {
    // Ignore storage failures
  }
}

export function clearStoredRiderId(code: string): void {
  try {
    const stored = readMap();
    delete stored[code.trim().toUpperCase()];
    window.localStorage.setItem(STORAGE_KEYS.syncRiders, JSON.stringify(stored));
  } catch {
    // Ignore storage failures
  }
}
