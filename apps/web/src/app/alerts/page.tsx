import type { Metadata } from "next";
import { Suspense } from "react";

import { AlertsView } from "@/components/pages/AlertsView";
import { AppShell } from "@/components/shell/AppShell";

export const metadata: Metadata = {
  title: "Alerts",
  description: "Active BART service advisories, elevator outages, and planned work.",
};

export default function AlertsPage() {
  return (
    <AppShell>
      <Suspense fallback={<div className="container" style={{ paddingTop: "32px" }} />}>
        <AlertsView />
      </Suspense>
    </AppShell>
  );
}
