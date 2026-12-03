"use client";

import { AnimatePresence, motion } from "motion/react";

import { useHydratedReducedMotion } from "@/lib/motion";

export interface RollingDigitsProps {
  value: string | number;
  className?: string;
}

export function RollingDigits({ value, className = "" }: RollingDigitsProps) {
  const reduced = useHydratedReducedMotion();
  const str = String(value);

  if (reduced) {
    return <span className={`tnum ${className}`}>{str}</span>;
  }

  return (
    <span
      className={`tnum ${className}`}
      style={{ display: "inline-flex", overflow: "hidden", verticalAlign: "bottom" }}
    >
      {Array.from(str).map((char, idx) => (
        <span
          key={`${str.length - idx}`}
          style={{ position: "relative", display: "inline-block", overflow: "hidden" }}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={char}
              initial={{ y: "65%", opacity: 0 }}
              animate={{ y: "0%", opacity: 1 }}
              exit={{ y: "-65%", opacity: 0 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              style={{ display: "inline-block" }}
            >
              {char}
            </motion.span>
          </AnimatePresence>
        </span>
      ))}
    </span>
  );
}
