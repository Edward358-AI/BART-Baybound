"use client";

import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { IconButton } from "./Button";
import styles from "./BottomSheet.module.css";

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  headerAction?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * Shared slide-up modal sheet used by mobile web and the Phase 3 mobile spec
 * (`docs/DESIGN.md`): dark scrim, 36x4 top grip, title + optional action + close button,
 * a scrolling body, and an optional sticky safe-area-padded footer.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  headerAction,
  footer,
  children,
}: BottomSheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className={styles.scrim}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className={styles.gripRow} aria-hidden="true">
          <span className={styles.grip} />
        </div>

        <div className={styles.header}>
          <h2 className="type-subheading">{title}</h2>
          <div className={styles.headerActions}>
            {headerAction}
            <IconButton aria-label={`Close ${title}`} onClick={onClose}>
              <X size={18} strokeWidth={1.5} />
            </IconButton>
          </div>
        </div>

        <div className={`${styles.body} ${footer ? styles.bodyWithFooter : ""}`}>{children}</div>

        {footer && <div className={styles.footer}>{footer}</div>}
      </div>
    </div>
  );
}
