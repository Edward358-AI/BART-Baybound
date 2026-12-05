"use client";

import { useEffect, useRef } from "react";

import {
  getOfflineMapDownloadState,
  initOfflineMapDownloadSync,
  reconcileOfflineMapDownload,
  subscribeOfflineMapDownload,
  type OfflineMapDownloadPhase,
} from "@/lib/offline-map";
import { usePreferences } from "@/lib/preferences";

export function OfflineMapMonitor() {
  const { showToast } = usePreferences();
  const prevPhaseRef = useRef<OfflineMapDownloadPhase>(getOfflineMapDownloadState().phase);

  useEffect(() => {
    const teardown = initOfflineMapDownloadSync();
    void reconcileOfflineMapDownload();

    const unsub = subscribeOfflineMapDownload((state) => {
      const prev = prevPhaseRef.current;
      prevPhaseRef.current = state.phase;
      if ((prev === "downloading" || prev === "saving") && state.phase === "saved") {
        showToast("Offline map saved");
      }
    });

    return () => {
      unsub();
      teardown();
    };
  }, [showToast]);

  return null;
}
