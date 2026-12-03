import { BRAND_COLORS, DARK_TOKENS, MARK_GEOMETRY } from "@tidebound/bart-ui";
import type { ReactNode } from "react";

export const OG_SIZE = {
  width: 1200,
  height: 630,
} as const;

export function OgAppIconTile() {
  return (
    <svg width="72" height="72" viewBox="0 0 810 810" fill="none">
      <rect x="0" y="0" width="810" height="810" rx="178" fill={BRAND_COLORS.ground} />
      <rect
        x={MARK_GEOMETRY.cabRect.x}
        y={MARK_GEOMETRY.cabRect.y}
        width={MARK_GEOMETRY.cabRect.width}
        height={MARK_GEOMETRY.cabRect.height}
        rx={MARK_GEOMETRY.cabRect.rx}
        stroke={BRAND_COLORS.blue}
        strokeWidth={MARK_GEOMETRY.cabRect.strokeWidth}
      />
      <rect
        x={MARK_GEOMETRY.windshieldRect.x}
        y={MARK_GEOMETRY.windshieldRect.y}
        width={MARK_GEOMETRY.windshieldRect.width}
        height={MARK_GEOMETRY.windshieldRect.height}
        rx={MARK_GEOMETRY.windshieldRect.rx}
        stroke={BRAND_COLORS.yellow}
        strokeWidth={MARK_GEOMETRY.windshieldRect.strokeWidth}
      />
      {MARK_GEOMETRY.headlights.map((hl, idx) => (
        <circle key={idx} cx={hl.cx} cy={hl.cy} r={hl.r} fill={BRAND_COLORS.yellow} />
      ))}
      {MARK_GEOMETRY.rails.map((rail, idx) => (
        <line
          key={idx}
          x1={rail.x1}
          y1={rail.y1}
          x2={rail.x2}
          y2={rail.y2}
          stroke={BRAND_COLORS.blue}
          strokeWidth={MARK_GEOMETRY.railStrokeWidth}
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}

export function OgFrame({
  headline,
  subline,
  rightVisual,
}: {
  headline: string;
  subline: string;
  rightVisual: ReactNode;
}) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        backgroundColor: DARK_TOKENS.bg,
        color: DARK_TOKENS.text1,
        padding: "64px",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "stretch",
        fontFamily: "sans-serif",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: "58%",
        }}
      >
        <OgAppIconTile />

        <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          <div
            style={{
              fontSize: "64px",
              lineHeight: "68px",
              fontWeight: 400,
              letterSpacing: "-0.03em",
              color: DARK_TOKENS.text1,
            }}
          >
            {headline}
          </div>
          <div
            style={{
              fontSize: "24px",
              lineHeight: "34px",
              color: DARK_TOKENS.text2,
            }}
          >
            {subline}
          </div>
        </div>
      </div>

      <div
        style={{
          width: "38%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {rightVisual}
      </div>
    </div>
  );
}
