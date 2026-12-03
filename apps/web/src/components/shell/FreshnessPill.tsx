"use client";

import { SignalGlyph } from "@/components/ui/SignalGlyph";
import { formatFreshness } from "@/lib/format";
import { SAMPLE_DATA_ONLY } from "@/lib/mock-data";
import { usePreferences } from "@/lib/preferences";

import styles from "./Shell.module.css";

export function FreshnessPill() {
  const { snapshot } = usePreferences();
  const display = formatFreshness(snapshot, false);

  if (SAMPLE_DATA_ONLY) {
    return (
      <span className={styles.freshnessPill} title="Not connected to live BART data yet">
        <SignalGlyph tone="muted" size={8} />
        <span>Sample data</span>
      </span>
    );
  }

  const glyphTone =
    display.tone === "critical" ? "critical" : display.tone === "stale" ? "muted" : "fine";

  return (
    <span
      className={styles.freshnessPill}
      title={display.tooltip}
      aria-live="polite"
      aria-label={`${display.label}. ${display.tooltip}`}
    >
      <span key={snapshot.version} className={styles.freshnessDotPulse}>
        <SignalGlyph tone={glyphTone} size={8} />
      </span>
      <span>{display.label}</span>
    </span>
  );
}
