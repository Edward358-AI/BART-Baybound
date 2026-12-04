import type { Metadata } from "next";

import { StationsDirectoryView } from "@/components/pages/StationsDirectoryView";
import { AppShell } from "@/components/shell/AppShell";
import { getAllLineStationOrders } from "@/lib/bart-timetable";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Stations",
  description: "Browse all 50 BART stations alphabetically or along each rail line.",
  path: "/stations",
});

export default function StationsPage() {
  const lineOrders = getAllLineStationOrders();

  return (
    <AppShell>
      <StationsDirectoryView lineOrders={lineOrders} />
    </AppShell>
  );
}
