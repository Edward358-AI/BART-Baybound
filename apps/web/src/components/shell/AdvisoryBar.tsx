"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { IconButton } from "@/components/ui/Button";
import { LineTag } from "@/components/ui/LineTag";
import { formatAlertHeadline } from "@/lib/format";
import { useLiveData } from "@/lib/live-data";
import { usePreferences } from "@/lib/preferences";

import styles from "./Shell.module.css";

export function AdvisoryBar() {
  const pathname = usePathname();
  const { dismissedAlerts, dismissAlert } = usePreferences();
  const { alerts } = useLiveData();

  if (pathname !== "/") return null;

  const activeServiceAlerts = alerts.filter(
    (alert) => alert.source === "gtfs-rt" && !dismissedAlerts.includes(alert.id),
  );

  const topAlert = activeServiceAlerts[0];
  if (!topAlert) return null;

  const extraCount = activeServiceAlerts.length - 1;

  return (
    <div className={styles.advisoryBar} role="region" aria-label="Service advisory">
      <div className={`container ${styles.advisoryInner}`}>
        <div className={styles.advisoryContent}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
            {topAlert.affectedLineIds.map((lineId) => (
              <LineTag key={lineId} lineId={lineId} variant="full" />
            ))}
          </div>
          <p className={styles.advisoryText}>{formatAlertHeadline(topAlert)}</p>
        </div>

        <div className={styles.advisoryActions}>
          {extraCount > 0 && (
            <span className="type-small" style={{ color: "var(--text-3)", whiteSpace: "nowrap" }}>
              and {extraCount} more
            </span>
          )}
          <Link
            href={`/alerts#${topAlert.id}`}
            className="type-small-strong hairline-link"
            style={{ whiteSpace: "nowrap" }}
          >
            Details
          </Link>
          <IconButton aria-label="Dismiss advisory" onClick={() => dismissAlert(topAlert.id)}>
            <X size={16} strokeWidth={1.5} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
