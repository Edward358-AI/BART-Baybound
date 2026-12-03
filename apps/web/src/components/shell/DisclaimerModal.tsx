"use client";

import { DISCLAIMER_ACCEPT_LABEL, DISCLAIMER_TEXT, DISCLAIMER_TITLE } from "@tidebound/bart-ui";
import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef } from "react";

import { Button, IconButton } from "@/components/ui/Button";
import { useHydratedReducedMotion } from "@/lib/motion";
import { usePreferences } from "@/lib/preferences";

import { BrandMark } from "./BrandMark";
import styles from "./Shell.module.css";

export function DisclaimerModal() {
  const { disclaimerOpen, disclaimerFirstVisit, acceptDisclaimer, closeDisclaimerModal } =
    usePreferences();
  const panelRef = useRef<HTMLDivElement>(null);
  const acceptBtnRef = useRef<HTMLButtonElement>(null);
  const reduced = useHydratedReducedMotion();

  // Focus management and keyboard handling.
  useEffect(() => {
    if (!disclaimerOpen) return;

    const prevFocus = document.activeElement as HTMLElement | null;
    acceptBtnRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !disclaimerFirstVisit) {
        e.preventDefault();
        closeDisclaimerModal();
        return;
      }

      if (e.key === "Tab" && panelRef.current) {
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      prevFocus?.focus?.();
    };
  }, [closeDisclaimerModal, disclaimerFirstVisit, disclaimerOpen]);

  return (
    <AnimatePresence>
      {disclaimerOpen && (
        <motion.div
          className={styles.scrim}
          role="presentation"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0.1 : 0.16, ease: "linear" }}
          onClick={(e) => {
            if (!disclaimerFirstVisit && e.target === e.currentTarget) {
              closeDisclaimerModal();
            }
          }}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="disclaimer-modal-title"
            className={styles.modalPanel}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.98 }}
            transition={{
              duration: reduced ? 0.12 : 0.24,
              ease: [0.16, 1, 0.3, 1],
            }}
          >
            <div className={styles.modalHeader}>
              <BrandMark variant="auto" size={32} />
              {!disclaimerFirstVisit && (
                <IconButton aria-label="Close disclaimer" onClick={closeDisclaimerModal}>
                  <X size={20} strokeWidth={1.5} />
                </IconButton>
              )}
            </div>

            <h2 id="disclaimer-modal-title" className="type-heading">
              {DISCLAIMER_TITLE}
            </h2>

            <p className="type-body" style={{ color: "var(--text-1)" }}>
              {DISCLAIMER_TEXT}
            </p>

            <div className={styles.modalActions}>
              <Button
                ref={acceptBtnRef}
                variant="primary"
                mobileLarge
                onClick={disclaimerFirstVisit ? acceptDisclaimer : closeDisclaimerModal}
              >
                {disclaimerFirstVisit ? DISCLAIMER_ACCEPT_LABEL : "Close"}
              </Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
