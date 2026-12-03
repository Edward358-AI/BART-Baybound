import type { Metadata } from "next";

import { StationsDirectoryView } from "@/components/pages/StationsDirectoryView";
import { AppShell } from "@/components/shell/AppShell";
import { getAllLineStationOrders } from "@/lib/bart-timetable";

export const metadata: Metadata = {
  title: "Stations",
  description: "Browse all 50 BART stations alphabetically or along each rail line.",
};

export default function StationsPage() {
  const lineOrders = getAllLineStationOrders();

  return (
    <AppShell>
      <StationsDirectoryView lineOrders={lineOrders} />
    </AppShell>
  );
}
