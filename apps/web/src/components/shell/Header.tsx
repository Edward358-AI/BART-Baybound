"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { BrandLockup } from "./BrandMark";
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

function isRouteActive(pathname: string, href: string): boolean {
  if (href === "/departures") {
    return pathname.startsWith("/departures") || pathname.startsWith("/stations");
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Header() {
  const pathname = usePathname() ?? "/";
  const [scrolled, setScrolled] = useState(false);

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
          <Link href="/" aria-label="Tidebound home">
            <BrandLockup />
          </Link>

          <nav className={styles.desktopNav} aria-label="Primary">
            {NAV_ITEMS.map((item) => {
              const active = isRouteActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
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
