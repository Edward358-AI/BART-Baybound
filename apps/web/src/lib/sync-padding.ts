import type { SyncPadding } from "@tidebound/bart-math";

export const SYNC_PADDING_MIN_LIMIT = 0;
export const SYNC_PADDING_MIN_CAP = 30;
export const SYNC_PADDING_MAX_LIMIT = 1;
export const SYNC_PADDING_MAX_CAP = 60;

/**
 * Clamps and reconciles a Train Sync buffer range so `0 <= minMinutes <= maxMinutes`
 * and `1 <= maxMinutes <= 60` (matching backend `paddingSchema`).
 */
export function clampSyncPadding(
  nextMin: number,
  nextMax: number,
  changed: "min" | "max",
): SyncPadding {
  let minMinutes = Math.round(
    Math.max(SYNC_PADDING_MIN_LIMIT, Math.min(SYNC_PADDING_MIN_CAP, nextMin)),
  );
  let maxMinutes = Math.round(
    Math.max(SYNC_PADDING_MAX_LIMIT, Math.min(SYNC_PADDING_MAX_CAP, nextMax)),
  );

  if (changed === "min" && minMinutes > maxMinutes) {
    maxMinutes = Math.max(SYNC_PADDING_MAX_LIMIT, Math.min(SYNC_PADDING_MAX_CAP, minMinutes));
  } else if (changed === "max" && maxMinutes < minMinutes) {
    minMinutes = Math.min(SYNC_PADDING_MIN_CAP, maxMinutes);
  }

  return { minMinutes, maxMinutes };
}
