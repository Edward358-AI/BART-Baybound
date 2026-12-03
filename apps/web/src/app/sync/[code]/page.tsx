import { SITE_METADATA } from "@tidebound/bart-ui";
import type { Metadata } from "next";

import { SyncRoomView } from "@/components/pages/SyncRoomView";
import { AppShell } from "@/components/shell/AppShell";
import { formatShareCode, normalizeShareCodeInput } from "@/lib/format";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ code: string }>;
}): Promise<Metadata> {
  const { code } = await params;
  const cleanCode = normalizeShareCodeInput(code) || code.toUpperCase();
  const spaced = formatShareCode(cleanCode);

  return {
    title: SITE_METADATA.syncTitle,
    description: SITE_METADATA.syncDescription(spaced),
    openGraph: {
      title: SITE_METADATA.syncTitle,
      description: SITE_METADATA.syncDescription(spaced),
    },
    twitter: {
      card: "summary_large_image",
      title: SITE_METADATA.syncTitle,
      description: SITE_METADATA.syncDescription(spaced),
    },
  };
}

export default async function SyncCodePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <AppShell>
      <SyncRoomView code={code} />
    </AppShell>
  );
}
