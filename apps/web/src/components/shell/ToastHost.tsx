"use client";

import { AnimatePresence, motion } from "motion/react";

import { useHydratedReducedMotion } from "@/lib/motion";
import { usePreferences } from "@/lib/preferences";

import styles from "./Shell.module.css";

export function ToastHost() {
  const { toast } = usePreferences();
  const reduced = useHydratedReducedMotion();

  return (
    <div className={styles.toastWrap} aria-live="polite" aria-atomic="true">
      <AnimatePresence mode="wait">
        {toast && (
          <motion.div
            key={toast.id}
            className={styles.toast}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            transition={{ duration: reduced ? 0.12 : 0.24, ease: [0.16, 1, 0.3, 1] }}
          >
            <span>{toast.text}</span>
            {toast.actionLabel && toast.onAction && (
              <button type="button" className={styles.toastUndo} onClick={toast.onAction}>
                {toast.actionLabel}
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
