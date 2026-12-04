"use client";

import { Clock, House, Map as MapIcon, Merge, Route, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { useLiveData } from "@/lib/live-data";
import { useActiveSync, usePreferences } from "@/lib/preferences";

import styles from "./Shell.module.css";

const BOTTOM_NAV_ITEMS = [
  { href: "/", label: "Home", Icon: House },
  { href: "/sync", label: "Sync", Icon: Merge },
  { href: "/plan", label: "Plan", Icon: Route },
  { href: "/departures", label: "Departures", Icon: Clock },
  { href: "/map", label: "Map", Icon: MapIcon },
  { href: "/alerts", label: "Alerts", Icon: TriangleAlert },
] as const;

export function BottomNav() {
  const pathname = usePathname() ?? "/";
  const { alerts } = useLiveData();
  const { dismissedAlerts } = usePreferences();
  const activeSync = useActiveSync();
  const syncHref = activeSync ? `/sync/${activeSync.code}` : "/sync";

  const hasActiveAlerts = alerts.some(
    (alert) => alert.source === "gtfs-rt" && !dismissedAlerts.includes(alert.id),
  );

  return (
    <nav className={styles.bottomNav} aria-label="Primary mobile">
      {BOTTOM_NAV_ITEMS.map(({ href, label, Icon }) => {
        const active =
          href === "/"
            ? pathname === "/"
            : href === "/departures"
              ? pathname.startsWith("/departures") || pathname.startsWith("/stations")
              : pathname === href || pathname.startsWith(`${href}/`);
        const showAlertDot = href === "/alerts" && hasActiveAlerts;
        return (
          <Link
            key={href}
            href={href === "/sync" ? syncHref : href}
            aria-current={active ? "page" : undefined}
            aria-label={showAlertDot ? `${label}, active advisories` : label}
            className={`${styles.bottomNavItem} ${active ? styles.bottomNavItemActive : ""}`}
          >
            <span className={styles.bottomNavIconWrap}>
              <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
              {showAlertDot && <span className={styles.alertDot} aria-hidden="true" />}
            </span>
            <span className={`type-micro ${styles.bottomNavLabel}`}>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
