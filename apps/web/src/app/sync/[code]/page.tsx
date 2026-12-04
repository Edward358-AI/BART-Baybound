import { SITE_METADATA } from "@tidebound/bart-ui";
import type { Metadata } from "next";

import { SyncRoomView } from "@/components/pages/SyncRoomView";
import { AppShell } from "@/components/shell/AppShell";
import { formatShareCode, normalizeShareCodeInput } from "@/lib/format";
import { buildPageMetadata } from "@/lib/seo";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ code: string }>;
}): Promise<Metadata> {
  const { code } = await params;
  const cleanCode = normalizeShareCodeInput(code) || code.toUpperCase();
  const spaced = formatShareCode(cleanCode);

  return buildPageMetadata({
    title: SITE_METADATA.syncTitle,
    description: SITE_METADATA.syncDescription(spaced),
    path: `/sync/${cleanCode}`,
    noIndex: true,
  });
}

export default async function SyncCodePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <AppShell>
      <SyncRoomView code={code} />
    </AppShell>
  );
}
