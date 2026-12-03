import { DARK_TOKENS, SITE_METADATA } from "@tidebound/bart-ui";
import { ImageResponse } from "next/og";

import { railLines } from "@/lib/bart-static";
import { formatShareCode, normalizeShareCodeInput } from "@/lib/format";
import { OG_SIZE, OgFrame } from "@/lib/og-helpers";

export const alt = SITE_METADATA.syncTitle;
export const size = OG_SIZE;
export const contentType = "image/png";

/**
 * Privacy rule (DESIGN.md §10.14):
 * Sync link previews show ONLY the code (which is already in the link),
 * never riders' names, stations, or destination.
 */
export default async function SyncOpenGraphImage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  const cleanCode = normalizeShareCodeInput(code) || code.toUpperCase();
  const spacedCode = formatShareCode(cleanCode);

  const colorA = railLines[3]?.color ?? "#339933";
  const colorB = railLines[1]?.color ?? "#FF9933";
  const colorShared = railLines[4]?.color ?? "#0099CC";

  return new ImageResponse(
    <OgFrame
      headline={SITE_METADATA.syncTitle}
      subline={SITE_METADATA.syncDescription(spacedCode)}
      rightVisual={
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "24px",
          }}
        >
          <svg width="260" height="280" viewBox="0 0 260 280" fill="none">
            <path
              d="M 70 24 L 70 110 L 130 170"
              stroke={colorA}
              strokeWidth="8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 190 24 L 190 110 L 130 170"
              stroke={colorB}
              strokeWidth="8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <line
              x1="130"
              y1="170"
              x2="130"
              y2="256"
              stroke={colorShared}
              strokeWidth="8"
              strokeLinecap="round"
            />
            <circle cx="70" cy="24" r="10" fill={DARK_TOKENS.text1} />
            <circle cx="190" cy="24" r="10" fill={DARK_TOKENS.text1} />
            <circle
              cx="130"
              cy="170"
              r="14"
              fill={DARK_TOKENS.bg}
              stroke={DARK_TOKENS.text1}
              strokeWidth="5"
            />
            <circle cx="130" cy="256" r="10" fill={DARK_TOKENS.text1} />
          </svg>
          <div
            style={{
              fontSize: "48px",
              lineHeight: "48px",
              fontWeight: 500,
              letterSpacing: "-0.02em",
              color: DARK_TOKENS.text1,
            }}
          >
            {spacedCode}
          </div>
        </div>
      }
    />,
    size,
  );
}
