import type { MetadataRoute } from "next";

import { allStations } from "@/lib/bart-static";
import { getSiteUrl } from "@/lib/seo";

const STATIC_ROUTES: ReadonlyArray<{
  path: string;
  changeFrequency: NonNullable<MetadataRoute.Sitemap[number]["changeFrequency"]>;
  priority: number;
}> = [
  { path: "/", changeFrequency: "daily", priority: 1.0 },
  { path: "/departures", changeFrequency: "hourly", priority: 0.9 },
  { path: "/plan", changeFrequency: "daily", priority: 0.9 },
  { path: "/map", changeFrequency: "hourly", priority: 0.9 },
  { path: "/stations", changeFrequency: "weekly", priority: 0.8 },
  { path: "/alerts", changeFrequency: "hourly", priority: 0.8 },
  { path: "/sync", changeFrequency: "weekly", priority: 0.8 },
  { path: "/settings", changeFrequency: "monthly", priority: 0.4 },
  { path: "/privacy", changeFrequency: "monthly", priority: 0.3 },
  { path: "/terms", changeFrequency: "monthly", priority: 0.3 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const siteUrl = getSiteUrl();

  return [
    ...STATIC_ROUTES.map((route) => ({
      url: `${siteUrl}${route.path}`,
      changeFrequency: route.changeFrequency,
      priority: route.priority,
    })),
    ...allStations.map((station) => ({
      url: `${siteUrl}/stations/${station.id}`,
      changeFrequency: "hourly" as const,
      priority: 0.7,
    })),
  ];
}
