import { SITE_METADATA } from "@tidebound/bart-ui";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { StationDetailView } from "@/components/pages/StationDetailView";
import { AppShell } from "@/components/shell/AppShell";
import { stationById } from "@/lib/bart-static";
import { getStationPlatformsWithLines, getStationTimetable } from "@/lib/bart-timetable";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const station = stationById.get(id.toUpperCase());
  if (!station) {
    return { title: "Station not found" };
  }
  return {
    title: SITE_METADATA.stationTitle(station.name),
    description: SITE_METADATA.stationDescription,
    openGraph: {
      title: SITE_METADATA.stationTitle(station.name),
      description: SITE_METADATA.stationDescription,
    },
    twitter: {
      card: "summary_large_image",
      title: SITE_METADATA.stationTitle(station.name),
      description: SITE_METADATA.stationDescription,
    },
  };
}

export default async function StationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const station = stationById.get(id.toUpperCase());
  if (!station) {
    notFound();
  }

  const platforms = getStationPlatformsWithLines(station.id);
  const timetableGroups = getStationTimetable(station.id);

  return (
    <AppShell>
      <StationDetailView
        station={station}
        platforms={platforms}
        timetableGroups={timetableGroups}
      />
    </AppShell>
  );
}
