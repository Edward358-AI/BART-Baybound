import type { Metadata } from "next";

import { SyncHomeView } from "@/components/pages/SyncHomeView";
import { AppShell } from "@/components/shell/AppShell";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Train Sync",
  description: "Meet a friend on the same BART train from two different stations.",
  path: "/sync",
});

export default function SyncPage() {
  return (
    <AppShell>
      <SyncHomeView />
    </AppShell>
  );
}
