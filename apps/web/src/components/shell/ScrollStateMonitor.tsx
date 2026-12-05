"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import { readSpaScroll, subscribeSpaStateReset, writeSpaScroll } from "@/lib/page-state";

/**
 * Keeps page scroll offsets in SPA memory across route swaps while letting full reloads
 * (and standalone PWA closes) reset back to top.
 */
export function ScrollStateMonitor() {
  const pathname = usePathname() || "/";
  const activePathRef = useRef(pathname);
  const restoringRef = useRef(false);

  useEffect(() => {
    activePathRef.current = pathname;

    if (typeof window === "undefined") return;
    if (window.location.hash) return;

    const savedY = readSpaScroll(pathname);
    if (savedY !== null && savedY > 0) {
      restoringRef.current = true;
      let innerRaf = 0;
      const outerRaf = window.requestAnimationFrame(() => {
        innerRaf = window.requestAnimationFrame(() => {
          window.scrollTo({ top: savedY, behavior: "instant" as ScrollBehavior });
          restoringRef.current = false;
        });
      });
      return () => {
        restoringRef.current = false;
        window.cancelAnimationFrame(outerRaf);
        if (innerRaf) window.cancelAnimationFrame(innerRaf);
      };
    }
  }, [pathname]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let raf = 0;
    const onScroll = () => {
      if (restoringRef.current) return;
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        writeSpaScroll(activePathRef.current, window.scrollY);
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(
    () =>
      subscribeSpaStateReset(() => {
        if (typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
        }
      }),
    [],
  );

  return null;
}
