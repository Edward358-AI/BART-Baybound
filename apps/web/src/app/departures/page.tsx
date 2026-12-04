import type { Metadata } from "next";

import { DeparturesView } from "@/components/pages/DeparturesView";
import { AppShell } from "@/components/shell/AppShell";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Departures",
  description: "Live platform-grouped BART departures for your saved stations.",
  path: "/departures",
});

export default function DeparturesPage() {
  return (
    <AppShell>
      <DeparturesView />
    </AppShell>
  );
}
