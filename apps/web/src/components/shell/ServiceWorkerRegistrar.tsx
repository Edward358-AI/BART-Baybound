"use client";

import { useEffect } from "react";

import { buildServiceWorkerUrl, ensureDevServiceWorkerNoCache } from "@/lib/sw-client";

export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) {
      return;
    }
    const enabled =
      process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_ENABLE_DEV_SW === "1";
    if (!enabled) {
      void ensureDevServiceWorkerNoCache();
      return;
    }
    navigator.serviceWorker.register(buildServiceWorkerUrl(), { scope: "/" }).catch(() => {
      // Offline shell caching is progressive; ignore registration errors cleanly.
    });
  }, []);

  return null;
}
