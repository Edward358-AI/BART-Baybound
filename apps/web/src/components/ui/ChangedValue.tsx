"use client";

import type { ReactNode } from "react";

import styles from "./ChangedValue.module.css";

export interface ChangedValueProps {
  changed?: boolean;
  /** Incrementing key or string re-triggers the 1200ms attention underline. */
  triggerKey?: string | number;
  children: ReactNode;
  className?: string;
}

export function ChangedValue({
  changed = false,
  triggerKey,
  children,
  className = "",
}: ChangedValueProps) {
  if (!changed) {
    return <span className={className}>{children}</span>;
  }

  return (
    <span key={triggerKey} className={`${styles.changed} ${className}`}>
      {children}
    </span>
  );
}
