import type { StationId } from "@tidebound/bart-data";
import { STORAGE_KEYS } from "@tidebound/bart-ui";

/** Picks a random station ID from a list (post-mount to avoid SSR hydration mismatches). */
export function pickRandomStationId(
  stationIds: readonly StationId[],
  rng: () => number = Math.random,
): StationId | null {
  if (stationIds.length === 0) return null;
  const raw = rng();
  const clamped = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999999999) : 0;
  const index = Math.floor(clamped * stationIds.length);
  return stationIds[index] ?? stationIds[0] ?? null;
}

/** Clamps a station carousel index into `[0, max(0, total - 1)]`. */
export function clampCarouselIndex(index: number, total: number): number {
  if (total <= 0 || !Number.isFinite(index)) return 0;
  const int = Math.trunc(index);
  return Math.min(Math.max(int, 0), total - 1);
}

/** Steps a station carousel index forward (`1`) or backward (`-1`), wrapping at both ends. */
export function stepCarouselIndex(current: number, delta: -1 | 1, total: number): number {
  if (total <= 1) return 0;
  const normalized = clampCarouselIndex(current, total);
  return (normalized + delta + total) % total;
}

/**
 * Resolves a touch drag delta into a carousel step (`1` next, `-1` previous, `0` ignore).
 * Horizontal motion must exceed `thresholdPx` and strictly dominate vertical scroll travel.
 */
export function resolveSwipeDelta(dx: number, dy: number, thresholdPx = 40): -1 | 0 | 1 {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return 0;
  if (Math.abs(dx) < thresholdPx) return 0;
  if (Math.abs(dy) >= Math.abs(dx)) return 0;
  return dx < 0 ? 1 : -1;
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readShowHomeFeatures(storage: Storage | null = defaultStorage()): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(STORAGE_KEYS.showHomeFeatures);
    if (raw === "0" || raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function writeShowHomeFeatures(
  show: boolean,
  storage: Storage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEYS.showHomeFeatures, show ? "1" : "0");
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}
