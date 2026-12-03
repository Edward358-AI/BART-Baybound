import Link from "next/link";
import type { ButtonHTMLAttributes, ComponentPropsWithRef, ReactNode } from "react";

import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "secondary" | "quiet";

interface BaseProps {
  variant?: ButtonVariant;
  mobileLarge?: boolean;
  className?: string;
  children: ReactNode;
}

export type ButtonProps = BaseProps & ComponentPropsWithRef<"button">;

export function Button({
  variant = "primary",
  mobileLarge = false,
  className = "",
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`${styles.button} ${styles[variant]} ${mobileLarge ? styles.mobileLarge : ""} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface ButtonLinkProps extends BaseProps {
  href: string;
}

export function ButtonLink({
  variant = "primary",
  mobileLarge = false,
  className = "",
  href,
  children,
}: ButtonLinkProps) {
  return (
    <Link
      href={href}
      className={`${styles.button} ${styles[variant]} ${mobileLarge ? styles.mobileLarge : ""} ${className}`}
    >
      {children}
    </Link>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  "aria-label": string;
  children: ReactNode;
}

export function IconButton({
  className = "",
  type = "button",
  children,
  ...rest
}: IconButtonProps) {
  return (
    <button type={type} className={`${styles.iconButton} ${className}`} {...rest}>
      <span className={styles.iconBox}>{children}</span>
    </button>
  );
}
