import type { Metadata } from "next";

import { SettingsView } from "@/components/pages/SettingsView";
import { AppShell } from "@/components/shell/AppShell";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Settings",
  description:
    "Notification preferences, transit defaults, offline map storage, and Base64 settings backup.",
  path: "/settings",
});

export default function SettingsPage() {
  return (
    <AppShell>
      <SettingsView />
    </AppShell>
  );
}
