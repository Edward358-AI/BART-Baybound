"use client";

import type { StationId } from "@tidebound/bart-data";
import type { SyncAvailabilityResult } from "@tidebound/bart-math";
import { useEffect, useState } from "react";

import { checkSyncAvailability } from "./api";

/**
 * Debounced pre-flight Train Sync availability check that clears stale
 * results immediately on input changes or transient network failures.
 */
export function useSyncAvailabilityCheck(params: {
  origin: StationId | null;
  destination?: StationId;
  nexusHint?: StationId;
  code?: string;
  enabled: boolean;
}): SyncAvailabilityResult | null {
  const [result, setResult] = useState<SyncAvailabilityResult | null>(null);
  const { origin, destination, nexusHint, code, enabled } = params;

  useEffect(() => {
    setResult(null);
    if (!enabled || !origin) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void checkSyncAvailability({
        origin,
        destination,
        nexusHint,
        code,
        signal: controller.signal,
      })
        .then((res) => setResult({ canProceed: res.canProceed, issues: res.issues }))
        .catch(() => {
          if (!controller.signal.aborted) {
            setResult(null);
          }
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [code, destination, enabled, nexusHint, origin]);

  return result;
}
