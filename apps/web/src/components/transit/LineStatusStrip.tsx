"use client";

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

  return (
    <section aria-label="Line status" className={styles.strip}>
      <div className={`container ${styles.grid}`}>
        {railLines.map((line) => {
          const count = countByLine.get(line.id) ?? 0;
          const statusLabel =
            count === 0 ? "No advisories" : count === 1 ? "1 advisory" : `${count} advisories`;

          return (
            <Link key={line.id} href={`/alerts?line=${line.id}`} className={styles.cell}>
              <LineTag lineId={line.id} variant="full" />
              <span className={styles.status}>
                {count === 0 ? (
                  <span
                    aria-hidden="true"
                    style={{
                      width: "8px",
                      height: "8px",
                      borderRadius: "50%",
                      backgroundColor: "var(--text-3)",
                      display: "inline-block",
                      flexShrink: 0,
                    }}
                  />
                ) : (
                  <SignalGlyph tone="attention" size={9} />
                )}
                <span
                  className="type-small"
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
