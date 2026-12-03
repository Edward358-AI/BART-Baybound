import { DARK_TOKENS, SITE_METADATA } from "@tidebound/bart-ui";
import { ImageResponse } from "next/og";

import { railLines } from "@/lib/bart-static";
import { OG_SIZE, OgFrame } from "@/lib/og-helpers";

export const alt = "Plan a trip on BART";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function PlanOpenGraphImage() {
  const strokeColor = railLines[3]?.color ?? "#339933";

  return new ImageResponse(
    <OgFrame
      headline="Plan a trip"
      subline={SITE_METADATA.planDescription}
      rightVisual={
        <svg width="320" height="320" viewBox="0 0 320 320" fill="none">
          <line
            x1="64"
            y1="64"
            x2="64"
            y2="256"
            stroke={strokeColor}
            strokeWidth="8"
            strokeLinecap="round"
          />
          <circle cx="64" cy="64" r="12" fill={DARK_TOKENS.text1} />
          <circle
            cx="64"
            cy="160"
            r="14"
            fill={DARK_TOKENS.bg}
            stroke={DARK_TOKENS.text1}
            strokeWidth="5"
          />
          <circle cx="64" cy="256" r="12" fill={DARK_TOKENS.text1} />
        </svg>
      }
    />,
    size,
  );
}
