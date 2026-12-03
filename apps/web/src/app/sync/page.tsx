import type { Metadata } from "next";

import { SyncHomeView } from "@/components/pages/SyncHomeView";
import { AppShell } from "@/components/shell/AppShell";

export const metadata: Metadata = {
  title: "Train Sync",
  description: "Meet a friend on the same BART train from two different stations.",
};

export default function SyncPage() {
  return (
    <AppShell>
      <SyncHomeView />
    </AppShell>
  );
}
