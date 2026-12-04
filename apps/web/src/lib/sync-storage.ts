import { STORAGE_KEYS } from "@tidebound/bart-ui";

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
