import { SITE_METADATA } from "@tidebound/bart-ui";
import type { Metadata } from "next";
import { Suspense } from "react";

import { PlanView } from "@/components/pages/PlanView";
import { AppShell } from "@/components/shell/AppShell";
import { getStationName, stationById } from "@/lib/bart-static";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}): Promise<Metadata> {
  const { from, to } = await searchParams;
  const fromId = from?.toUpperCase();
  const toId = to?.toUpperCase();

  if (fromId && toId && stationById.has(fromId) && stationById.has(toId)) {
    return {
      title: SITE_METADATA.planTitle(getStationName(fromId), getStationName(toId)),
      description: SITE_METADATA.planDescription,
    };
  }
  return {
    title: "Plan a trip",
    description: SITE_METADATA.planDescription,
  };
}

export default function PlanPage() {
  return (
    <AppShell>
      <Suspense fallback={<div className="container" style={{ paddingTop: "32px" }} />}>
        <PlanView />
      </Suspense>
    </AppShell>
  );
}
