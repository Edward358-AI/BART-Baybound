"use client";

import { Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { useActiveSync } from "@/lib/preferences";
import {
  readStoredPreviousRoute,
  resolveSettingsGearHref,
  shouldRecordPreviousRoute,
  writeStoredPreviousRoute,
} from "@/lib/settings-navigation";

import { BrandLockup, BrandMark } from "./BrandMark";
import { FreshnessPill } from "./FreshnessPill";
import styles from "./Shell.module.css";
import { ThemeToggle } from "./ThemeToggle";

const NAV_ITEMS: ReadonlyArray<{ href: string; label: string; desktopOnly?: boolean }> = [
  { href: "/sync", label: "Sync" },
  { href: "/plan", label: "Plan" },
  { href: "/departures", label: "Departures" },
  { href: "/map", label: "Map" },
  { href: "/alerts", label: "Alerts" },
  { href: "/settings", label: "Settings", desktopOnly: true },
];

function mobileRouteTitle(pathname: string): string {
  if (pathname === "/sync" || pathname.startsWith("/sync/")) return "Train Sync";
  if (pathname === "/plan") return "Plan";
  if (pathname === "/departures") return "Departures";
  if (pathname === "/stations" || pathname.startsWith("/stations/")) return "Stations";
  if (pathname === "/map") return "Map";
  if (pathname === "/alerts") return "Alerts";
  if (pathname === "/settings") return "Settings";
  if (pathname === "/privacy") return "Privacy";
  if (pathname === "/terms") return "Terms";
  return "tidebound";
}

function isRouteActive(pathname: string, href: string): boolean {
  if (href === "/departures") {
    return pathname.startsWith("/departures") || pathname.startsWith("/stations");
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Header() {
  const pathname = usePathname() ?? "/";
  const activeSync = useActiveSync();
  const [scrolled, setScrolled] = useState(false);
  const [previousRoute, setPreviousRoute] = useState<string | null>(null);
  const syncHref = activeSync ? `/sync/${activeSync.code}` : "/sync";
  const isSettingsPage = pathname === "/settings" || pathname.startsWith("/settings/");
  const settingsGearHref = resolveSettingsGearHref(pathname, previousRoute);

  useEffect(() => {
    if (shouldRecordPreviousRoute(pathname)) {
      const fullRoute = `${window.location.pathname}${window.location.search}`;
      const routeToSave = shouldRecordPreviousRoute(fullRoute) ? fullRoute : pathname;
      setPreviousRoute(routeToSave);
      writeStoredPreviousRoute(window.sessionStorage, routeToSave);
    } else {
      const stored = readStoredPreviousRoute(window.sessionStorage);
      if (stored) {
        setPreviousRoute(stored);
      }
    }
  }, [pathname]);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 8);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header className={`${styles.header} ${scrolled ? styles.headerScrolled : ""}`}>
      <div className={`container ${styles.headerInner}`}>
        <div className={styles.headerLeft}>
          <Link href="/" aria-label="Tidebound home" className={styles.desktopBrand}>
            <BrandLockup />
          </Link>

          <Link href="/" aria-label="Tidebound home" className={styles.mobileBrand}>
            <BrandMark variant="auto" size={20} />
            <span className={styles.mobileBrandText}>{mobileRouteTitle(pathname)}</span>
          </Link>

          <nav className={styles.desktopNav} aria-label="Primary">
            {NAV_ITEMS.map((item) => {
              const active = isRouteActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href === "/sync" ? syncHref : item.href}
                  aria-current={active ? "page" : undefined}
                  className={`${styles.navLink} ${active ? styles.navLinkActive : ""} ${
                    item.desktopOnly ? styles.navLinkDesktopOnly : ""
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className={styles.headerRight}>
          <FreshnessPill />
          <Link
            href={settingsGearHref}
            aria-label={isSettingsPage ? "Back from settings" : "Settings"}
            aria-current={isSettingsPage ? "page" : undefined}
            className={`${styles.settingsGearLink} ${
              isSettingsPage ? styles.settingsGearActive : ""
            }`}
          >
            <span className={styles.settingsGearBox}>
              <Settings size={20} strokeWidth={1.5} aria-hidden="true" />
            </span>
          </Link>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
