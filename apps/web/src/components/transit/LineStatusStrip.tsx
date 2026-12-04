"use client";

import { getLineCssColor } from "@tidebound/bart-ui";
import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { LineTag } from "@/components/ui/LineTag";
import { SignalGlyph } from "@/components/ui/SignalGlyph";
import { railLines } from "@/lib/bart-static";
import { useLiveData } from "@/lib/live-data";

import styles from "./LineStatusStrip.module.css";

export function LineStatusStrip() {
  const { alerts } = useLiveData();
  const countByLine = new Map<string, number>();
  for (const alert of alerts) {
    if (alert.source !== "gtfs-rt") continue;
    for (const lid of alert.affectedLineIds) {
      countByLine.set(lid, (countByLine.get(lid) ?? 0) + 1);
    }
  }

  const affectedLines = railLines.filter((line) => (countByLine.get(line.id) ?? 0) > 0);

  return (
    <section aria-label="Line status" className={styles.strip}>
      {/* Mobile (<768px): compact single hairline bar (~34-36px) */}
      <div className={`container ${styles.mobileWrap}`}>
        {affectedLines.length === 0 ? (
          <Link href="/alerts" className={styles.mobileAllClear}>
            <span className={styles.mobileAllClearLeft}>
              <span className={styles.miniBars} aria-hidden="true">
                {railLines.map((line) => (
                  <span
                    key={line.id}
                    className={styles.miniBar}
                    style={{ backgroundColor: getLineCssColor(line.id, line.color) }}
                  />
                ))}
              </span>
              <span className={styles.mobileClearLabel}>All 6 lines clear</span>
            </span>
            <span className={styles.mobileAlertsHint}>
              <span>Alerts</span>
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            </span>
          </Link>
        ) : (
          <div className={styles.mobileAffectedRow}>
            <div className={styles.mobileAffectedChips}>
              {affectedLines.map((line) => {
                const count = countByLine.get(line.id) ?? 0;
                return (
                  <Link
                    key={line.id}
                    href={`/alerts?line=${line.id}`}
                    className={styles.mobileAffectedChip}
                  >
                    <LineTag lineId={line.id} variant="bar" />
                    <span className={styles.mobileChipName}>{line.name}</span>
                    <span className={`tnum ${styles.mobileChipCount}`}>· {count}</span>
                  </Link>
                );
              })}
            </div>
            <Link href="/alerts" className={styles.mobileAlertsHint}>
              <span>{affectedLines.length < railLines.length ? "Others clear" : "Alerts"}</span>
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            </Link>
          </div>
        )}
      </div>

      {/* Tablet (>=768px) and Desktop (>=1024px): single 6-column row */}
      <div className={`container ${styles.grid}`}>
        {railLines.map((line) => {
          const count = countByLine.get(line.id) ?? 0;
          const statusLabel =
            count === 0 ? "0 advisories" : count === 1 ? "1 advisory" : "1+ advisory";

          return (
            <Link key={line.id} href={`/alerts?line=${line.id}`} className={styles.cell}>
              <LineTag lineId={line.id} variant="full" />
              <span className={styles.status} title={count > 1 ? `${count} advisories` : undefined}>
                {count === 0 ? (
                  <span className={styles.statusDot} aria-hidden="true" />
                ) : (
                  <SignalGlyph tone="attention" size={8} />
                )}
                <span
                  className={styles.statusText}
                  style={{ color: count === 0 ? "var(--text-3)" : "var(--text-1)" }}
                >
                  {statusLabel}
                </span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
