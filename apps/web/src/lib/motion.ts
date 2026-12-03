"use client";

import { useEffect, useState } from "react";

/**
 * Hydration-safe reduced-motion hook.
 * Always returns `false` during SSR and initial client hydration, then syncs with
 * `prefers-reduced-motion: reduce` after mount so server and client trees never diverge.
 */
export function useHydratedReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return reduced;
}
