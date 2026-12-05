"use client";

import { usePathname } from "next/navigation";

import { SignalGlyph } from "@/components/ui/SignalGlyph";
import { formatFreshness, snapshotAgeMs } from "@/lib/format";
import { useLiveData } from "@/lib/live-data";
import { SAMPLE_DATA_ONLY } from "@/lib/sample-mode";
import { resolveOfflineOverlay } from "@/lib/offline-store";
import { useClockNowMs } from "@/lib/preferences";

import styles from "./Shell.module.css";

export function FreshnessPill() {
  const pathname = usePathname();
  const { snapshot, offline, storedOverlay } = useLiveData();
  const nowMs = useClockNowMs();

  if (SAMPLE_DATA_ONLY) {
    return (
      <span className={styles.freshnessPill} title="Not connected to live BART data yet">
        <SignalGlyph tone="muted" size={8} />
        <span>Sample data</span>
      </span>
    );
  }

  const offlineEstimate = offline
    ? pathname.startsWith("/sync")
      ? { mode: "offline" as const, ageMs: null }
      : resolveOfflineOverlay(storedOverlay, Date.now())
    : undefined;

  const liveAgeMs = snapshotAgeMs(snapshot, nowMs);
  const display = formatFreshness(
    { ...snapshot, ageMs: liveAgeMs },
    offline,
    offlineEstimate ? { mode: offlineEstimate.mode, ageMs: offlineEstimate.ageMs } : undefined,
  );

  const glyphTone =
    display.tone === "critical" ? "critical" : display.tone === "stale" ? "muted" : "fine";

  const compactOnMobile = display.tone === "fine";

  return (
    <span
      className={`${styles.freshnessPill} ${compactOnMobile ? styles.freshnessPillCompact : ""}`}
      title={display.tooltip}
      aria-live="polite"
      aria-label={`${display.label}. ${display.tooltip}`}
    >
      <span key={snapshot.version} className={styles.freshnessDotPulse}>
        <SignalGlyph tone={glyphTone} size={8} />
      </span>
      <span className={styles.freshnessLabel}>{display.label}</span>
      {compactOnMobile && (
        <span className={styles.freshnessMobileLive} aria-hidden="true">
          Live
        </span>
      )}
    </span>
  );
}
