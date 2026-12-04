"use client";

import { useEffect } from "react";

export function ServiceWorkerRegistrar() {
  useEffect(() => {
    const enabled =
      process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_ENABLE_DEV_SW === "1";
    if (!enabled || !("serviceWorker" in navigator)) {
      return;
    }
    const version = encodeURIComponent(process.env.NEXT_PUBLIC_SW_VERSION || "v3");
    navigator.serviceWorker.register(`/sw.js?v=${version}`, { scope: "/" }).catch(() => {
      // Offline shell caching is progressive; ignore registration errors cleanly.
    });
  }, []);

  return null;
}
