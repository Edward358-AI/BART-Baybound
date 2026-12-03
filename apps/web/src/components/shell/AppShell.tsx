"use client";

import type { ReactNode } from "react";

import { AdvisoryBar } from "./AdvisoryBar";
import { PreviewBar } from "./PreviewBar";
import { BottomNav } from "./BottomNav";
import { DisclaimerModal } from "./DisclaimerModal";
import { Footer } from "./Footer";
import { Header } from "./Header";
import styles from "./Shell.module.css";
import { ToastHost } from "./ToastHost";

export interface AppShellProps {
  children: ReactNode;
  hideFooter?: boolean;
}

export function AppShell({ children, hideFooter = false }: AppShellProps) {
  return (
    // The map page is exactly one screen tall, so the map ends at the bottom edge whether or not
    // the advisory bar is showing.
    <div
      style={{
        height: hideFooter ? "100dvh" : undefined,
        minHeight: hideFooter ? undefined : "100dvh",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <PreviewBar />
      <AdvisoryBar />
      <Header />
      <main className={hideFooter ? styles.mainMap : styles.main}>{children}</main>
      {!hideFooter && <Footer />}
      <BottomNav />
      <DisclaimerModal />
      <ToastHost />
    </div>
  );
}
