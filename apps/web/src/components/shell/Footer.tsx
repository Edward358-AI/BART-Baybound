"use client";

import { DATA_ATTRIBUTION, TAGLINE, UNOFFICIAL_NOTICE } from "@tidebound/bart-ui";
import Link from "next/link";

import { usePreferences } from "@/lib/preferences";

import { BrandMark } from "./BrandMark";
import styles from "./Shell.module.css";

export function Footer() {
  const { openDisclaimerModal } = usePreferences();

  return (
    <footer className={styles.footer}>
      <div className={`container ${styles.footerStack}`}>
        <div className={styles.footerBrandRow}>
          <BrandMark variant="mono" size={16} />
          <span
            style={{
              fontSize: "16px",
              lineHeight: "20px",
              fontWeight: 600,
              letterSpacing: "-0.03em",
              color: "var(--text-1)",
            }}
          >
            tidebound
          </span>
          <span className="type-small" style={{ color: "var(--text-2)" }}>
            {TAGLINE}
          </span>
        </div>

        <div className={styles.footerLinksRow}>
          <div className={styles.footerLinks}>
            <Link href="/stations" className={styles.footerLink}>
              All stations
            </Link>
            <Link href="/settings" className={styles.footerLink}>
              Settings
            </Link>
            <Link href="/privacy" className={styles.footerLink}>
              Privacy
            </Link>
            <Link href="/terms" className={styles.footerLink}>
              Terms
            </Link>
            <button type="button" onClick={openDisclaimerModal} className={styles.footerLink}>
              Disclaimer
            </button>
            <a
              href="https://github.com/Edward358-AI/Tidebound"
              target="_blank"
              rel="noreferrer"
              className={styles.footerLink}
            >
              Source code
            </a>
          </div>
          <p>{DATA_ATTRIBUTION}</p>
        </div>

        <p>{UNOFFICIAL_NOTICE}</p>
      </div>
    </footer>
  );
}
