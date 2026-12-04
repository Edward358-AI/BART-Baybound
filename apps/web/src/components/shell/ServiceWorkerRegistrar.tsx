"use client";

import { useEffect } from "react";

export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) {
      return;
    }
    const version = encodeURIComponent(process.env.NEXT_PUBLIC_SW_VERSION || "v1");
    navigator.serviceWorker.register(`/sw.js?v=${version}`, { scope: "/" }).catch(() => {
      // Offline shell caching is progressive; ignore registration errors cleanly.
    });
  }, []);

  return null;
}
