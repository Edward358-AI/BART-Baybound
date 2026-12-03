"use client";

import { SignalGlyph } from "@/components/ui/SignalGlyph";
import { formatFreshness, snapshotAgeMs } from "@/lib/format";
import { useLiveData } from "@/lib/live-data";
import { SAMPLE_DATA_ONLY } from "@/lib/mock-data";
import { useClockNowMs } from "@/lib/preferences";

import styles from "./Shell.module.css";

export function FreshnessPill() {
  const { snapshot, offline } = useLiveData();
  const nowMs = useClockNowMs();

  if (SAMPLE_DATA_ONLY) {
    return (
      <span className={styles.freshnessPill} title="Not connected to live BART data yet">
        <SignalGlyph tone="muted" size={8} />
        <span>Sample data</span>
      </span>
    );
  }

  const liveAgeMs = snapshotAgeMs(snapshot, nowMs);
  const effectiveSnapshot = {
    ...snapshot,
    ageMs: liveAgeMs,
    stale: snapshot.stale || (liveAgeMs !== null && liveAgeMs > 90_000),
  };
  const display = formatFreshness(effectiveSnapshot, offline);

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
