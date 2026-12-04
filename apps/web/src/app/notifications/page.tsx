import type { Metadata } from "next";

import { NotificationsView } from "@/components/pages/NotificationsView";
import { AppShell } from "@/components/shell/AppShell";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Alerts",
  description:
    "All your upcoming Stop Alarms and Train Sync check-in alerts in one place, with individual ring and cancel controls.",
  path: "/notifications",
  noIndex: true,
});

export default function NotificationsPage() {
  return (
    <AppShell>
      <NotificationsView />
    </AppShell>
  );
}
