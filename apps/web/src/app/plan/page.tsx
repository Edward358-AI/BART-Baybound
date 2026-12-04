import { SITE_METADATA } from "@tidebound/bart-ui";
import type { Metadata } from "next";
import { Suspense } from "react";

import { PlanView } from "@/components/pages/PlanView";
import { AppShell } from "@/components/shell/AppShell";
import { getStationName, stationById } from "@/lib/bart-static";
import { buildPageMetadata } from "@/lib/seo";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}): Promise<Metadata> {
  const { from, to } = await searchParams;
  const fromId = from?.toUpperCase();
  const toId = to?.toUpperCase();

  if (fromId && toId && stationById.has(fromId) && stationById.has(toId)) {
    return buildPageMetadata({
      title: SITE_METADATA.planTitle(getStationName(fromId), getStationName(toId)),
      description: SITE_METADATA.planDescription,
      path: "/plan",
    });
  }
  return buildPageMetadata({
    title: "Plan a trip",
    description: SITE_METADATA.planDescription,
    path: "/plan",
  });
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
