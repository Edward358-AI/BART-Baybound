"use client";

import { useEffect } from "react";

import { computeAppBadgeCount, syncAppBadge } from "@/lib/app-badge";
import { useLiveData } from "@/lib/live-data";
import { SAMPLE_DATA_ONLY } from "@/lib/sample-mode";
import { usePreferences } from "@/lib/preferences";

export function AppBadgeSync() {
  const { alerts } = useLiveData();
  const { hydrated, dismissedAlerts, stopAlarms } = usePreferences();

  useEffect(() => {
    if (!hydrated || SAMPLE_DATA_ONLY) return;
    const count = computeAppBadgeCount({
      alerts,
      dismissedAlerts,
      stopAlarms,
    });
    void syncAppBadge(navigator, count);
  }, [alerts, dismissedAlerts, hydrated, stopAlarms]);

  return null;
}
