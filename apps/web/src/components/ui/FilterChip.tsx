import type { ButtonHTMLAttributes, ReactNode } from "react";

import styles from "./Controls.module.css";

export interface FilterChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  children: ReactNode;
}

export function FilterChip({
  selected = false,
  className = "",
  children,
  ...rest
}: FilterChipProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={`${styles.chip} ${selected ? styles.chipSelected : ""} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
