"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

export interface ScrollRevealProps {
  children: ReactNode;
  delayIndex?: number;
  className?: string;
}

/**
 * Scroll reveal ONLY for Home and Legal pages (DESIGN.md §8B).
 * Starts visible (`opacity: 1`) on SSR and initial hydration so sections can
 * never get stuck invisible; only below-the-fold sections animate once on scroll.
 */
export function ScrollReveal({ children, delayIndex = 0, className = "" }: ScrollRevealProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"visible" | "pending" | "revealed">("visible");

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced || typeof IntersectionObserver === "undefined") {
      return;
    }

    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight + 80) {
      return;
    }

    setStatus("pending");

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setStatus("revealed");
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: 0, rootMargin: "0px 0px 80px 0px" },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const cappedIdx = Math.min(8, Math.max(0, delayIndex));
  const stateClass =
    status === "pending"
      ? "scroll-reveal-pending"
      : status === "revealed"
        ? "scroll-reveal-revealed"
        : "";
  const style: CSSProperties | undefined =
    status === "revealed" && cappedIdx > 0 ? { transitionDelay: `${cappedIdx * 60}ms` } : undefined;

  return (
    <div ref={ref} className={`scroll-reveal ${stateClass} ${className}`} style={style}>
      {children}
    </div>
  );
}
