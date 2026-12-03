"use client";

import { Clock, Map as MapIcon, Merge, Route, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import styles from "./Shell.module.css";

const BOTTOM_NAV_ITEMS = [
  { href: "/sync", label: "Sync", Icon: Merge },
  { href: "/plan", label: "Plan", Icon: Route },
  { href: "/departures", label: "Departures", Icon: Clock },
  { href: "/map", label: "Map", Icon: MapIcon },
  { href: "/alerts", label: "Alerts", Icon: TriangleAlert },
] as const;

export function BottomNav() {
  const pathname = usePathname() ?? "/";

  return (
    <nav className={styles.bottomNav} aria-label="Primary mobile">
      {BOTTOM_NAV_ITEMS.map(({ href, label, Icon }) => {
        const active =
          href === "/departures"
            ? pathname.startsWith("/departures") || pathname.startsWith("/stations")
            : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`${styles.bottomNavItem} ${active ? styles.bottomNavItemActive : ""}`}
          >
            <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
            <span className="type-micro">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
