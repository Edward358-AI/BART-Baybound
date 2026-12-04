"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { usePreferences } from "@/lib/preferences";

import { BrandLockup, BrandMark } from "./BrandMark";
import { FreshnessPill } from "./FreshnessPill";
import styles from "./Shell.module.css";
import { ThemeToggle } from "./ThemeToggle";

const NAV_ITEMS = [
  { href: "/sync", label: "Sync" },
  { href: "/plan", label: "Plan" },
  { href: "/departures", label: "Departures" },
  { href: "/map", label: "Map" },
  { href: "/alerts", label: "Alerts" },
] as const;

function mobileRouteTitle(pathname: string): string {
  if (pathname === "/sync" || pathname.startsWith("/sync/")) return "Train Sync";
  if (pathname === "/plan") return "Plan";
  if (pathname === "/departures") return "Departures";
  if (pathname === "/stations" || pathname.startsWith("/stations/")) return "Stations";
  if (pathname === "/map") return "Map";
  if (pathname === "/alerts") return "Alerts";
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
  const { hydrated, activeSync } = usePreferences();
  const [scrolled, setScrolled] = useState(false);
  const syncHref = hydrated && activeSync ? `/sync/${activeSync.code}` : "/sync";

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
                  className={`${styles.navLink} ${active ? styles.navLinkActive : ""}`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className={styles.headerRight}>
          <FreshnessPill />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
