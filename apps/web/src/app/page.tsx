import { SITE_METADATA } from "@tidebound/bart-ui";
import type { Metadata } from "next";

import { HomeView } from "@/components/pages/HomeView";
import { AppShell } from "@/components/shell/AppShell";

export const metadata: Metadata = {
  title: {
    absolute: SITE_METADATA.defaultTitle,
  },
  description: SITE_METADATA.defaultDescription,
};

export default function HomePage() {
  return (
    <AppShell>
      <HomeView />
    </AppShell>
  );
}
