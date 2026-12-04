/**
 * Vector app icon matching `packages/bart-ui/assets/app-icon.svg`, sized for Satori
 * `ImageResponse` PNG generation (Apple Touch Icon + Web App Manifest PNGs).
 */
export function AppIconGraphic({ size, rounded = false }: { size: number; rounded?: boolean }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: rounded ? "transparent" : "#090B0E",
      }}
    >
      <svg width={size} height={size} viewBox="0 0 810 810" fill="none">
        <rect
          width="810"
          height="810"
          rx={rounded ? 178 : 0}
          ry={rounded ? 178 : 0}
          fill="#090B0E"
        />
        <rect
          x="218.46"
          y="181.72"
          width="373.08"
          height="327.35"
          rx="33.75"
          stroke="#0099CC"
          strokeWidth="22.5"
        />
        <rect
          x="263.19"
          y="231.93"
          width="283.62"
          height="131.53"
          rx="26.25"
          stroke="#FFFF33"
          strokeWidth="22.5"
        />
        <circle cx="301.34" cy="435.56" r="30.57" fill="#FFFF33" />
        <circle cx="508.66" cy="435.56" r="30.57" fill="#FFFF33" />
        <line
          x1="290.65"
          y1="515.83"
          x2="181.38"
          y2="625.11"
          stroke="#0099CC"
          strokeWidth="24.12"
          strokeLinecap="round"
        />
        <line
          x1="519.35"
          y1="515.83"
          x2="628.62"
          y2="625.11"
          stroke="#0099CC"
          strokeWidth="24.12"
          strokeLinecap="round"
        />
        <line
          x1="244.08"
          y1="570.56"
          x2="564.5"
          y2="570.56"
          stroke="#0099CC"
          strokeWidth="24.12"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}
