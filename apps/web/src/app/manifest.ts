import { SITE_METADATA } from "@tidebound/bart-ui";
import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Tidebound",
    short_name: "Tidebound",
    description: SITE_METADATA.defaultDescription,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#000000",
    theme_color: "#000000",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
      {
        src: "/manifest-icon/192",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/manifest-icon/512",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/manifest-icon/512",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: "Live map",
        short_name: "Map",
        description: "Open the live BART train map",
        url: "/map",
        icons: [{ src: "/manifest-icon/192", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Train Sync",
        short_name: "Sync",
        description: "Start or rejoin a Train Sync ride",
        url: "/sync",
        icons: [{ src: "/manifest-icon/192", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Departures",
        short_name: "Departures",
        description: "Check live station departure boards",
        url: "/departures",
        icons: [{ src: "/manifest-icon/192", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Plan trip",
        short_name: "Plan",
        description: "Plan a trip and check fares",
        url: "/plan",
        icons: [{ src: "/manifest-icon/192", sizes: "192x192", type: "image/png" }],
      },
    ],
  };
}
