/**
 * Platform-neutral SVG geometry descriptors for the locked Tidebound mark
 * (`docs/design/tidebound-mark.svg` and `docs/design/tidebound-app-icon.svg`).
 */

import { BRAND_COLORS } from "./tokens";

export const MARK_VIEWBOX = "168 168 474 474" as const;
export const APP_ICON_VIEWBOX = "0 0 810 810" as const;

export const MARK_GEOMETRY = {
  cabRect: {
    x: 218.46,
    y: 181.72,
    width: 373.08,
    height: 327.35,
    rx: 33.75,
    strokeWidth: 22.5,
  },
  windshieldRect: {
    x: 263.19,
    y: 231.93,
    width: 283.62,
    height: 131.53,
    rx: 26.25,
    strokeWidth: 22.5,
  },
  headlights: [
    { cx: 301.34, cy: 435.56, r: 30.57 },
    { cx: 508.66, cy: 435.56, r: 30.57 },
  ] as const,
  rails: [
    { x1: 290.65, y1: 515.83, x2: 181.38, y2: 625.11 },
    { x1: 519.35, y1: 515.83, x2: 628.62, y2: 625.11 },
    { x1: 244.08, y1: 570.56, x2: 564.5, y2: 570.56 },
  ] as const,
  railStrokeWidth: 24.12,
  appIconTile: {
    x: 0,
    y: 0,
    width: 810,
    height: 810,
    rx: 178,
    ry: 178,
    fill: BRAND_COLORS.ground,
  },
} as const;
