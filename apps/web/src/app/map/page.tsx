import type { Metadata } from "next";
import { Suspense } from "react";

import { MapView } from "@/components/pages/MapView";
import { AppShell } from "@/components/shell/AppShell";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Map",
  description: "Live BART train positions and stop alarms across the network.",
  path: "/map",
});

export default function MapPage() {
  return (
    <AppShell hideFooter>
      <Suspense fallback={<div style={{ height: "calc(100dvh - 64px)" }} />}>
        <MapView />
      </Suspense>
    </AppShell>
  );
}
