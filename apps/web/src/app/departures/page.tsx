import type { Metadata } from "next";

import { DeparturesView } from "@/components/pages/DeparturesView";
import { AppShell } from "@/components/shell/AppShell";

export const metadata: Metadata = {
  title: "Departures",
  description: "Live platform-grouped BART departures for your saved stations.",
};

export default function DeparturesPage() {
  return (
    <AppShell>
      <DeparturesView />
    </AppShell>
  );
}
